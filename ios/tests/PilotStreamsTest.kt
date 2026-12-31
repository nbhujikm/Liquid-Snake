package liquidsnake.ios

import java.net.HttpURLConnection
import java.net.URI
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import liquidsnake.*
import kotlin.test.*

class PilotStreamsTest {
    private val id = "aqz-KE-bpKQ"
    private val manifest = "https://manifest.googlevideo.com/api/manifest/hls_playlist/test.m3u8"
    private val base = "https://test.googlevideo.com/videoplayback?"
    private fun format(url: String, codecs: String, height: Int = 720, width: Int = 1280) = buildJsonObject {
        put("url",base + url)
        put("mimeType",(if (codecs.startsWith("mp4a")) "audio" else "video") + "/mp4; codecs=\"" + codecs + "\"")
        put("height",height)
        put("width",width)
    }
    private val audio = format("atype=original","mp4a.40.2")
    private val video = format("portrait","avc1.4D401F",1280,720)
    private fun response(adaptive: List<JsonObject> = listOf(audio,video), muxed: List<JsonObject> = emptyList(),
                         hls: String? = manifest, status: String = "OK", videoId: String = id) = buildJsonObject {
        putJsonObject("videoDetails") { put("videoId",videoId); put("lengthSeconds","81") }
        putJsonObject("playabilityStatus") { put("status",status) }
        putJsonObject("streamingData") {
            if (hls != null) put("hlsManifestUrl",hls)
            put("adaptiveFormats",JsonArray(adaptive))
            put("formats",JsonArray(muxed))
        }
    }

    @Test fun hlsAndSeparateTracks() {
        val source = PilotStreams.select(id,response(listOf(audio,video,format("dub","mp4a.40.2"),
            format("hd","avc1.64002A",1080,1920))))
        assertEquals(manifest,source.manifest)
        assertEquals(base + "portrait",source.video)
        assertEquals(base + "atype=original",source.audio)
        assertEquals(720,source.height)
        assertEquals(81.0,source.duration)
        assertTrue(assertNotNull(source.hlsSource).headers.isEmpty())
        assertNull(source.splitAdaptive)
    }

    @Test fun adaptiveRangesAreInclusiveAndKeepTheDirectPair() {
        fun indexed(row:JsonObject,start:Long) = buildJsonObject {
            row.forEach { (k,v) -> put(k,v) }
            putJsonObject("initRange") { put("start","0"); put("end","599") }
            putJsonObject("indexRange") { put("start",start); put("end",start+199) }
            put("approxDurationMs","81250")
        }
        val v = indexed(video,600)
        val a = indexed(audio,700)
        val source = PilotStreams.select(id,response(listOf(v,a),hls=null))
        val split = assertNotNull(source.splitAdaptive)
        assertEquals(source.video,split.video.url)
        assertEquals(source.audio,split.audio.url)
        assertEquals(0L,split.video.startOfInit)
        assertEquals(599L,split.video.endOfInit)
        assertEquals(600L,split.video.indexStart)
        assertEquals(899L,split.audio.indexEnd)
        assertEquals("avc1.4d401f",split.video.codec)
        assertEquals("mp4a.40.2",split.audio.codec)
        assertEquals(81.25,split.video.duration)
        val dub = JsonObject(indexed(format("dub","mp4a.40.2"),900) + ("audioTrack" to buildJsonObject {
            put("displayName","English")
        }))
        val hd = indexed(format("hd","avc1.64002A",1080,1920),800)
        val alternatives = assertNotNull(PilotStreams.select(id,response(listOf(
            dub,a,v,hd,indexed(format("4k","avc1.64002A",2160,3840),800),
            format("no-index","avc1.64002A",480,854)),hls=null)).splitAdaptive)
        assertEquals(setOf("720p","1080p"),alternatives.videos.keys)
        assertEquals(base+"hd",alternatives.videos["1080p"]?.url)
        assertEquals(split.video.url,alternatives.video.url)
        assertEquals(split.audio.url,alternatives.audio.url)
        assertEquals(base+"dub",alternatives.audios["English"]?.url)
        assertEquals(alternatives.audio,alternatives.audios["Audio"])
        for (bad in listOf(indexed(video,-1),indexed(video,599),video)) {
            val direct = PilotStreams.select(id,response(listOf(bad,a),hls=null))
            assertNull(direct.splitAdaptive)
            assertEquals(source.video,direct.video)
            assertEquals(source.audio,direct.audio)
        }
    }

