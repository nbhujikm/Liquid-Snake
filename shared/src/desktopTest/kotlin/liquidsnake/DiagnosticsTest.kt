package liquidsnake

import java.util.zip.ZipInputStream
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import kotlin.test.*

internal open class MemoryDisk : DiagnosticDisk {
    val files = mutableMapOf<String,String>()
    override fun segments() = files.keys.toList()
    override fun readSegment(key: String) = files[key]
    override fun appendSegment(key: String, lines: String): Boolean {
        files[key] = files[key].orEmpty() + lines
        return true
    }
    override fun removeSegment(key: String) = files.remove(key) != null
}

internal fun TraceArchive.unpack(): Map<String,String> = ZipInputStream(bytes.inputStream()).use { zip ->
    buildMap {
        while (true) {
            val entry = zip.nextEntry ?: break
            put(entry.name,zip.readBytes().decodeToString())
        }
    }
}

class DiagnosticsTest {
    @Test fun cancelledDiskOperationDoesNotStopLaterWrites() = runBlocking<Unit> {
        val saved = CompletableDeferred<String>()
        val disk = object : MemoryDisk() {
            var first = true
            override fun appendSegment(key: String, lines: String): Boolean {
                if (first) {
                    first = false
                    throw CancellationException("I/O cancelled")
                }
                saved.complete(lines)
                return super.appendSegment(key, lines)
            }
        }
        val journal = DiagnosticJournal(this, disk)
        try {
            journal.emit(Address.MEDIA, Stage.LOAD, ResultKind.STARTED)
            journal.emit(Address.MEDIA, Stage.CONFIRM, ResultKind.OK)
            assertContains(withTimeout(5000) { saved.await() }, "CONFIRM")
            assertTrue(journal.state.value.current.incomplete)
            assertIs<Accepted>(journal.clear())
        } finally { journal.close() }
    }

    @Test fun backgroundPlaylistFailureIsDeliveredOnceAndSaved() = runBlocking {
        val disk = MemoryDisk()
        val journal = DiagnosticJournal(this,disk)
        val ctx = journal.root()
        journal.visible = false
        journal.emit(Address.MEDIA, Stage.LOAD, ResultKind.FAILED, ctx, Action.NEXT, generation=4,
            data=Measurement(domain=FailureDomain.PLAYLIST_POSITION,code=1), notify=true)
        assertNull(journal.state.value.alert)
        journal.visible = true
        val first = assertNotNull(journal.state.value.alert)
        journal.emit(Address.CONTROL, Stage.ACTIVATE, ResultKind.REJECTED, ctx, Action.NEXT, notify=true)
        assertSame(first,journal.state.value.alert)
        assertEquals(listOf(first),journal.state.value.alerts)
        journal.close()
        assertContains(disk.files.values.joinToString(""),first.errorId!!)
        assertIs<Accepted>(journal.export(first.errorId))
        val archive = journal.state.value.archive!!.unpack()
        for (name in listOf("trace.jsonl","report.md","error.json"))
            assertContains(archive.getValue(name),first.errorId)
    }

