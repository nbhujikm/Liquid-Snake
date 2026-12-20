package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

data class SearchView(val query: String = "", val pending: String? = null, val error: String? = null)

class Search(private val scope: CoroutineScope) : Executor, CommandProvider, Recoverable {
    override val address = Address.SEARCH
    private lateinit var pageRequest: Port<PageRequest, Page>
    private lateinit var feed: Feed
    private lateinit var control: Control
    private lateinit var supervisor: Supervisor
    private val current = MutableStateFlow(SearchView())
    val snapshots = current.asStateFlow()
    private var request: Deferred<Outcome>? = null
    private var revision = 0L
    private var visible = true
    private val offerPublisher = Publication<OfferSelector>({ emptyList() })
    override val commandOffers = offerPublisher.updates

    override fun connect(links: Links) {
        pageRequest = links.port(links.require<Net>(Address.NET), Net::page)
        feed = links.require(Address.FEED)
        control = links.require(Address.CONTROL)
        supervisor = links.require(Address.SUPERVISOR)
        links.observe(control.navigationChanges) { (next, previous) ->
            if (previous.context == "SEARCH" && next.context != "SEARCH") cancel()
        }
    }

    override suspend fun init() {
        publish()
    }

    private fun publish() {
        offerPublisher.publish { nav ->
            val root = Offer.root("SEARCH")
            if (nav.context == "SEARCH" && visible) listOf(root,
                Offer.to(Address.SEARCH, Group.SEARCH, Action.QUERY, Binding(scope = nav.scope))) else listOf(root)
        }
    }

    override suspend fun execute(message: Message<Execution>): Outcome {
        val (action, value) = message.body
        val query = (value as? Input.Text)?.value?.trim().orEmpty()
        if (action != Action.QUERY || query.isEmpty()) return Rejected("Введите запрос")
        if (!control.accepts(message, address) || !visible) return Rejected("Поиск недоступен")
        cancel()
        val operation = ++revision
        current.value = current.value.copy(pending = query, error = null)
        val task = scope.async(start = CoroutineStart.LAZY) {
            try {
                val page = pageRequest(PageRequest(RequestContext(ContextKind.SEARCH, query = query)), message.dispatch)
                if (operation != revision) return@async Rejected("Запрос заменён", cancelled = true)
                control.batch {
                    feed.replace(query, page)
                    current.value = SearchView(query)
                }
                Accepted()
            } catch (_: CancellationException) {
                Rejected("Запрос заменён", cancelled = true)
            } catch (failure: Exception) {
                if (operation != revision) return@async Rejected("Запрос заменён", cancelled = true)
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
        return try { task.await() } catch (_: CancellationException) { Rejected("Запрос отменён", cancelled = true) }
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

    override suspend fun recover() { cancel(); publish() }
    override suspend fun dispose() {
        val pending = request
        cancel()
        pending?.join()
    }
}
