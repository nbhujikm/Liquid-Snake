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
        ): Application = withContext(dispatcher) {
            val scope = CoroutineScope(dispatcher + SupervisorJob())
            val registry = ModuleRegistry()
            registry.register(Address.PERSISTENT_STORAGE, PersistentStorage(storage))
            registry.register(Address.NET, Net(scope, transport, parsingDispatcher))
            registry.register(Address.CONTROL, Control(scope))
            registry.register(Address.MEDIA, Media(scope, player))
            registry.register(Address.FEED, Feed(scope))
            registry.register(Address.SEARCH, Search(scope))
            registry.register(Address.SETTINGS, Settings())
            val supervisor = registry.register(Address.SUPERVISOR, Supervisor(registry, scope, lifecycle))
            val ui = registry.register(Address.UI, Ui())
            try {
                supervisor.init()
                Application(dispatcher, scope, supervisor, ui)
            } catch (failure: Exception) {
                scope.cancel()
                throw failure
            }
        }
    }
}
