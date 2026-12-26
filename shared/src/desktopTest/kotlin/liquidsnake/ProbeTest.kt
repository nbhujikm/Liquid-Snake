package liquidsnake

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assume.assumeTrue
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import kotlin.test.*

/** Explicit Windows probe. A successful test means the evidence was captured, not that the provider played media. */
class ProbeTest {
    @Test fun capture() {
        val run = System.getenv("LIQUID_SNAKE_PROBE")
        assumeTrue("Use tools/run-sabr.ps1",run != null)
        val directory = File(requireNotNull(run))
        val (revision,kind,id,mode,dirty) = directory.resolve("input.txt").readLines()
        require(videoId.matches(id))
        runBlocking {
            val log = DiagnosticJournal(this,MemoryDisk(),TraceEnvironment(revision,"1","Windows",mode))
            val ctx = log.root()
            val short = kind.equals("Shorts",true)
            log.emit(Address.MEDIA,Stage.LOAD,ResultKind.STARTED,ctx,short=short)
            try {
                when {
                    mode.equals("Pilot",true) -> {
                        val rows = directory.resolve("pilot.txt").readLines()
                        require(rows.isNotEmpty())
                        for (row in rows) {
                            val parts = row.split(" ")
                            fun number(index:Int) = parts[index].toLong().takeIf { it >= 0 }
                            val step = Stage.valueOf(parts[0])
                            val status = number(2)?.toInt()
                            val read = number(4)
                            val result = ResultKind.valueOf(parts[5])
                            log.emit(Address.NET,step,result,ctx,data=Measurement(
                                request=number(1)?.toInt()?.takeIf { it > 0 },status=status,
                                declared=number(3),received=read,read=when {
                                    status == null -> null
                                    read == null -> BodyRead.UNREAD
                                    read == 16384L && number(3) == read -> BodyRead.COMPLETE
                                    else -> BodyRead.PARTIAL
                                }))
                        }
                    }
                    mode.equals("Live",true) -> {
                        val call = Dispatch()
                        call.link = TraceLink(log,ctx)
                        val transport = ProbeTransport(call.link!!)
                        val net = Net(this,transport)
                        try {
                            val context = RequestContext(if (short) ContextKind.SHORT_LIBRARY else ContextKind.WATCH,
                                contentId=id)
                            val page = net.page(Message(Address.FEED,Address.NET,call,PageRequest(context)))
                            // FEED seeds the selected Short separately. The sequence contains its neighbours.
                            val matched = transport.selected == id && if (short)
                                page.rows.any { it.kind == ContentKind.SHORT && it.id != id }
                            else page.current?.id == id
                            log.emit(Address.NET,Stage.PARSE,if (matched) ResultKind.OK else ResultKind.FAILED,ctx)
                        } catch (e: CancellationException) { throw e }
                        catch (_: Exception) {
                            if (log.state.value.current.events.none { it.errorId != null })
                                log.emit(Address.NET,Stage.PARSE,ResultKind.FAILED,ctx)
                        } finally { net.dispose() }
                    }
                    else -> {
                        require(mode.equals("Local",true))
                        // Diagnostic contract fixture, deliberately independent of the requested ID.
                        log.emit(Address.NET,Stage.SABR_POST,ResultKind.FAILED,ctx,
                            data=Measurement(1,403,0,null,BodyRead.UNREAD))
                        log.emit(Address.MEDIA,Stage.CANCEL,ResultKind.CANCELLED,ctx)
                    }
                }
                log.emit(Address.MEDIA,Stage.RELEASE,ResultKind.OK,ctx)
                assertIs<Accepted>(log.export(null))
                val archive = log.state.value.archive!!
                val files = archive.unpack()
                assertEquals(4,files.size)
                assertFalse(files.values.any { id in it })
                directory.resolve("diagnostics.zip").writeBytes(archive.bytes)
                val rows = log.state.value.current.events
                directory.resolve("outcome.txt").writeText(buildString {
                    appendLine("$revision dirty=$dirty $kind $mode (no AVPlayer)")
                    rows.forEach { appendLine(it.summary) }
                })
            } finally { log.close() }
        }
    }

    private class ProbeTransport(val trace:TraceLink) : NetworkTransport {
        var selected: String? = null
        private var serial = 0
        override suspend fun request(url:String,headers:Map<String,String>,body:String?): HttpsReply {
            val stage = if (body == null) Stage.GET else Stage.POST
            val ticket = ++serial
            trace.emit(Address.NET,stage,ResultKind.STARTED,Measurement(request=ticket))
            var status: Int? = null
            var declared: Long? = null
            var read: Long? = null
            try {
                val bytes = withContext(Dispatchers.IO) {
                    val uri = URI.create(url)
                    require(uri.scheme == "https" && uri.host == "www.youtube.com")
                    val c = uri.toURL().openConnection() as HttpURLConnection
                    try {
                        c.instanceFollowRedirects = false
                        c.connectTimeout = 10000
                        c.readTimeout = 15000
                        headers.forEach(c::setRequestProperty)
                        if (body != null) {
                            c.doOutput = true
                            c.outputStream.use { it.write(body.encodeToByteArray()) }
                        }
                        status = c.responseCode.takeIf { it in 100..599 }
                        declared = c.contentLengthLong.takeIf { it >= 0 }
                        val stream = if (status in 200..299) c.inputStream else c.errorStream
                        stream?.use { it.readNBytes(16*1024*1024+1) }
                    } finally { c.disconnect() }
                }
                read = bytes?.size?.toLong()
                require((read ?: 0) <= 16*1024*1024)
                val http = requireNotNull(status)
                val text = bytes?.decodeToString(throwOnInvalidSequence=true)
                trace.emit(Address.NET,stage,if (http in 200..299) ResultKind.OK else ResultKind.FAILED,
                    Measurement(ticket,http,declared,read,if (bytes == null) BodyRead.UNREAD else BodyRead.COMPLETE))
                if (http in 200..299) {
                    requireNotNull(text)
                    if ("/v1/navigation/resolve_url?" in url)
                        selected = Json.parseToJsonElement(text).at("endpoint","reelWatchEndpoint","videoId").string()
                    if ("/v1/next?" in url)
                        selected = Json.parseToJsonElement(text).at("currentVideoEndpoint","watchEndpoint","videoId").string()
                }
                return HttpsReply(http,text.orEmpty())
            } catch (e: CancellationException) {
                trace.emit(Address.NET,stage,ResultKind.CANCELLED,Measurement(ticket,status,declared,read))
                throw e
            } catch (e: Exception) {
                trace.emit(Address.NET,if (e is java.nio.charset.CharacterCodingException) Stage.UTF8 else Stage.TRANSPORT,
                    ResultKind.FAILED,Measurement(ticket,status,declared,read))
                throw e
            }
        }
    }
}
