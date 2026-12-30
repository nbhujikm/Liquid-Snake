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
internal val unsubscribe = Address.NET.action("UNSUBSCRIBE")
internal val saveVideo = Address.NET.action("SAVE_VIDEO")
internal val postComment = Address.NET.action("COMMENT")
internal val writes = setOf(rateVideo,subscribe,unsubscribe,saveVideo,postComment,chatMessage)
internal data class AccountWrite(val action: Action, val video: String, val channel: String, val value: String)
internal interface AccountWriter {
    val supportsWrites: Boolean
    suspend fun write(request: AccountWrite, valid: () -> Boolean): AccountReply
}

data class AccountView(val connected: Boolean = false, val busy: Boolean = false,
                       val result: AccountResult = AccountResult.GUEST,
                       val expiredFeeds: Set<VideoFeed> = emptySet(), val deferredSource:Boolean = false,
                       val ratings: Map<String,String> = emptyMap(), val subscriptions: Set<String> = emptySet(),
                       val removedChannels: Set<String> = emptySet(), val likesDelta: Map<String,Int> = emptyMap(),
                       val newComments: Map<String,Int> = emptyMap(),
                       val chatSent:Long = 0, val epoch: Long = 1, val posted: Long = 0, val saved: Set<String> = emptySet())
internal val signIn = Address.NET.action("SIGN_IN")
internal val signOut = Address.NET.action("SIGN_OUT")

/** Private NET component. Only the account API changes identity. Public media remains guest-only. */
internal class Account(private val adapter: AccountAdapter, private val changeSession: (Boolean) -> Unit) {
    private val view = MutableStateFlow(AccountView())
    val snapshots = view.asStateFlow()
    private val offers = Publication<OfferSelector>({ emptyList() })
    val commands = offers.updates
    private var generation = 0L

    // Session-local only. A fresh Application starts with alerts enabled.
    private var deferred = false
    private var presentingSource = false
    fun readExpired() {
        val prior = view.value
        if (prior.connected && !prior.busy && prior.result != AccountResult.EXPIRED)
            publish(prior.copy(result=AccountResult.EXPIRED))
    }
    fun sourceStatus(feed: VideoFeed, expired:Boolean) {
        val prior = view.value
        val feeds = if (expired) prior.expiredFeeds + feed else prior.expiredFeeds - feed
        if (feeds != prior.expiredFeeds) publish(prior.copy(expiredFeeds=feeds,deferredSource=deferred))
    }
    fun sourcePrompt(later:Boolean, presenting:Boolean) {
        if (later) deferred = true
        presentingSource = presenting
        publish(view.value.copy(deferredSource=deferred))
    }
    private fun publish(next: AccountView) {
        view.value = next
        offers.publish { nav ->
            if (next.busy) emptyList() else buildList {
                val binding = Binding(owner=Address.NET,scope=nav.scope,session=generation)
                val group = Address.NET.group("ACCOUNT")
                val expired = next.expiredFeeds.firstOrNull()
                if (expired != null && next.connected && !next.deferredSource && !presentingSource) {
                    add(Offer.to(Address.NET,group,sourceLogin,binding,expired.name))
                    add(Offer.to(Address.NET,group,sourceLater,binding,expired.name))
                }
                if (nav.context != "SETTINGS") return@buildList
                add(Offer.to(Address.NET,group,signIn,binding))
                if (next.connected || next.result !in listOf(AccountResult.GUEST,AccountResult.CANCELLED))
                    add(Offer.to(Address.NET,group,signOut,binding))
            }
        }
    }

    suspend fun run(action: AccountAction, trace: TraceLink?): Outcome {
        val prior = view.value
        if (prior.busy || writing) return Rejected("Операция уже выполняется")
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
        val next = prior.copy(subscriptions=prior.subscriptions + (channels - prior.removedChannels),ratings=ratings + prior.ratings)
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
            subscribe, unsubscribe -> request.channel.matches(Regex("UC[a-zA-Z0-9_-]{22}"))
            saveVideo -> value.matches(Regex("PL[a-zA-Z0-9_-]{10,80}"))
            chatMessage -> value.isNotBlank() && value.length <= 200 && request.channel.isNotBlank()
            postComment -> value.isNotBlank() && value.length <= 10000
            else -> false
        }
        if (!validInput || (request.action !in setOf(subscribe,unsubscribe) && !videoId.matches(request.video))) return Rejected("Проверьте введённое значение")
        val subscribed = request.channel in view.value.subscriptions
        if (request.action == subscribe && subscribed || request.action == unsubscribe && !subscribed)
            return Rejected("Состояние подписки изменилось")
        val owner = generation
        writing = true
        try {
            val result = (adapter as AccountWriter).write(request) { owner == generation && writable && valid() }
            currentCoroutineContext().ensureActive()
            if (owner != generation || !valid() || result.result == AccountResult.CANCELLED)
                return Rejected("Действие отменено",cancelled=true)
            if (result.result != AccountResult.CHANNEL)
                return Rejected(when (result.result) {
                    AccountResult.EXPIRED -> "Доступ для записи отозван. Подтвердите его при следующем действии."
                    AccountResult.DENIED -> "Запись недоступна. Проверьте выбранный канал и разрешения Google."
                    AccountResult.QUOTA -> "Лимит запросов YouTube исчерпан. Попробуйте позже."
                    AccountResult.NETWORK -> "Нет подтверждения от YouTube. Проверьте результат перед повтором."
                    AccountResult.STORAGE -> "Не удалось сохранить разрешение в связке ключей."
                    else -> "YouTube не подтвердил действие" + (result.http?.let { " (HTTP $it)" } ?: "")
                })
            val prior = view.value
            publish(when (request.action) {
                rateVideo -> {
                    val delta = (if (value == "like") 1 else 0) - (if (prior.ratings[request.video] == "like") 1 else 0)
                    prior.copy(ratings = prior.ratings + (request.video to value),
                        likesDelta = prior.likesDelta + (request.video to ((prior.likesDelta[request.video] ?: 0) + delta)))
                }
                subscribe -> prior.copy(subscriptions = prior.subscriptions + request.channel,
                    removedChannels = prior.removedChannels - request.channel)
                unsubscribe -> prior.copy(subscriptions = prior.subscriptions - request.channel,
                    removedChannels = prior.removedChannels + request.channel)
                chatMessage -> prior.copy(chatSent = prior.chatSent+1)
                postComment -> prior.copy(posted = prior.posted + 1, newComments = prior.newComments +
                    (request.video to ((prior.newComments[request.video] ?: 0) + 1)))
                else -> prior.copy(saved = prior.saved + request.video)
            })
            return Accepted()
        } finally { writing = false }
    }
    fun close() { generation++; offers.publish { emptyList() } }
}
