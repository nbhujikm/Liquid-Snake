package liquidsnake

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.withContext

/**
 * The host supplies one serial dispatcher, normally Main.immediate. Calls to
 * block contracts and player callbacks use that dispatcher. Platform I/O may
 * suspend and resume on it. No block holds a state lock across a suspension.
 */
class Application private constructor(
    private val dispatcher: CoroutineDispatcher,
    private val scope: CoroutineScope,
    private val supervisor: Supervisor,
    val ui: Ui,
) {
    // Host infrastructure reports on the same serial dispatcher as the application.
    internal fun observerFailed() = supervisor.report(Address.UI)
    internal fun resumeDiagnostics() = supervisor.trace?.ensureWriter()

    suspend fun close() = withContext(dispatcher) {
        try { supervisor.dispose() } finally { scope.cancel() }
    }

    companion object {
        suspend fun create(
            dispatcher: CoroutineDispatcher,
            storage: Storage,
            transport: NetworkTransport,
            player: PlayerAdapter,
            lifecycle: LifecycleSource,
            parsingDispatcher: CoroutineDispatcher = Dispatchers.Default,
            modules: List<Block> = emptyList(),
            rememberLastVideo: Boolean = false,
            preloadShorts: Boolean = false,
            diagnosticDisk: DiagnosticDisk? = null,
            traceEnvironment: TraceEnvironment? = null,
            accountAdapter: AccountAdapter? = null,
            videoIdProvider: VideoIdProvider? = null,
            localHistory: LocalHistory? = null,
        ): Application = withContext(dispatcher) {
            val scope = CoroutineScope(dispatcher + SupervisorJob())
            try {
                val registry = ModuleRegistry()
                val blocks = listOf(
                    PersistentStorage(storage),
                    Net(scope, transport, parsingDispatcher, accountAdapter, videoIdProvider),
                    Control(scope),
                    Media(scope, player),
                    Feed(scope, rememberLastVideo, preloadShorts, localHistory),
                    Search(scope),
                    Settings(),
                ) + modules
                blocks.forEach { registry.register(it) }
                val supervisor = registry.register(Supervisor(registry, scope, lifecycle, diagnosticDisk, traceEnvironment))
                val ui = registry.register(UiBlock())
                supervisor.init()
                Application(dispatcher, scope, supervisor, ui.facade)
            } catch (failure: Exception) {
                scope.cancel()
                throw failure
            }
        }
    }
}
