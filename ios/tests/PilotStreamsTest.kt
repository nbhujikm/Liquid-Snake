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
        put("mimeType",(if (codecs.startsWith("avc1")) "video" else "audio") + "/mp4; codecs=\"" + codecs + "\"")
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