    @Test fun providerHeadersAreSnapshotsScopedToEachFile() {
        val headers = mutableMapOf("User-Agent" to "Fixture","Cookie" to "example=one")
        val file = AppleMediaFile("https://cdn.example/movie.mp4",headers,"cdn.example")
        headers.clear()
        assertEquals("example=one",file.headers["Cookie"])
        val streams = AppleStreams(id,AppleMediaFile(manifest),AppleMP4(file,null,720),81.0)
        assertTrue(assertNotNull(streams.hlsSource).headers.isEmpty())
        assertEquals(file.headers,streams.regular?.video?.headers)
    }

    @Test fun originalTrackLanguageComesOnlyFromProviderMetadata() {
        val original = JsonObject(audio + ("audioTrack" to buildJsonObject { put("id","fr-CA.4") }))
        assertEquals("fr-CA",PilotStreams.select(id,response(listOf(original,video))).originalLanguage)
        assertEquals("",PilotStreams.select(id,response()).originalLanguage)
    }

    @Test fun explicitOriginalPairSurvivesDefaultEnglishAndMuxedFallback() {
        val original = JsonObject(format("russian","mp4a.40.2") + ("audioTrack" to buildJsonObject {
            put("id","ru.4"); put("displayName","Русский (оригинал)")
        }))
        val dub = JsonObject(format("atype=dubbed","mp4a.40.2") + ("audioTrack" to buildJsonObject {
            put("id","en.1"); put("audioIsDefault",true)
        }))
        val source = PilotStreams.select(id,response(listOf(dub,original,video),
            muxed=listOf(format("mux","avc1.42001E, mp4a.40.2"))))
        assertEquals("ru",source.originalLanguage)
        assertEquals(base + "russian",source.originalAudio)
        assertEquals(base + "portrait",source.originalVideo)
        assertEquals(720,source.originalHeight)
        assertEquals(base + "mux",source.video)
        assertNull(PilotStreams.select(id,response(listOf(dub,video))).originalAudio)
    }

    @Test fun preferMuxedAndRejectInvalidSources() {
        val source = PilotStreams.select(id,response(muxed=listOf(format("mux","avc1.42001E, mp4a.40.2")),hls=null))
        assertEquals(base + "mux",source.video)
        assertNull(source.audio)
        val drm = JsonObject(video + ("drmFamilies" to JsonArray(emptyList())))
        for (body in listOf(response(videoId="rOl9QizVkjk"),response(status="LOGIN_REQUIRED"),
                response(listOf(drm,audio),hls=null),response(listOf(audio),hls="https://untrusted.invalid/file.m3u8"),
                response(listOf(video),hls=null))) {
            assertFailsWith<StreamUnavailable> { PilotStreams.select(id,body) }
        }
    }

    @Test fun frameRateBelongsToTheChosenAVCOrHEVCTrackEvenInPortrait() {
        val unsupported = JsonObject(format("av1","av01.0.08M.08") + ("fps" to JsonPrimitive(60)))
        val opus = JsonObject(format("opus","opus") + ("mimeType" to JsonPrimitive("audio/webm; codecs=\"opus\"")))
        for (codec in listOf("avc1.4D401F","hvc1.1.6.L93.B0")) {
            val portrait = JsonObject(format("portrait",codec,1280,720) + ("fps" to JsonPrimitive(24)))
            val streams = PilotStreams.select(id,response(listOf(unsupported,audio,portrait,
                format("vp9","vp09.00.10.08"),opus),hls=null))
            assertEquals(base + "portrait",streams.video)
            assertEquals(base + "atype=original",streams.audio)
            assertEquals(24,streams.fps)
        }
    }

