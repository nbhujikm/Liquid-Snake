@file:OptIn(kotlin.time.ExperimentalTime::class)

package liquidsnake

import kotlinx.collections.immutable.persistentListOf
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.random.Random
import kotlin.time.Clock
import kotlin.time.TimeSource

private val segmentKey = Regex("[0-9]{13}-[0-9]{6}-[0-9]+")

/** Owned by SUPERVISOR. Snapshots and sequence allocation stay on the serial dispatcher. */
internal class DiagnosticJournal(private val scope: CoroutineScope, private val disk: DiagnosticDisk,
                                 private val environment: TraceEnvironment? = null) {
    private val start = TimeSource.Monotonic.markNow()
    private val id = Clock.System.now().toEpochMilliseconds().toString() + "-" + Random.nextInt(100000,1000000)
    private var serial = 0L
    private var sequence = 0L
    private var events = persistentListOf<TraceEvent>()
    private var previous = persistentListOf<TraceSession>()
    private var alert: TraceEvent? = null
    private var incomplete = false
    private var busy = false
    private var archive: TraceArchive? = null
    private var problem: String? = null
    private var alerts = persistentListOf<TraceEvent>()
    private var deferredAlerts = persistentListOf<TraceEvent>()
    var visible = true
        set(value) {
            field = value
            if (value) {
                ensureWriter()
                if (deferredAlerts.isNotEmpty()) {
                    deferredAlerts.forEach(::deliver)
                    deferredAlerts = persistentListOf()
                    publish()
                }
            }
        }
    private fun deliver(event: TraceEvent) {
        if (alerts.size == 32) alerts = alerts.removeAt(0)
        alerts = alerts.add(event)
        // A disk error must not hide the original failure in an export.
        if (alert == null || event.data.domain != FailureDomain.DISK) alert = event
    }
    var detailed = true
    private fun snapshot() = TraceState(TraceSession(id,events,incomplete,environment),previous,alert,busy,archive,problem,alerts)
    private val value = MutableStateFlow(snapshot())
    val state = value.asStateFlow()
    private fun publish() { value.value = snapshot() }
    private class Write(val event: TraceEvent?, val clear: CompletableDeferred<Boolean>? = null)
    private val writes = Channel<Write>(512)

    private fun restore(): List<TraceSession> {
        val names = disk.segments().filter(segmentKey::matches).sortedDescending()
        val groups = names.groupBy { it.substringBeforeLast('-') }
        for (old in groups.keys.drop(3)) for (name in groups.getValue(old)) check(disk.removeSegment(name))
        return groups.keys.take(3).map { session ->
            var damaged = false
            val rows = mutableListOf<TraceEvent>()
            val parts = groups.getValue(session).sortedBy { it.substringAfterLast('-').toLong() }
            for (name in parts.takeLast(16)) {
                val text = disk.readSegment(name)
                if (text == null || !text.endsWith('\n')) damaged = true
                text?.lineSequence()?.filter { it.isNotBlank() }?.take(128)?.forEach { line ->
                    try { rows += TraceEvent.parse(line,session) } catch (_: Exception) { damaged = true }
                }
            }
            TraceSession(session, rows.snapshotList(), damaged || rows.lastOrNull()?.stage != Stage.CLEANUP ||
                rows.withIndex().any { it.value.number != it.index + 1L })
        }
    }

    private val keys = mutableListOf<String>()
    private var worker: Job? = null
    private var closed = false
    private var restored = false
    private var diskFailed = false

    init { ensureWriter() }

    fun ensureWriter() {
        if (closed || !scope.isActive || worker?.isCompleted == false) return
        val handler = CoroutineExceptionHandler { _, _ ->
            scope.launch {
                if (!closed) {
                    diskFailure()
                    delay(500)
                    ensureWriter()
                }
            }
        }
        worker = scope.launch(handler, start = CoroutineStart.LAZY) {
            if (!restored) {
                try {
                    val recovered = withContext(Dispatchers.Default) { restore() }
                    previous = previous.addAll(recovered)
                    publish()
                } catch (_: Exception) {
                    currentCoroutineContext().ensureActive()
                    diskFailure()
                }
                restored = true
            }
            for (item in writes) {
                var ok = false
                try {
                    withContext(Dispatchers.Default) { persist(item.event) }
                    ok = true
                    diskFailed = false
                } catch (_: Exception) {
                    // Cancellation of a single I/O call is recoverable. Owner shutdown is not.
                    currentCoroutineContext().ensureActive()
                    diskFailure()
                } finally {
                    item.clear?.complete(ok)
                }
            }
        }.also { it.start() }
    }

    private fun diskFailure() {
        incomplete = true
        if (diskFailed || closed) { publish(); return }
        diskFailed = true
        val code = (disk as? DiagnosticDiskStatus)?.lastErrorCode?.takeIf { it != 0 }
        emit(Address.SUPERVISOR, Stage.FAULT, ResultKind.FAILED,
            data = Measurement(domain = FailureDomain.DISK, code = code), notify = true)
    }

    private fun persist(row: TraceEvent?) {
        if (row == null) {
            for (name in disk.segments().filter(segmentKey::matches)) check(disk.removeSegment(name))
            keys.clear()
            return
        }
        val key = "$id-${(row.number-1)/128}"
        if (key !in keys) keys.add(key)
        while (keys.size > 16) {
            check(disk.removeSegment(keys.first()))
            keys.removeAt(0)
        }
        check(disk.appendSegment(key,row.json().toString() + "\n"))
    }

    fun root(): TraceContext = (++serial).let { TraceContext(it,it) }
    fun child(parent: TraceContext) = TraceContext(parent.trace, ++serial, parent.operation)
    fun link(dispatch: Dispatch): TraceLink = dispatch.link ?: TraceLink(this,root()).also { dispatch.link = it }

    fun emit(owner: Address, stage: Stage, result: ResultKind, ctx: TraceContext = root(), action: Action? = null,
             generation: Long? = null, scope: Long? = null, session: Long? = null, data: Measurement = Measurement(),
             short: Boolean? = null, notify: Boolean = false) {
        if (!detailed && stage in setOf(Stage.CONNECT, Stage.PORT, Stage.POSITION) && result == ResultKind.OK) return
        val number = ++sequence
        val failure = result == ResultKind.FAILED || result == ResultKind.REJECTED
        val event = TraceEvent(number,Clock.System.now().toString(),start.elapsedNow().inWholeMilliseconds,
            owner.name,stage,result,ctx.trace,ctx.operation,ctx.parent,action?.name,generation,scope,session,data,
            if (failure) "$id-$number" else null,visible,short)
        if (events.size >= 2048) { events = events.removeAt(0); incomplete = true }
        events = events.add(event)
        if (!writes.trySend(Write(event)).isSuccess) incomplete = true
        if (notify && failure) {
            val first = events.first { it.trace == ctx.trace && it.errorId != null }
            if (alerts.none { it === first } && deferredAlerts.none { it === first }) {
                if (visible) deliver(first) else {
                    if (deferredAlerts.size == 32) deferredAlerts = deferredAlerts.removeAt(0)
                    deferredAlerts = deferredAlerts.add(first)
                }
            }
        }
        publish()
    }

    suspend fun export(target: String?): Outcome {
        if (busy) return Rejected("Архив уже готовится")
        val session = (listOf(value.value.current) + previous).find { target == null || it.id == target ||
            it.events.any { row -> row.errorId == target } }
        if (session == null) {
            problem = "Журнал уже недоступен"
            publish()
            return Rejected(problem!!)
        }
        busy = true; problem = null; archive = null; publish()
        return try {
            val bytes = withContext(Dispatchers.Default) { traceZip(session,target) }
            archive = TraceArchive("LiquidSnake-${session.id}-${++serial}.zip",bytes)
            Accepted()
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { problem = "Не удалось создать архив"; Rejected(problem!!) }
        finally { busy = false; publish() }
    }

    suspend fun clear(): Outcome {
        if (busy) return Rejected("Архив ещё готовится")
        ensureWriter()
        val done = CompletableDeferred<Boolean>()
        if (!writes.trySend(Write(null,done)).isSuccess) return Rejected("Запись журнала занята")
        events = persistentListOf(); previous = persistentListOf(); archive = null; alert = null
        alerts = persistentListOf(); deferredAlerts = persistentListOf()
        incomplete = false; problem = null; publish()
        val ok = withTimeoutOrNull(15000) { done.await() } ?: false
        previous = persistentListOf()
        if (!ok) problem = "Часть файлов не удалось удалить"
        publish()
        return if (ok) Accepted() else Rejected(problem!!)
    }

    suspend fun close() {
        if (closed) return
        ensureWriter()
        closed = true
        emit(Address.SUPERVISOR,Stage.CLEANUP,ResultKind.OK)
        writes.close()
        withTimeoutOrNull(3000) { worker?.join() }
    }
}
