package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

interface Input {
    data class Text(val value: String) : Input
    data class Toggle(val enabled: Boolean): Input
    data class Position(val milliseconds: Long): Input
}

data class Binding(
    val owner: Address? = null,
    val scope: Long? = null,
    val collection: Long? = null,
    val content: String? = null,
    val session: Long? = null,
)

sealed interface Delivery {
    data object UserInput : Delivery
    data class Fixed(val value: Input?) : Delivery
}

data class Recipient(val target: Address, val delivery: Delivery, val action: Action? = null)

data class Offer(
    val group: Group,
    val action: Action,
    val contentId: String? = null,
    val binding: Binding? = null,
    val recipients: List<Recipient>,
    val resultTarget: Address? = null,
) {
    companion object {
        fun root(name: String) = Offer(
            Group.NAV_BAR, Action.SELECT_ROOT, contentId = name, recipients = emptyList(),
        )
        fun to(target: Address, group: Group, action: Action, binding: Binding? = null, contentId: String? = null) =
            Offer(group, action, contentId, binding, listOf(Recipient(target, Delivery.UserInput)))
    }
}

class Command internal constructor(val provider: Address, val offer: Offer)
sealed interface Outcome
data class Accepted(val message: String? = null) : Outcome
data class Rejected(val reason: String, val retryable: Boolean = false, val cancelled: Boolean = false) : Outcome

sealed interface Preparation {
    data object Ready : Preparation
    data class Denied(val reason: String) : Preparation
    class Pending(val await: suspend () -> Outcome) : Preparation
}

typealias OfferSelector = (Navigation) -> List<Offer>
internal data class Activation(val command: Command, val input: Input? = null)
data class Execution(val action: Action, val input: Input?, val command: Command)

interface CommandProvider : Block {
    val commandOffers: Updates<OfferSelector>
    fun prepare(command: Command, dispatch: Dispatch): Preparation = Preparation.Ready
}

interface Executor : Block {
    suspend fun execute(message: Message<Execution>): Outcome
}

data class View(val context: String, val key: String, val scope: Long)
enum class Modal { WATCH, SHORT_VIEW }

data class Navigation(val path: List<View>, val modal: View?, val revision: Long) {
    val root: String get() = path.first().context
    val globalContext: String get() = path.last().context
    val view: View get() = modal ?: path.last()
    val context: String get() = view.context
    val scope: Long get() = view.scope
    val atRoot: Boolean get() = modal == null && path.size == 1
}

data class NavigationChange(val next: Navigation, val previous: Navigation)

data class ControlSnapshot(val navigation: Navigation, val commands: List<Command>)

class Control(private val scope: CoroutineScope) : Executor {
    override val address = Address.CONTROL
    internal val browse = BrowseNavigation(this)
    private var nextScope = 0L
    private var navigation = Navigation(listOf(newView("HOME", "HOME")).snapshotList(), null, 0)
    private val current = MutableStateFlow(ControlSnapshot(navigation, emptyList()))
    val snapshots = current.asStateFlow()
    private val providers = linkedMapOf<Address, Pair<CommandProvider, (Navigation) -> List<Offer>>>()
    private val executors = mutableMapOf<Address, Port<Execution, Outcome>>()
    private val changes = Publication<NavigationChange>()
    val navigationChanges = changes.updates
    private val conditionalReturns = mutableMapOf<Long, ConditionalReturn>()
    private var modalReturn: ConditionalReturn? = null
    private var byProvider = emptyMap<Address, Map<Offer, Command>>()
    private val lastOffers = mutableMapOf<Address, List<Offer>>()
    private var batchDepth = 0
    private var navigationWork = mutableListOf<Deferred<Outcome>>()
    private lateinit var supervisor: Supervisor

    private data class ConditionalReturn(val modal: View, val available: () -> Boolean)

    override fun connect(links: Links) {
        supervisor = links.require(Address.SUPERVISOR)
        for ((address, block) in links.entries()) if (block is Executor) executors[address] = links.port(block, Executor::execute)
        batch {
            for ((address, block) in links.entries()) {
                if (block is CommandProvider) links.observe(block.commandOffers) { selector ->
                    providers[address] = block to selector
                    refresh()
                }
            }
        }
    }