    @Test fun acceptsEquivalentCodecParameterSpacingWithoutAcceptingUnsupportedTracks() {
        fun mime(row:JsonObject,type:String) = JsonObject(row + ("mimeType" to JsonPrimitive(type)))
        val sound = mime(audio,"audio/mp4;codecs=\"mp4a.40.2\"")
        val image = mime(video,"video/mp4; CODECS = \"avc1.42001E\"")
        assertEquals(base+"portrait",PilotStreams.select(id,response(listOf(sound,image),hls=null)).video)
        val bad = mime(video,"video/mp4;codecs=\"vp09.00.10.08\"")
        assertEquals(FailureDomain.NO_COMPATIBLE_FORMAT,assertFailsWith<StreamUnavailable> {
            PilotStreams.select(id,response(listOf(sound,bad),hls=null))
        }.domain)
        assertEquals(FailureDomain.LOGIN_REQUIRED,assertFailsWith<StreamUnavailable> {
            PilotStreams.select(id,response(status="LOGIN_REQUIRED"))
        }.domain)
    }

    private inner class Chain(val step: suspend (Int) -> HttpsReply) : NetworkTransport, PlayerAuthorization {
        val clients = mutableListOf<String>()
        var visitors = 0
        var accountCalls = 0
        var signed: suspend () -> HttpsReply? = { null }
        private var last:Triple<String,Map<String,String>,String>? = null
        override suspend fun requestPlayer(url:String,headers:Map<String,String>,body:String):AccountPlayerReply? {
            assertEquals(last,Triple(url,headers,body))
            assertEquals(1,++accountCalls)
            return signed()?.let { AccountPlayerReply(it,7L) }
        }
        override suspend fun request(url:String,headers:Map<String,String>,body:String?):HttpsReply {
            assertFalse(headers.keys.any { it.lowercase() in setOf("authorization","cookie") })
            val json = Json.parseToJsonElement(assertNotNull(body)).jsonObject
            val context = json.getValue("context").jsonObject
            val client = context.getValue("client").jsonObject
            val name = client.getValue("clientName").jsonPrimitive.content
            if (url == PilotStreams.VISITOR) {
                assertEquals("VISIONOS",name)
                assertEquals(1,++visitors)
                return HttpsReply(200,"""{"responseContext":{"visitorData":"private-visitor"}}""")
            }
            assertTrue(url.startsWith(PilotStreams.PLAYER))
            assertEquals(id,json.getValue("videoId").jsonPrimitive.content)
            assertEquals("private-visitor",client.getValue("visitorData").jsonPrimitive.content)
            assertEquals(name == "VISIONOS","deviceModel" in client)
            assertEquals(name == "TVHTML5_SIMPLY_EMBEDDED_PLAYER","thirdParty" in context)
            if ("thirdParty" in context)
                assertEquals("https://youtube.com",context.getValue("thirdParty").jsonObject.getValue("embedUrl").jsonPrimitive.content)
            if (name != "VISIONOS")
                assertEquals(client.getValue("clientVersion").jsonPrimitive.content,headers["X-YouTube-Client-Version"])
            if (name == "MWEB") {
                val ua = headers.getValue("User-Agent")
                assertTrue("Mobile/" in ua && "Safari/" in ua)
                assertEquals(ua,client.getValue("userAgent").jsonPrimitive.content)
            }
            clients += name
            last = Triple(url,headers,body)
            return step(clients.size)
        }
    }

    private val empty = response(emptyList(),hls=null)
    private fun ok(body:JsonObject) = HttpsReply(200,body.toString())

