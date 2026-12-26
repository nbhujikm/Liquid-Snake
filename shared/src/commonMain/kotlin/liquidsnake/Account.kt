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

data class AccountView(val connected: Boolean = false, val busy: Boolean = false,
                       val result: AccountResult = AccountResult.GUEST)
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
            if (ticket == generation) publish(prior)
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
            cancelled -> prior
            ok -> AccountView(connected,result=result)
            else -> prior.copy(result=result)
        })
        return when {
            cancelled -> Rejected("Вход отменён",cancelled=true)
            ok -> Accepted()
            else -> Rejected("Не удалось подтвердить операцию Google")
        }
    }
    fun close() { generation++; offers.publish { emptyList() } }
}
