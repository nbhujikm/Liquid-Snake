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

enum class Address { PERSISTENT_STORAGE, NET, CONTROL, MEDIA, FEED, SEARCH, SETTINGS, SUPERVISOR, UI }

interface Block {
    fun connect(registry: ModuleRegistry) {}
    suspend fun init() {}
    fun disconnect() {}
    suspend fun dispose() {}
    fun lifecycle(visible: Boolean) {}
}

class ModuleRegistry {
    private val blocks = linkedMapOf<Address, Block>()
    private var sealed = false

    fun <T : Block> register(address: Address, block: T): T {
        check(!sealed)
        check(address !in blocks) { "Duplicate address: $address" }
        blocks[address] = block
        return block
    }

    fun get(address: Address): Block = blocks.getValue(address)
    inline fun <reified T : Block> require(address: Address): T = get(address) as T
    fun has(address: Address): Boolean = address in blocks
    fun entries(): List<Pair<Address, Block>> = blocks.map { it.key to it.value }
    fun seal() { sealed = true }
}

class Publication<T>(initial: T, private val onError: (Exception) -> Unit = {}) {
    private val listeners = linkedSetOf<(T) -> Unit>()
    var value: T = initial
        private set

    fun publish(next: T) {
        value = next
        listeners.toList().forEach { observer ->
            try {
                observer(next)
            } catch (error: Exception) {
                onError(error)
            }
        }
    }

    fun subscribe(observer: (T) -> Unit): () -> Unit {
        observer(value)
        listeners.add(observer)
        return { listeners.remove(observer) }
    }
}

interface Storage {
    suspend fun read(key: String): String?
    suspend fun write(key: String, value: String)
}

class PersistentStorage(private val backend: Storage) : Block {
    suspend fun read(owner: Address): String? = backend.read("liquid-snake.$owner")
    suspend fun write(owner: Address, value: String) = backend.write("liquid-snake.$owner", value)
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
) : Block {
    private val connected = mutableListOf<Block>()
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
            check(Address.entries.all(registry::has))
            registry.seal()
            var owner = Address.SUPERVISOR
            try {
                val blocks = registry.entries().filter { it.second !== this@Supervisor }
                    .sortedBy { it.first == Address.UI }
                for ((address, block) in blocks) {
                    owner = address
                    connected += block
                    block.connect(registry)
                }
                for ((address, block) in blocks) {
                    owner = address
                    started += block
                    block.init()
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
        journal.value = (journal.value + Diagnostic(owner, message, contentId)).takeLast(100).snapshotList()
    }

    fun report(owner: Address) {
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
                val module = registry.get(owner)
                if (module is Recoverable) module.recover() else restart()
                if (faults[owner] === fault) faults.remove(owner)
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
        val byBlock = registry.entries().associate { it.second to it.first }
        for (block in connected.toList().asReversed()) {
            try { block.disconnect() } catch (_: Exception) { report(byBlock.getValue(block)) }
        }
        connected.clear()
        for (block in started.toList().asReversed()) {
            try { block.dispose() } catch (_: Exception) { report(byBlock.getValue(block)) }
        }
        started.clear()
    }
}