    @Test fun publicAndUnrelatedFailuresNeverAskTheAccount() = runBlocking {
        for (reply in listOf(ok(response()),ok(empty),ok(response(status="AGE_CHECK_REQUIRED")),
            ok(response(status="UNPLAYABLE")),ok(response(status="LOGIN_REQUIRED",videoId="rOl9QizVkjk")),
            HttpsReply(401,""),HttpsReply(403,""),HttpsReply(429,""),HttpsReply(200,"{"))) {
            val net = Chain { reply }
            if (reply.body == response().toString()) assertTrue(PilotStreams.resolve(net,id).reusableAsGuest)
            else assertFailsWith<StreamUnavailable> { PilotStreams.resolve(net,id) }
            assertEquals(0,net.accountCalls)
        }
    }

    @Test fun explicitSignInRetriesOnlyTheCurrentProfileOnce() = runBlocking {
        for (status in listOf("LOGIN_REQUIRED","AGE_VERIFICATION_REQUIRED")) {
            val denied = HttpsReply(200,"""{"playabilityStatus":{"status":"$status"}}""")
            val net = Chain { if (it < 3) ok(empty) else denied }
            net.signed = { ok(response()) }
            val streams = PilotStreams.resolve(net,id)
            assertEquals(7L,streams.accountEpoch)
            assertFalse(streams.reusableAsGuest)
            assertFalse(streams.hlsSource!!.headers.keys.any { it.equals("Authorization",true) })
            assertEquals(1,net.accountCalls)
            assertEquals(1,net.visitors)
            assertEquals(3,net.clients.size)
            for (second in listOf(null,denied,ok(empty),HttpsReply(403,""))) {
                val refused = Chain { denied }
                refused.signed = { second }
                assertFailsWith<StreamUnavailable> { PilotStreams.resolve(refused,id) }
                assertEquals(1,refused.accountCalls)
                assertEquals(1,refused.clients.size)
            }
            val preview = Chain { denied }
            assertFailsWith<StreamUnavailable> { PilotStreams.resolve(preview,id,allowAccount=false) }
            assertEquals(0,preview.accountCalls)
        }
    }

