package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** One logical activation. Object identity is local to this application instance. */
class Dispatch internal constructor() {
    internal var link: TraceLink? = null
}

/** Addresses are fixed when connecting. Only the payload and correlation vary per call. */
class Message<out T> internal constructor(
    val from: Address,
    val to: Address,
    val dispatch: Dispatch,
    val body: T,
)

/** A bound suspending call. Replies return to the caller on the same coroutine. */
class Port<in Q, out R> internal constructor(
    private val from: Address,
    private val to: Address,
    private val connected: () -> Boolean,
    private val journal: DiagnosticJournal?,
    private val handle: suspend (Message<Q>) -> R,
) {
    suspend operator fun invoke(body: Q, dispatch: Dispatch = Dispatch()): R {
        checkActive()
        val message = Message(from, to, dispatch, body)
        if (journal == null) return handle(message).also { checkActive() }
        val root = journal.link(dispatch).context
        val ctx = if (body is Activation) root else journal.child(root)
        val stage = when (body) {
            is Activation -> Stage.ACTIVATE
            is Execution -> Stage.EXECUTE
            else -> Stage.PORT
        }
        val action = when (body) {
            is Activation -> body.command.offer.action
            is Execution -> body.action
            else -> null
        }
        fun record(result: ResultKind) = journal.emit(to, stage, result, ctx, action,
            scope = (body as? Activation)?.command?.offer?.binding?.scope,
            notify = body is Activation && action !in setOf(exportTrace,clearTrace,Action.CHANNEL_INFO))
        record(ResultKind.STARTED)
        try {
            val result = handle(message)
            checkActive()
            record(when {
                result !is Rejected -> ResultKind.OK
                result.cancelled -> ResultKind.CANCELLED
                else -> ResultKind.REJECTED
            })
            return result
        } catch (e: CancellationException) {
            record(ResultKind.CANCELLED)
            throw e
        } catch (e: Exception) {
            record(ResultKind.FAILED)
            throw e
        }
    }

    private suspend fun checkActive() {
        currentCoroutineContext().ensureActive()
        if (!connected()) throw CancellationException("Соединение блока закрыто")
    }
}

/** Consumers only get the read side. Each subscription has an independent lifetime. */
class Updates<out T> internal constructor(internal val attach: ((T) -> Unit) -> (() -> Unit))

/** With an initial snapshot, replay the latest value. Without one, deliver only new events. */
class Publication<T : Any>(initial: T? = null) {
    private var latest = initial
    private val observers = linkedMapOf<Long, (T) -> Unit>()
    private var nextId = 0L
    private var revision = 0L
    val updates = Updates<T> { observer ->
        val id = ++nextId
        observers[id] = observer
        try {
            latest?.let(observer)
        } catch (error: Throwable) {
            observers.remove(id)
            throw error
        }
        val remove: () -> Unit = { observers.remove(id) }
        remove
    }

    fun publish(value: T) {
        if (latest != null) latest = value
        val current = ++revision
        for (id in observers.keys.toList()) {
            // A nested publication already delivered a newer state.
            if (revision != current) break
            observers[id]?.invoke(value)
        }
    }
}

/** One per connected block. No message queue, central dispatch table or domain state. */
class Links internal constructor(
    val address: Address,
    private val registry: ModuleRegistry,
    private val report: (Address) -> Unit,
    private val journal: DiagnosticJournal? = null,
) {
    private val removals = mutableListOf<() -> Unit>()
    private var open = true

    fun entries(): List<Pair<Address, Block>> {
        check(open)
        return registry.entries()
    }

    inline fun <reified T : Block> require(address: Address): T = block(address) as T
    @PublishedApi internal fun block(address: Address): Block {
        check(open)
        return registry.get(address)
    }

    fun <B : Block, Q, R> port(target: B, handler: suspend B.(Message<Q>) -> R): Port<Q, R> {
        check(open)
        val to = registry.addressOf(target)
        return Port(address, to, { open }, journal) { message -> target.handler(message) }
    }

    fun <T> observe(source: Updates<T>, observer: (T) -> Unit) {
        check(open)
        removals += source.attach { value ->
            if (open) {
                try {
                    observer(value)
                } catch (_: CancellationException) {
                    // Normal cancellation of the subscriber is not a block fault.
                } catch (_: Exception) {
                    report(address)
                }
            }
        }
    }

    internal fun close() {
        if (!open) return
        open = false
        for (remove in removals.asReversed()) remove()
        removals.clear()
    }
}