    @Test fun firstRefusalIsStableAcrossCancellationExportAndRestart() = runBlocking {
        val disk = MemoryDisk()
        val journal = DiagnosticJournal(this,disk)
        val a = journal.root()
        val b = journal.root()
        repeat(140) { journal.emit(Address.NET,Stage.GET,ResultKind.OK,a) }
        journal.emit(Address.MEDIA,Stage.SABR_POST,ResultKind.FAILED,a,
            data=Measurement(1,403,0,null,BodyRead.UNREAD))
        journal.emit(Address.NET,Stage.TRANSPORT,ResultKind.FAILED,b,
            data=Measurement(domain=FailureDomain.URL,code=-1009),notify=true)
        val second = assertNotNull(journal.state.value.alert)
        journal.emit(Address.MEDIA,Stage.CANCEL,ResultKind.CANCELLED,a,notify=true)
        assertSame(second,journal.state.value.alert)
        journal.emit(Address.CONTROL,Stage.ACTIVATE,ResultKind.REJECTED,a,notify=true)
        val first = assertNotNull(journal.state.value.alert)
        assertEquals(141L, first.number)
        val secret = "SENSITIVE-marker"
        journal.emit(Address(secret),Stage.RECORD,ResultKind.OK,action=Action("https://host/?key=$secret"))
        assertIs<Accepted>(journal.export(first.errorId))
        val files = journal.state.value.archive!!.unpack()
        assertEquals(setOf("trace.jsonl","report.md","environment.json","error.json"),files.keys)
        assertTrue(files.values.none { secret in it })
        val rows = files.getValue("trace.jsonl").trim().lines()
        assertEquals(145,rows.size)
        assertTrue(rows[140].contains("\"bytesRead\":null"))
        assertTrue(rows[140].contains("\"contentLength\":0"))
        assertTrue(rows[140].contains("\"body\":\"UNREAD\""))
        assertTrue(first.errorId!! in files.getValue("error.json"))
        assertTrue(first.errorId in files.getValue("report.md"))
        journal.close()
        assertTrue(disk.files.values.none { secret in it })
        val restored = DiagnosticJournal(this,disk)
        val previous = withTimeout(5000) { restored.state.first { it.previous.isNotEmpty() }.previous.single() }
        assertFalse(previous.incomplete)
        assertNull(restored.state.value.alert)
        assertIs<Accepted>(restored.export(second.errorId))
        assertTrue(second.errorId!! in restored.state.value.archive!!.unpack().getValue("error.json"))
        assertIs<Accepted>(restored.clear())
        assertTrue(disk.files.isEmpty())
        restored.close()
    }

    @Test fun noDiskSpacePreservesOriginalErrorAndMemoryExport() = runBlocking {
        val journal = DiagnosticJournal(this,object : MemoryDisk() {
            override fun appendSegment(key: String, lines: String): Boolean = error("Set-Cookie: SECRET")
        })
        journal.emit(Address.NET,Stage.UTF8,ResultKind.FAILED,data=Measurement(status=200,domain=FailureDomain.UTF8),notify=true)
        val state = withTimeout(5000) { journal.state.first { it.current.incomplete } }
        assertEquals(Stage.UTF8,state.alert?.stage)
        assertIs<Accepted>(journal.export(null))
        val output = journal.state.value.archive!!.unpack()
        assertTrue(output.values.none { "SECRET" in it })
        assertTrue(output.getValue("environment.json").contains("\"incomplete\":true"))
        journal.close()
    }

    @Test fun rotationBoundsTheRecoveredWindowAndReportsGaps() = runBlocking {
        val completed = kotlinx.coroutines.channels.Channel<Unit>(1)
        val disk = object : MemoryDisk() {
            var count = 0
            override fun appendSegment(key: String, lines: String): Boolean {
                val ok = super.appendSegment(key,lines)
                if (++count % 128 == 0) completed.trySend(Unit)
                return ok
            }
        }
        val journal = DiagnosticJournal(this,disk)
        repeat(17) {
            repeat(128) { journal.emit(Address.MEDIA,Stage.POSITION,ResultKind.OK) }
            // Wait for the last append of each segment instead of timing the worker.
            withTimeout(5000) { completed.receive() }
        }
        journal.close()
        assertEquals(16,disk.files.size)
        assertEquals(2048,journal.state.value.current.events.size)
        assertTrue(journal.state.value.current.incomplete)
        assertIs<Accepted>(journal.export(null))
        val zip = journal.state.value.archive!!.unpack()
        assertTrue("\"1..129\"" in zip.getValue("environment.json"))
        assertEquals(JsonNull,Json.parseToJsonElement(zip.getValue("error.json")).jsonObject["errorId"])
    }
}