    @Test fun cancellingSignedRequestStopsTheChain() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val net = Chain { ok(response(status="LOGIN_REQUIRED")) }
        net.signed = { started.complete(Unit); awaitCancellation() }
        val job = launch { PilotStreams.resolve(net,id) }
        withTimeout(5000) { started.await() }
        job.cancelAndJoin()
        assertEquals(1,net.accountCalls)
        assertEquals(1,net.clients.size)
    }

    @Test fun eachCompatibleFormatStopsTheChain() = runBlocking {
        val cases = listOf(response(emptyList()),response(emptyList(),listOf(format("mux","avc1.42001E, mp4a.40.2")),null),
            response(hls=null),response(listOf(audio,format("hevc","hvc1.1.6.L93.B0")),hls=null),
            response(listOf(video,format("he-aac","mp4a.40.5")),hls=null))
        for (answer in cases) {
            val net = Chain { ok(answer) }
            assertEquals(id,PilotStreams.resolve(net,id).contentId)
            assertEquals(listOf("VISIONOS"),net.clients)
        }
        val tv = Chain { ok(if (it == 1) empty else cases[1]) }
        assertEquals(base+"mux",PilotStreams.resolve(tv,id).video)
        assertEquals(listOf("VISIONOS","TVHTML5_SIMPLY_EMBEDDED_PLAYER"),tv.clients)
    }

    @Test fun profilesAndReasonsSurviveJournalRoundTrip() = runBlocking {
        val net = Chain { ok(when (it) {
            1 -> JsonObject(empty - "streamingData")
            2 -> response(listOf(video),hls=null)
            else -> response()
        }) }
        val journal = DiagnosticJournal(this,MemoryDisk())
        try {
            val source = withContext(TraceLink(journal,journal.root(),7)) { PilotStreams.resolve(net,id) }
            assertEquals(manifest,source.manifest)
            val delivery = assertNotNull(source.hlsSource).headers
            assertEquals(setOf("User-Agent","Referer"),delivery.keys)
            assertTrue("Safari/" in delivery.getValue("User-Agent"))
            assertEquals(delivery,source.regular?.video?.headers)
            assertEquals(delivery,source.regular?.audio?.headers)
            assertEquals(delivery,source.original?.audio?.headers)
            assertEquals(listOf("VISIONOS","TVHTML5_SIMPLY_EMBEDDED_PLAYER","MWEB"),net.clients)
            val session = journal.state.value.current
            val rows = session.events.filter { it.stage == Stage.FORMAT_SELECTION }
            assertEquals(net.clients,rows.map { it.data.client?.name })
            assertEquals(listOf(ResultKind.SKIPPED,ResultKind.SKIPPED,ResultKind.OK),rows.map { it.result })
            assertEquals(listOf(FailureDomain.STREAMS_MISSING,FailureDomain.NO_COMPATIBLE_FORMAT,null),rows.map { it.data.domain })
            for (row in rows) {
                assertEquals(200,row.data.status)
                assertEquals(Playability.OK,row.data.playability)
                assertNull(row.errorId)
                val json = row.json().toString()
                assertFalse(listOf("private-visitor","Mozilla",id,"https://").any { it in json })
                assertEquals(row.data,TraceEvent.parse(json,session.id).data)
            }
        } finally { journal.close() }
    }

    @Test fun exportedFailureIdentifiesTheRejectedClient() = runBlocking {
        val net = Chain { if (it == 1) ok(empty) else ok(response(status="UNPLAYABLE")) }
        val journal = DiagnosticJournal(this,MemoryDisk())
        try {
            assertFailsWith<StreamUnavailable> {
                withContext(TraceLink(journal,journal.root())) { PilotStreams.resolve(net,id) }
            }
            journal.export(null)
            val files = assertNotNull(journal.state.value.archive).unpack()
            val error = Json.parseToJsonElement(files.getValue("error.json")).jsonObject.getValue("failure").jsonObject
            assertEquals("TVHTML5_SIMPLY_EMBEDDED_PLAYER",error.getValue("client").jsonPrimitive.content)
            assertEquals(200,error.getValue("http").jsonPrimitive.int)
            assertEquals("UNPLAYABLE",error.getValue("playability").jsonPrimitive.content)
            assertEquals("UNPLAYABLE",error.getValue("domain").jsonPrimitive.content)
        } finally { journal.close() }
    }

    @Test fun incompatibleResultsAreBoundedAndNeverCombined() = runBlocking {
        val net = Chain { ok(response(listOf(if (it == 2) video else audio),hls=null)) }
        assertEquals(FailureDomain.NO_COMPATIBLE_FORMAT,assertFailsWith<StreamUnavailable> {
            PilotStreams.resolve(net,id)
        }.domain)
        assertEquals(3,net.clients.size)
    }

    @Test fun terminalFailuresDoNotTryAnotherProfile() = runBlocking {
        val protected = JsonObject(empty + ("streamingData" to buildJsonObject { putJsonArray("licenseInfos") {} }))
        for ((reply,domain) in listOf(ok(response(status="LOGIN_REQUIRED")) to FailureDomain.LOGIN_REQUIRED,
            ok(response(status="UNPLAYABLE")) to FailureDomain.UNPLAYABLE, ok(protected) to FailureDomain.STREAMS_PROTECTED,
            ok(response(videoId="rOl9QizVkjk")) to FailureDomain.VIDEO_MISMATCH,
            HttpsReply(200,"{") to FailureDomain.PLAYER_JSON, HttpsReply(429,"") to FailureDomain.PLAYER_HTTP)) {
            val net = Chain { if (it == 1) ok(empty) else reply }
            assertEquals(domain,assertFailsWith<StreamUnavailable> { PilotStreams.resolve(net,id) }.domain)
            assertEquals(2,net.clients.size)
        }
    }

    @Test fun cancellingTvNeverRequestsMobile() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val net = Chain {
            if (it == 1) ok(empty) else {
                started.complete(Unit)
                awaitCancellation()
            }
        }
        val task = launch { PilotStreams.resolve(net,id) }
        withTimeout(5000) { started.await() }
        task.cancelAndJoin()
        assertEquals(listOf("VISIONOS","TVHTML5_SIMPLY_EMBEDDED_PLAYER"),net.clients)
    }

    @Test fun guestRequestAndHttpFailure() = runBlocking {
        var count = 0
        val transport = object : NetworkTransport {
            override suspend fun request(url:String,headers:Map<String,String>,body:String?):HttpsReply {
                assertFalse(headers.keys.any { it.lowercase() in listOf("authorization","cookie") })
                if (++count == 1) {
                    assertEquals(PilotStreams.VISITOR,url)
                    return HttpsReply(200,"""{"responseContext":{"visitorData":"test"}}""")
                }
                assertTrue(url.startsWith(PilotStreams.PLAYER))
                assertTrue(body!!.contains(id))
                return HttpsReply(403,"")
            }
        }
        val error = assertFailsWith<StreamUnavailable> { PilotStreams.resolve(transport,id) }
        assertEquals("Player · HTTP 403",error.message)
        assertEquals(2,count)
    }

    @Test fun cancelledVisitorNeverStartsPlayerRequest() = runBlocking {
        val started = CompletableDeferred<Unit>()
        var calls = 0
        val transport = object : NetworkTransport {
            override suspend fun request(url:String,headers:Map<String,String>,body:String?):HttpsReply {
                calls++
                started.complete(Unit)
                awaitCancellation()
            }
        }
        val task = launch { PilotStreams.resolve(transport,id) }
        started.await()
        task.cancelAndJoin()
        assertEquals(1,calls)
    }

    @Test fun publicWatchAndShort() {
        if (System.getenv("LIQUID_SNAKE_LIVE_NET") != "1") return
        val transport = object : NetworkTransport {
            override suspend fun request(url:String,headers:Map<String,String>,body:String?):HttpsReply {
                val conn = URI(url).toURL().openConnection() as HttpURLConnection
                try {
                    conn.instanceFollowRedirects = false
                    conn.connectTimeout = 10000
                    conn.readTimeout = 12000
                    headers.forEach(conn::setRequestProperty)
                    conn.doOutput = true
                    conn.outputStream.use { it.write(body!!.toByteArray()) }
                    val status = conn.responseCode
                    return HttpsReply(status,if (status == 200) conn.inputStream.bufferedReader().use { it.readText() } else "")
                } finally { conn.disconnect() }
            }
        }
        runBlocking {
            for (key in listOf(id,"rOl9QizVkjk")) {
                val source = PilotStreams.resolve(transport,key)
                assertEquals(key,source.contentId)
                val url = assertNotNull(source.manifest)
                val conn = URI(url).toURL().openConnection() as HttpURLConnection
                try {
                    conn.instanceFollowRedirects = false
                    conn.connectTimeout = 10000
                    conn.readTimeout = 12000
                    assertEquals(200,conn.responseCode)
                    val list = conn.inputStream.bufferedReader().use { it.readText() }
                    assertTrue(list.startsWith("#EXTM3U") && list.contains("#EXT-X-STREAM-INF"))
                    println("$key HLS HTTP 200 variants=" + list.lineSequence().count { it.startsWith("#EXT-X-STREAM-INF") } + " fallback=" + source.height + " separate=" + (source.audio != null))
                } finally { conn.disconnect() }
            }
        }
    }
}