    override fun disconnect() {
        providers.clear()
        executors.clear()
        byProvider = emptyMap()
        lastOffers.clear()
        current.value = ControlSnapshot(navigation, emptyList())
    }

    fun snapshot(): ControlSnapshot = current.value
    fun navigationSnapshot(): Navigation = navigation

    fun trackNavigation(revision: Long, task: Deferred<Outcome>) {
        if (revision == navigation.revision) navigationWork.add(task)
    }

    suspend fun navigationSettled(): Outcome =
        navigationWork.toList().map { it.await() }.firstOrNull { it is Rejected } ?: Accepted()

    fun <T> batch(work: () -> T): T {
        batchDepth++
        try { return work() } finally {
            if (--batchDepth == 0) refresh()
        }
    }

    fun selectRoot(root: String): Boolean {
        if (navigation.modal != null || navigation.atRoot && navigation.root == root) return false
        if (providers.values.none { (_, selector) -> selector(navigation).any {
                it.group == Group.NAV_BAR && it.contentId == root
            } }) return false
        conditionalReturns.clear()
        modalReturn = null
        return move(listOf(newView(root, root)), null)
    }

    fun push(context: String, key: String, returnModal: (() -> Boolean)? = null): Boolean {
        val previous = navigation.modal
        if (previous != null && returnModal == null) return false
        val view = newView(context, key)
        if (previous != null && returnModal != null) {
            conditionalReturns[view.scope] = ConditionalReturn(previous, returnModal)
        }
        modalReturn = null
        return move(navigation.path + view, null)
    }

    fun openModal(modal: Modal, key: String, returnModal: (() -> Boolean)? = null): Boolean {
        val previous = navigation.modal
        if (previous?.context == modal.name && previous.key == key) return false
        modalReturn = if (previous != null && returnModal != null) ConditionalReturn(previous, returnModal) else null
        return move(navigation.path, newView(modal.name, key))
    }

    fun back(restore: Boolean = true): Boolean {
        if (navigation.modal != null) {
            val saved = modalReturn
            modalReturn = null
            return move(navigation.path, saved?.takeIf { restore && it.available() }?.modal)
        }
        if (navigation.atRoot) return false
        val saved = conditionalReturns.remove(navigation.path.last().scope)
        return move(navigation.path.dropLast(1), saved?.takeIf { restore && it.available() }?.modal)
    }

    fun dismissModal(modal: Modal): Boolean = navigation.context == modal.name && back(restore = false)

    fun setViewKey(key: String): Boolean {
        val view = navigation.view
        if (view.key == key) return false
        val replacement = newView(view.context, key)
        conditionalReturns.remove(view.scope)?.let { conditionalReturns[replacement.scope] = it }
        return if (navigation.modal != null) move(navigation.path, replacement)
        else move(navigation.path.dropLast(1) + replacement, null)
    }

    internal fun updateView() { move(navigation.path, navigation.modal) }

    private fun newView(context: String, key: String) = View(context, key, ++nextScope)

    private fun move(path: List<View>, modal: View?): Boolean = batch {
        val previous = navigation
        navigation = Navigation(path.snapshotList(), modal, previous.revision + 1)
        val next = navigation
        browse.moved(next)
        navigationWork = mutableListOf()
        changes.publish(NavigationChange(next, previous))
        true
    }

    private fun refresh() {
        if (batchDepth > 0) return
        val old = byProvider
        val next = linkedMapOf<Address, Map<Offer, Command>>()
        val sameView = current.value.navigation === navigation
        val route = when {
            !navigation.atRoot -> Action.BACK
            navigation.root == "HOME" -> Action.OPEN_NOTIFICATIONS
            else -> null
        }
        val routes = route?.let { listOf(Offer.to(address, Group.NAV, it, Binding(scope = navigation.scope))) }
        next[address] = commandsFor(address, routes.orEmpty())
        for ((owner, provider) in providers) {
            val offers = provider.second(navigation)
            // Reuse only the exact immutable publication for the same navigation snapshot.
            next[owner] = if (sameView && lastOffers[owner] === offers && owner in old) old.getValue(owner)
                else commandsFor(owner, offers)
            lastOffers[owner] = offers
        }
        byProvider = next
        current.value = ControlSnapshot(navigation, byProvider.values.flatMap { it.values }.snapshotList())
    }

