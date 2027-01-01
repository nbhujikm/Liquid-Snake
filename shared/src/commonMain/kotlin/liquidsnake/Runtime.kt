package liquidsnake

import kotlinx.collections.immutable.toPersistentList
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

internal fun <T> Iterable<T>.snapshotList(): List<T> = toPersistentList()

interface Block {
    val address: Address
    fun connect(links: Links) {}
    suspend fun init() {}
    fun disconnect() {}
    suspend fun dispose() {}
    fun lifecycle(visible: Boolean) {}
}

class ModuleRegistry {
    private val blocks = linkedMapOf<Address, Block>()
    private var sealed = false

    fun <T : Block> register(block: T): T {
        val address = block.address
        check(!sealed)
        check(address !in blocks) { "Duplicate address: $address" }
        check(blocks.values.none { it === block }) { "The block already has an address" }
        blocks[address] = block
        return block
    }

    fun get(address: Address): Block = blocks.getValue(address)
    internal fun addressOf(block: Block): Address = block.address.also {
        require(blocks[it] === block) { "Unregistered block: $it" }
    }
    fun has(address: Address): Boolean = address in blocks
    fun entries(): List<Pair<Address, Block>> = blocks.map { it.key to it.value }
    fun seal() { sealed = true }
}

interface Storage {
    suspend fun read(key: String): String?
    suspend fun write(key: String, value: String)
}

class PersistentStorage(private val backend: Storage) : Block {
    override val address = Address.PERSISTENT_STORAGE
    suspend fun readOptions(request: Message<Unit>): String? =
        backend.read("liquid-snake.${request.from}.options")
    suspend fun writeOptions(request: Message<String>) =
        backend.write("liquid-snake.${request.from}.options",request.body)

    suspend fun read(request: Message<Unit>): String? =
        backend.read("liquid-snake.${request.from}")

    suspend fun write(request: Message<String>) =
        backend.write("liquid-snake.${request.from}", request.body)
}

interface LifecycleSource {
    fun subscribe(listener: (Boolean) -> Unit): () -> Unit
}

interface Recoverable {
    suspend fun recover()
}

data class Diagnostic(val owner: Address, val message: String, val contentId: String? = null)

