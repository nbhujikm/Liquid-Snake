package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

data class SearchView(val query: String = "", val pending: String? = null, val error: String? = null)

class Search(private val scope: CoroutineScope) : Block, Executor, CommandProvider, Recoverable {
    private lateinit var net: Net
    private lateinit var feed: Feed
    private lateinit var control: Control
    private lateinit var supervisor: Supervisor
    private var removeNavigation: (() -> Unit)? = null
    private val current = MutableStateFlow(SearchView())
    val snapshots = current.asStateFlow()
    private var request: Deferred<Outcome>? = null
    private var revision = 0L
    private var visible = true
    override val commandOffers = Publication<(Navigation) -> List<Offer>>({ emptyList() })

    override fun connect(registry: ModuleRegistry) {
        net = registry.require(Address.NET)
        feed = registry.require(Address.FEED)
        control = registry.require(Address.CONTROL)
        supervisor = registry.require(Address.SUPERVISOR)
        removeNavigation = control.subscribeNavigation(Address.SEARCH) { next, previous ->
            if (previous.context == "SEARCH" && next.context != "SEARCH") cancel()
        }
    }

    override suspend fun init() {
        publish()
    }

    private fun publish() {
        commandOffers.publish { nav ->
            val root = Offer.root("SEARCH")
            if (nav.context == "SEARCH" && visible) listOf(root,
                Offer.to(Address.SEARCH, Group.SEARCH, Action.QUERY, Binding(scope = nav.scope))) else listOf(root)
        }
    }

    override suspend fun execute(action: Action, value: Input?, command: Command, dispatch: Dispatch): Outcome {
        val query = (value as? Input.Text)?.value?.trim().orEmpty()
        if (action != Action.QUERY || query.isEmpty()) return Rejected("Введите запрос")
        if (!control.isAvailable(command) || !visible) return Rejected("Поиск недоступен")
        cancel()
        val operation = ++revision
        current.value = current.value.copy(pending = query, error = null)
        val task = scope.async(start = CoroutineStart.LAZY) {
            try {
                val page = net.query(query)
                if (operation != revision) return@async Rejected("Запрос заменён")
                control.batch {
                    feed.replace(query, page)
                    current.value = SearchView(query)
                }
                Accepted()
            } catch (_: CancellationException) {
                Rejected("Запрос заменён")
            } catch (failure: Exception) {
                if (operation != revision) return@async Rejected("Запрос заменён")
                val message = (failure as? ProviderFailure)?.message ?: "Не удалось получить результаты YouTube"
                current.value = current.value.copy(pending = null, error = message)
                supervisor.record(Address.SEARCH, message)
                Rejected(message, retryable = true)
            } finally {
                if (operation == revision) request = null
            }
        }
        request = task
        task.start()
        return try { task.await() } catch (_: CancellationException) { Rejected("Запрос отменён") }
    }

    private fun cancel() {
        revision++
        request?.cancel()
        request = null
        if (current.value.pending != null) current.value = current.value.copy(pending = null)
    }

    override fun lifecycle(visible: Boolean) {
        this.visible = visible
        if (!visible) cancel()
        publish()
    }

    override fun disconnect() { removeNavigation?.invoke() }
    override suspend fun recover() { cancel(); publish() }
    override suspend fun dispose() {
        val pending = request
        cancel()
        pending?.join()
    }
}