    private fun commandsFor(owner: Address, offers: List<Offer>): Map<Offer, Command> = buildMap {
        for (raw in offers) {
            val offer = if (raw.group != Group.NAV_BAR) raw.copy(recipients = raw.recipients.snapshotList())
            else {
                check(raw.recipients.isEmpty() && raw.resultTarget == null && raw.binding == null)
                val root = requireNotNull(raw.contentId)
                if (navigation.modal != null || navigation.atRoot && navigation.root == root) continue
                raw.copy(recipients = listOf(Recipient(Address.CONTROL, Delivery.Fixed(Input.Text(root)))).snapshotList())
            }
            require(offer.recipients.isNotEmpty())
            val targets = offer.recipients.map(Recipient::target)
            require(targets.distinct() == targets && targets.all(executors::containsKey))
            require(offer.resultTarget == null || offer.resultTarget in targets)
            put(offer, byProvider[owner]?.get(offer) ?: Command(owner, offer))
        }
    }

    private fun isAvailable(command: Command): Boolean = byProvider[command.provider]?.get(command.offer) === command

    fun accepts(message: Message<Execution>, receiver: Address): Boolean {
        if (message.from != Address.CONTROL || message.to != receiver) return false
        val (action, _, command) = message.body
        if (!isAvailable(command)) return false
        return command.offer.recipients.any { it.target == receiver && (it.action ?: command.offer.action) == action }
    }

    internal suspend fun activate(message: Message<Activation>): Outcome {
        val (command, input) = message.body
        if (!isAvailable(command)) return Rejected("Команда недоступна")
        val dispatch = message.dispatch
        when (val preparation = providers[command.provider]?.first?.prepare(command, dispatch)) {
            is Preparation.Denied -> return Rejected(preparation.reason)
            is Preparation.Pending -> {
                val result = preparation.await()
                if (result is Rejected) return result
                if (!isAvailable(command)) return Rejected("Команда недоступна")
            }
            Preparation.Ready, null -> Unit
        }
        val deliveries = command.offer.recipients.associate { recipient ->
            val value = when (val delivery = recipient.delivery) {
                Delivery.UserInput -> input
                is Delivery.Fixed -> delivery.value
            }
            recipient.target to scope.async {
                try {
                    val execution = Execution(recipient.action ?: command.offer.action, value, command)
                    if (!isAvailable(command)) Rejected("Команда отозвана")
                    else executors.getValue(recipient.target)(execution, dispatch)
                } catch (_: CancellationException) {
                    // A replaced collection can cancel its own load while the command is still alive.
                    currentCoroutineContext().ensureActive()
                    Rejected("Операция отменена", cancelled = true)
                } catch (_: Exception) {
                    supervisor.report(recipient.target)
                    Rejected("Сбой блока ${recipient.target}")
                }
            }
        }
        val target = command.offer.resultTarget
        return if (target != null) deliveries.getValue(target).await()
        else deliveries.values.map { it.await() }.firstOrNull { it is Rejected } ?: Accepted()
    }

    override suspend fun execute(message: Message<Execution>): Outcome {
        val (action, value, command) = message.body
        if (!accepts(message, address)) return Rejected("Команда недоступна")
        val changed = when (action) {
            Action.SELECT_ROOT -> (value as? Input.Text)?.value?.let(::selectRoot) == true
            Action.BACK -> back()
            Action.OPEN_NOTIFICATIONS -> value == null && command.provider == address &&
                navigation.atRoot && navigation.root == "HOME" && command.offer.binding?.scope == navigation.scope &&
                push("NOTIFICATIONS", "NOTIFICATIONS")
            homeSection, Action.OPEN_CHANNEL, Action.SELECT_SECTION, Action.OPEN_COMMENTS, Action.CLOSE_COMMENTS ->
                return browse.activate(action, command.offer)
            else -> false
        }
        return if (changed) navigationSettled() else Rejected("Переход недоступен")
    }
}