class Supervisor(
    private val registry: ModuleRegistry,
    private val scope: CoroutineScope,
    private val lifecycleSource: LifecycleSource,
    diagnosticDisk: DiagnosticDisk? = null,
    environment: TraceEnvironment? = null,
) : Block, Executor, CommandProvider, SettingsOwner {
    internal val trace = diagnosticDisk?.let { DiagnosticJournal(scope,it,environment) }
    private lateinit var control: Control
    private val offers = Publication<OfferSelector>({ emptyList() })
    override val commandOffers = offers.updates
    private class Detail(val enabled: Boolean) : SettingValues {
        override fun get(action: Action) = if (action == detailedTrace) Input.Toggle(enabled) else null
    }
    private val details = Publication<SettingValues>(Detail(true))
    override val settingValues = details.updates
    override val settingActions = if (trace == null) emptySet() else setOf(detailedTrace)

    override suspend fun updateSetting(message: Message<SettingChange>): Outcome {
        val toggle = message.body.value as? Input.Toggle
        if (trace == null || message.from != Settings.ID || message.body.action != detailedTrace || toggle == null)
            return Rejected("Настройка недоступна")
        trace.detailed = toggle.enabled
        details.publish(Detail(toggle.enabled))
        return Accepted()
    }

    override suspend fun execute(message: Message<Execution>): Outcome {
        if (trace == null || !control.accepts(message,address)) return Rejected("Журнал недоступен")
        return when (message.body.action) {
            exportTrace -> trace.export((message.body.input as? Input.Text)?.value)
            clearTrace -> if (control.navigationSnapshot().context == "SETTINGS") trace.clear()
                else Rejected("Очистка недоступна")
            else -> Rejected("Команда недоступна")
        }
    }

    override val address = Address.SUPERVISOR
    private val connected = mutableListOf<Pair<Block, Links>>()
    private val started = mutableListOf<Block>()
    private val journal = MutableStateFlow<List<Diagnostic>>(emptyList())
    val diagnostics = journal.asStateFlow()
    private val faults = mutableMapOf<Address, Diagnostic>()
    private val recoveries = mutableMapOf<Address, Deferred<Outcome>>()
    private var removeLifecycle: (() -> Unit)? = null
    private var startup: Deferred<Unit>? = null
    private var closed = false

    override suspend fun init() {
        check(!closed)
        val task = startup ?: scope.async {
            registry.seal()
            if (trace != null) {
                control = registry.get(Address.CONTROL) as Control
                trace.emit(address,Stage.START,ResultKind.STARTED)
                offers.publish { nav -> buildList {
                    add(Offer.to(address,diagnosticGroup,exportTrace))
                    if (nav.context == "SETTINGS")
                        add(Offer.to(address,diagnosticGroup,clearTrace,Binding(scope = nav.scope)))
                } }
            }
            var owner = Address.SUPERVISOR
            try {
                val blocks = registry.entries().filter { it.second !== this@Supervisor }
                    .sortedBy { it.first == Address.UI }
                for ((address, block) in blocks) {
                    owner = address
                    val links = Links(address, registry, ::report, trace)
                    connected += block to links
                    block.connect(links)
                    trace?.emit(address,Stage.CONNECT,ResultKind.OK)
                }
                for ((address, block) in blocks) {
                    owner = address
                    started += block
                    block.init()
                    trace?.emit(address,Stage.INIT,ResultKind.OK)
                }
                removeLifecycle = lifecycleSource.subscribe(::lifecycle)
            } catch (error: Exception) {
                if (error !is CancellationException) report(owner)
                withContext(NonCancellable) { release() }
                throw error
            }
        }.also { startup = it }
        task.await()
    }

    override fun lifecycle(visible: Boolean) {
        if (closed) return
        trace?.visible = visible
        for ((address, block) in registry.entries()) {
            if (block === this) continue
            try {
                block.lifecycle(visible)
            } catch (_: Exception) {
                report(address)
            }
        }
    }

    fun record(owner: Address, message: String, contentId: String? = null) {
        trace?.emit(owner,Stage.RECORD,ResultKind.OK)
        journal.value = (journal.value + Diagnostic(owner, message, contentId)).takeLast(100).snapshotList()
    }

    fun report(owner: Address) {
        trace?.emit(owner,Stage.FAULT,ResultKind.FAILED,notify=true)
        val fault = Diagnostic(owner, "Сбой блока $owner")
        faults[owner] = fault
        journal.value = (journal.value + fault).takeLast(100).snapshotList()
    }

    suspend fun recover(owner: Address, restart: suspend () -> Unit): Outcome {
        if (closed) return Rejected("Приложение закрыто")
        val fault = faults[owner] ?: return Rejected("Нет зарегистрированной ошибки")
        recoveries[owner]?.let { return it.await() }
        val task = scope.async {
            if (faults[owner] !== fault) return@async Rejected("Ошибка уже заменена")
            try {
                trace?.emit(owner,Stage.RECOVER,ResultKind.STARTED)
                val module = registry.get(owner)
                if (module is Recoverable) module.recover() else restart()
                if (faults[owner] === fault) faults.remove(owner)
                trace?.emit(owner,Stage.RECOVER,ResultKind.OK)
                Accepted()
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                if (faults[owner] === fault) report(owner)
                Rejected("Восстановление не удалось")
            }
        }
        recoveries[owner] = task
        try {
            return task.await()
        } finally {
            if (task.isCompleted && recoveries[owner] === task) recoveries.remove(owner)
        }
    }

    override suspend fun dispose() {
        if (closed) return
        closed = true
        withContext(NonCancellable) {
            startup?.cancel()
            startup?.join()
            recoveries.values.toList().forEach { it.cancel() }
            recoveries.values.toList().forEach { it.join() }
            release()
        }
    }

    private suspend fun release() {
        removeLifecycle?.invoke()
        removeLifecycle = null
        connected.forEach { (_, links) -> links.close() }
        for ((block, _) in connected.asReversed()) {
            try { block.disconnect(); trace?.emit(block.address,Stage.DISCONNECT,ResultKind.OK) } catch (_: Exception) { report(block.address) }
        }
        connected.clear()
        for (block in started.toList().asReversed()) {
            try { block.dispose(); trace?.emit(block.address,Stage.RELEASE,ResultKind.OK) } catch (_: Exception) { report(block.address) }
        }
        started.clear()
        trace?.close()
    }
}
