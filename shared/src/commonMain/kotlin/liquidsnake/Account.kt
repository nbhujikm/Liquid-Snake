package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class AccountAction { RESTORE, SIGN_IN, SIGN_OUT }
enum class AccountResult { GUEST, CHANNEL, NO_CHANNEL, CANCELLED, EXPIRED, DENIED, QUOTA, NETWORK, STORAGE, FAILED }
data class AccountReply(val result: AccountResult, val http: Int? = null, val tokenEndpoint: Boolean = false)

/** The platform keeps all credentials. No identity, code or bearer crosses this boundary. */
interface AccountAdapter {
    suspend fun perform(action: AccountAction): AccountReply
}

internal val rateVideo = Address.NET.action("RATE_VIDEO")
internal val subscribe = Address.NET.action("SUBSCRIBE")
internal val saveVideo = Address.NET.action("SAVE_VIDEO")
internal val postComment = Address.NET.action("COMMENT")
internal val writes = setOf(rateVideo,subscribe,saveVideo,postComment)
internal data class AccountWrite(val action: Action, val video: String, val channel: String, val value: String)
internal interface AccountWriter {
    val supportsWrites: Boolean
    suspend fun write(request: AccountWrite, valid: () -> Boolean): AccountReply
}

data class AccountView(val connected: Boolean = false, val busy: Boolean = false,
                       val result: AccountResult = AccountResult.GUEST,
                       val ratings: Map<String,String> = emptyMap(), val subscriptions: Set<String> = emptySet(),
                       val epoch: Long = 1, val posted: Long = 0, val saved: Set<String> = emptySet())
internal val signIn = Address.NET.action("SIGN_IN")
internal val signOut = Address.NET.action("SIGN_OUT")

/** Private NET component. Only the account API changes identity. Public media remains guest-only. */
internal class Account(private val adapter: AccountAdapter, private val changeSession: (Boolean) -> Unit) {
    private val view = MutableStateFlow(AccountView())
    val snapshots = view.asStateFlow()
    private val offers = Publication<OfferSelector>({ emptyList() })
    val commands = offers.updates
    private var generation = 0L

    private fun publish(next: AccountView) {
        view.value = next
        offers.publish { nav ->
            if (nav.context != "SETTINGS" || next.busy) emptyList() else buildList {
                val binding = Binding(owner=Address.NET,scope=nav.scope,session=generation)
                val group = Address.NET.group("ACCOUNT")
                add(Offer.to(Address.NET,group,signIn,binding))
                if (next.connected || next.result !in listOf(AccountResult.GUEST,AccountResult.CANCELLED))
                    add(Offer.to(Address.NET,group,signOut,binding))
            }
        }
    }

    suspend fun run(action: AccountAction, trace: TraceLink?): Outcome {
        val prior = view.value
        if (prior.busy) return Rejected("Операция уже выполняется")
        val ticket = ++generation
        publish(prior.copy(busy=true))
        trace?.emit(Address.NET,Stage.ACCOUNT,ResultKind.STARTED)
        val reply = try {
            adapter.perform(action).also { currentCoroutineContext().ensureActive() }
        } catch (e: CancellationException) {
            if (ticket == generation) publish(view.value.copy(busy=false))
            trace?.emit(Address.NET,Stage.ACCOUNT,ResultKind.CANCELLED)
            throw e
        } catch (_: Exception) { AccountReply(AccountResult.FAILED) }
        if (ticket != generation) return Rejected("Операция заменена",cancelled=true)
        val result = reply.result
        val connected = result == AccountResult.CHANNEL || result == AccountResult.NO_CHANNEL
        val ok = connected || result == AccountResult.GUEST
        val cancelled = result == AccountResult.CANCELLED
        trace?.emit(Address.NET,if (reply.tokenEndpoint) Stage.OAUTH else Stage.ACCOUNT,
            when { cancelled -> ResultKind.CANCELLED; ok -> ResultKind.OK; else -> ResultKind.FAILED },
            Measurement(status=reply.http?.takeIf { it in 100..599 }))
        if (ok && (connected || prior.connected)) changeSession(connected)
        publish(when {
            cancelled -> view.value.copy(busy=false)
            ok -> AccountView(connected,result=result,epoch=prior.epoch + if (connected || prior.connected) 1 else 0)
            else -> prior.copy(result=result)
        })
        return when {
            cancelled -> Rejected("Вход отменён",cancelled=true)
            ok -> Accepted()
            else -> Rejected("Не удалось подтвердить операцию Google")
        }
    }
    fun include(channels: Set<String>, ratings: Map<String,String>) {
        val prior = view.value
        val next = prior.copy(subscriptions=prior.subscriptions + channels,ratings=ratings + prior.ratings)
        if (next != prior) publish(next)
    }
    private var writing = false
    val writable get() = (adapter as? AccountWriter)?.supportsWrites == true &&
        view.value.connected && !view.value.busy && view.value.result == AccountResult.CHANNEL
    suspend fun write(request: AccountWrite, valid: () -> Boolean): Outcome {
        if (writing || !writable || !valid()) return Rejected("Запись недоступна")
        val value = request.value
        val validInput = when (request.action) {
            rateVideo -> value in setOf("like","dislike","none")
            subscribe -> request.channel.matches(Regex("UC[a-zA-Z0-9_-]{22}"))
            saveVideo -> value.matches(Regex("PL[a-zA-Z0-9_-]{10,80}"))
            postComment -> value.isNotBlank() && value.length <= 10000
            else -> false
        }
        if (!validInput || (request.action != subscribe && !videoId.matches(request.video))) return Rejected("Проверьте введённое значение")
        val owner = generation
        writing = true
        try {
            val result = (adapter as AccountWriter).write(request) { owner == generation && writable && valid() }
            currentCoroutineContext().ensureActive()
            if (owner != generation || !valid() || result.result == AccountResult.CANCELLED)
                return Rejected("Действие отменено",cancelled=true)
            if (result.result != AccountResult.CHANNEL)
                return Rejected("YouTube не подтвердил действие" + (result.http?.let { " (HTTP $it)" } ?: ""))
            val prior = view.value
            publish(when (request.action) {
                rateVideo -> prior.copy(ratings = prior.ratings + (request.video to value))
                subscribe -> prior.copy(subscriptions = prior.subscriptions + request.channel)
                postComment -> prior.copy(posted = prior.posted + 1)
                else -> prior.copy(saved = prior.saved + request.video)
            })
            return Accepted()
        } finally { writing = false }
    }
    fun close() { generation++; offers.publish { emptyList() } }
}
