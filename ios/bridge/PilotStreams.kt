package liquidsnake.ios

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import liquidsnake.*

// Only a provider adapter can supply delivery headers and an explicit CDN host.
// They are never copied from the metadata request or the account cookie store.
class AppleMediaFile internal constructor(
    val url: String, headers: Map<String,String> = emptyMap(), val cdnHost: String? = null
) {
    val headers = headers.toMap()
}

class AppleMP4 internal constructor(val video: AppleMediaFile, val audio: AppleMediaFile?, val quality: Int)

class AppleAdaptiveTrack internal constructor(
    val url: String, val startOfInit: Long, val endOfInit: Long, val indexStart: Long, val indexEnd: Long,
    val codec: String, val duration: Double, val cdnHost: String? = null
)

class AppleSplitAdaptive internal constructor(
    val video: AppleAdaptiveTrack, val audio: AppleAdaptiveTrack, headers: Map<String,String> = emptyMap(),
    val videos: Map<String,AppleAdaptiveTrack> = emptyMap(),
    val audios: Map<String,AppleAdaptiveTrack> = emptyMap()
) {
    val headers = headers.toMap()
}

class AppleStreams internal constructor(
    val contentId: String, val hlsSource: AppleMediaFile?, val regular: AppleMP4?,
    val duration: Double, val originalLanguage: String = "", val original: AppleMP4? = null,
    val live: Boolean = false, val fps: Int = 0, val splitAdaptive: AppleSplitAdaptive? = null,
    internal val accountEpoch: Long? = null
) {
    val reusableAsGuest get() = accountEpoch == null
    val manifest get() = hlsSource?.url
    val video get() = regular?.video?.url
    val audio get() = regular?.audio?.url
    val height get() = regular?.quality ?: 0
    val originalVideo get() = original?.video?.url
    val originalAudio get() = original?.audio?.url
    val originalHeight get() = original?.quality ?: 0
}

internal class StreamUnavailable(message:String,val domain:FailureDomain = FailureDomain.OTHER,
                                val signInRequired:Boolean = false) : Exception(message)

// An optional transport capability. Only the Swift account adapter can attach credentials.
internal class AccountPlayerReply(val reply: HttpsReply, val epoch: Long)
internal interface PlayerAuthorization {
    suspend fun requestPlayer(url:String, headers:Map<String,String>, body:String): AccountPlayerReply?
}

internal object PilotStreams {
    const val VISITOR = "$YOUTUBE/youtubei/v1/visitor_id?prettyPrint=false"
    const val PLAYER = "https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false"
    private val headers = mapOf("Content-Type" to "application/json",
        "User-Agent" to "LiquidSnake/1.1", "X-Goog-Api-Format-Version" to "2")
    private const val safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) " +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
    private class Profile(val client: FormatClient, val version: String, number: String? = null) {
        val mediaHeaders = if (client == FormatClient.MWEB)
            mapOf("User-Agent" to safari, "Referer" to "https://m.youtube.com/") else emptyMap()
        val requestHeaders = headers + buildMap {
            if (number != null) {
                put("X-YouTube-Client-Name",number)
                put("X-YouTube-Client-Version",version)
            }
            if (client == FormatClient.MWEB) put("User-Agent",safari)
        }
    }
    private val profiles = listOf(
        Profile(FormatClient.VISIONOS,"1.04"),
        Profile(FormatClient.TVHTML5_SIMPLY_EMBEDDED_PLAYER,"2.0","85"),
        Profile(FormatClient.MWEB,"2.20261222.00.00","2")
    )
    private val cdn = Regex("""https://[a-zA-Z0-9.-]+\.googlevideo\.com/videoplayback\?[^#\s\\]+""")
    private val hls = Regex("""https://manifest\.googlevideo\.com/api/manifest/hls[^#\s\\]+""")
    private fun nonce(n: Int) = buildString {
        repeat(n) { append("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_".random()) }
    }

    private fun Profile.payload(id: String? = null, visitor: String? = null) = buildJsonObject {
        putJsonObject("context") {
            putJsonObject("client") {
                put("clientName",client.name)
                put("clientVersion",version)
                when (client) {
                    FormatClient.VISIONOS -> {
                        put("clientScreen","WATCH")
                        put("platform","MOBILE")
                        put("deviceMake","Apple")
                        put("deviceModel","RealityDevice17,1")
                        put("osName","visionOS")
                        put("osVersion","26.6.0.23O770")
                    }
                    FormatClient.TVHTML5_SIMPLY_EMBEDDED_PLAYER -> put("clientScreen","EMBED")
                    FormatClient.MWEB -> {
                        put("clientScreen","WATCH")
                        put("platform","MOBILE")
                        put("userAgent",safari)
                    }
                }
                put("hl","en-GB")
                put("gl","GB")
                put("utcOffsetMinutes",0)
                if (visitor != null) put("visitorData",visitor)
            }
            if (client == FormatClient.TVHTML5_SIMPLY_EMBEDDED_PLAYER)
                putJsonObject("thirdParty") { put("embedUrl","https://youtube.com") }
            putJsonObject("request") {
                put("useSsl",true)
                putJsonArray("internalExperimentFlags") {}
            }
        }
        if (id != null) { put("videoId",id); put("cpn",nonce(16)) }
    }.toString()

    private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
    private fun JsonObject.obj(key: String) = get(key) as? JsonObject
    private val aac = setOf("mp4a.40.2","mp4a.40.5","mp4a.40.29")
    private val videoCodecs = setOf("avc1","hvc1")
    private fun JsonObject.codecs(type:String):List<String> {
        val fields = text("mimeType")?.split(';') ?: return emptyList()
        if (!fields.first().trim().equals(type,ignoreCase=true)) return emptyList()
        val parameter = fields.drop(1).singleOrNull { it.substringBefore('=').trim().equals("codecs",ignoreCase=true) }
            ?: return emptyList()
        return parameter.substringAfter('=').trim().removeSurrounding("\"").split(',').map { it.trim().lowercase() }
    }
    private fun JsonObject.rows(key: String) = (get(key) as? JsonArray).orEmpty()
        .filterIsInstance<JsonObject>().filter {
            it.text("url")?.matches(cdn) == true && !it.protected() &&
                it.text("isDrc") != "true" && it.text("isVb") != "true"
        }
    private fun JsonObject.protected() = listOf("signatureCipher","cipher","drmFamilies",
        "licenseInfos","drmTrackType").any { containsKey(it) }
    private fun parse(reply: HttpsReply, step: String): JsonObject {
        if (reply.status != 200) throw StreamUnavailable("$step · HTTP " + reply.status,FailureDomain.PLAYER_HTTP)
        return try { Json.parseToJsonElement(reply.body).jsonObject }
        catch (_: IllegalArgumentException) { throw StreamUnavailable("$step · повреждённый JSON",FailureDomain.PLAYER_JSON) }
    }

    suspend fun resolve(net: NetworkTransport, id: String, allowAccount: Boolean = true): AppleStreams {
        require(videoId.matches(id))
        val context = currentCoroutineContext()
        val trace = context[TraceLink]
        val session = withContext(Dispatchers.Default) {
            parse(net.request(VISITOR,headers,profiles.first().payload()),"Visitor")
        }
        val visitor = session.obj("responseContext")?.text("visitorData")?.takeIf { it.isNotBlank() }
            ?: throw StreamUnavailable("Visitor · нет идентификатора сеанса",FailureDomain.VISITOR_MISSING)
        for (profile in profiles) {
            context.ensureActive()
            var http: Int? = null
            var status: Playability? = null
            var accountEpoch: Long? = null
            // Journal publication stays on the caller's serial dispatcher.
            fun record(result: ResultKind, domain: FailureDomain? = null) {
                trace?.emit(Address.NET,Stage.FORMAT_SELECTION,result,
                    Measurement(status=http,domain=domain,client=profile.client,playability=status))
            }
            suspend fun decode(reply: HttpsReply): AppleStreams {
                http = reply.status
                status = null
                context.ensureActive()
                return withContext(Dispatchers.Default) {
                    val response = parse(reply,"Player")
                    val raw = response.obj("playabilityStatus")?.text("status")
                    status = Playability.entries.firstOrNull { it.name == raw } ?: Playability.UNKNOWN
                    select(id,response,profile.mediaHeaders,accountEpoch)
                }
            }
            try {
                val url = "$PLAYER&t=" + nonce(12) + "&id=$id"
                val body = profile.payload(id,visitor)
                val guest = net.request(url,profile.requestHeaders,body)
                val streams = try {
                    decode(guest)
                } catch (denied:StreamUnavailable) {
                    if (!denied.signInRequired || !allowAccount || net !is PlayerAuthorization) throw denied
                    context.ensureActive()
                    val signed = net.requestPlayer(url,profile.requestHeaders,body) ?: throw denied
                    record(ResultKind.SKIPPED,denied.domain)
                    accountEpoch = signed.epoch
                    decode(signed.reply)
                }
                record(ResultKind.OK)
                return streams
            } catch (e: CancellationException) {
                record(ResultKind.CANCELLED)
                throw e
            } catch (e: StreamUnavailable) {
                val retry = accountEpoch == null && profile != profiles.last() && (e.domain == FailureDomain.STREAMS_MISSING ||
                    e.domain == FailureDomain.NO_COMPATIBLE_FORMAT)
                record(if (retry) ResultKind.SKIPPED else ResultKind.FAILED,e.domain)
                if (!retry) throw e
            } catch (e: AppleTransportFailure) {
                http = e.details.status
                record(ResultKind.FAILED,e.details.domain)
                throw e
            } catch (e: Exception) {
                record(ResultKind.FAILED,FailureDomain.KOTLIN)
                throw e
            }
        }
        error("Empty format client chain")
    }

    private fun JsonObject.original(): Boolean {
        val type = text("url")?.substringAfter('?')?.split('&')?.firstOrNull { it.startsWith("atype=") }
        if (type != null) return type == "atype=original"
        val label = obj("audioTrack")?.text("displayName")?.lowercase().orEmpty()
        return "original" in label || "оригинал" in label
    }

    private fun JsonObject.adaptiveTrack(mime: String): AppleAdaptiveTrack? {
        fun range(key: String): LongRange? {
            val row = obj(key) ?: return null
            val start = row.text("start")?.toLongOrNull() ?: return null
            val end = row.text("end")?.toLongOrNull() ?: return null
            return if (start >= 0 && end >= start) start..end else null
        }
        val init = range("initRange") ?: return null
        val index = range("indexRange") ?: return null
        if (init.last >= index.first) return null
        val ms = text("approxDurationMs")?.toLongOrNull()?.takeIf { it in 1L..604800000L } ?: return null
        return AppleAdaptiveTrack(text("url") ?: return null,init.first,init.last,index.first,index.last,
            codecs(mime).singleOrNull() ?: return null,ms / 1000.0)
    }

    internal fun select(id: String, response: JsonObject): AppleStreams = select(id,response,emptyMap())

    private fun select(id: String, response: JsonObject, mediaHeaders: Map<String,String>,
                       accountEpoch: Long? = null): AppleStreams {
        val status = response.obj("playabilityStatus")?.text("status")
        if (status != "OK") {
            val safe = status?.takeIf { it.matches(Regex("[A-Z_]{1,50}")) } ?: "UNKNOWN"
            val signIn = (safe == "LOGIN_REQUIRED" || safe == "AGE_VERIFICATION_REQUIRED") &&
                response.obj("videoDetails")?.text("videoId")?.let { it == id } != false &&
                response.obj("streamingData")?.protected() != true
            throw StreamUnavailable("YouTube · $safe",when (safe) {
                "LOGIN_REQUIRED" -> FailureDomain.LOGIN_REQUIRED
                "UNPLAYABLE" -> FailureDomain.UNPLAYABLE
                else -> FailureDomain.PLAYABILITY
            },signIn)
        }
        val details = response.obj("videoDetails")
        if (details == null || details.text("videoId") != id) throw StreamUnavailable("Player · другой ролик",FailureDomain.VIDEO_MISMATCH)
        val data = response.obj("streamingData") ?: throw StreamUnavailable("Player · нет потоков",FailureDomain.STREAMS_MISSING)
        if (data.protected()) throw StreamUnavailable("Player · защищённый поток",FailureDomain.STREAMS_PROTECTED)
        val manifest = data.text("hlsManifestUrl")?.takeIf { it.matches(hls) }
        val duration = details.text("lengthSeconds")?.toDoubleOrNull()?.takeIf { it in 0.0..604800.0 } ?: 0.0
        val options = mutableMapOf<Int,AppleMP4>()
        val rates = mutableMapOf<Int,Int>()
        val adaptive = data.rows("adaptiveFormats")
        val originalLanguage = adaptive.firstNotNullOfOrNull {
            if (it.original()) it.obj("audioTrack")?.text("id")?.substringBefore('.') else null
        }?.takeIf { it.matches(Regex("[a-zA-Z]{2,3}(-[a-zA-Z0-9]+)*")) }.orEmpty()
        val originals = mutableMapOf<Int,AppleMP4>()
        val indexed = mutableMapOf<Int,AppleAdaptiveTrack>()
        if (details.text("isLive") != "true") {
            val audio = adaptive.filter { it.codecs("audio/mp4").singleOrNull() in aac }
                .maxByOrNull {
                    val track = it.obj("audioTrack")
                    val original = it.original()
                    val preferred = if (track?.text("audioIsDefault") == "true") 1000 else 0
                    (if (original) 10000 else preferred) + ((it.text("averageBitrate")?.toIntOrNull() ?: 0) / 1000).coerceIn(0,500)
                }?.text("url")
            fun add(row: JsonObject, sound: String?) {
                val codecs = row.codecs("video/mp4")
                if (codecs.none { it.substringBefore('.') in videoCodecs && it.substringAfter('.',"").isNotEmpty() }) return
                if (sound == null && (codecs.size != 2 || codecs.none { it in aac })) return
                if (sound != null && codecs.size != 1) return
                val height = row.text("height")?.toIntOrNull() ?: return
                val width = row.text("width")?.toIntOrNull() ?: height
                val quality = minOf(width,height)
                if (quality !in 1..1080 || maxOf(width,height) > 1920) return
                if (sound != null) row.adaptiveTrack("video/mp4")?.let { indexed[quality] = it }
                options[quality] = AppleMP4(AppleMediaFile(row.getValue("url").jsonPrimitive.content,mediaHeaders),
                    sound?.let { AppleMediaFile(it,mediaHeaders) },quality)
                rates[quality] = row.text("fps")?.toIntOrNull()?.takeIf { it > 0 } ?: 0
            }
            if (audio != null) adaptive.forEach { add(it,audio) }
            if (audio != null && adaptive.any { it.text("url") == audio && it.original() }) originals.putAll(options)
            data.rows("formats").forEach { add(it,null) }
        }
        val best = if (720 in options) 720 else options.keys.maxOrNull() ?: 0
        val selected = options[best]
        if (manifest == null && selected == null) throw StreamUnavailable("Player · нет совместимых HLS или MP4",FailureDomain.NO_COMPATIBLE_FORMAT)
        val chosen = if (720 in originals) 720 else originals.keys.maxOrNull() ?: 0
        // Range metadata is optional. Keep the working direct MP4 pair for AVMutableComposition.
        val split = selected?.audio?.let { sound ->
            val video = adaptive.firstOrNull { it.text("url") == selected.video.url }
                ?.adaptiveTrack("video/mp4") ?: return@let null
            val audio = adaptive.firstOrNull { it.text("url") == sound.url }
                ?.adaptiveTrack("audio/mp4") ?: return@let null
            // Keep the selected pair first. Only expose alternatives with their own valid ranges.
            val audios = linkedMapOf<String,AppleAdaptiveTrack>()
            for (row in adaptive.sortedByDescending { it.text("url") == sound.url }) {
                if (row.codecs("audio/mp4").singleOrNull() !in aac) continue
                val track = row.adaptiveTrack("audio/mp4") ?: continue
                val info = row.obj("audioTrack")
                val label = info?.text("displayName")?.trim()?.takeIf { it.isNotBlank() }
                    ?: info?.text("id")?.substringBefore('.')?.takeIf { it.isNotBlank() }
                    ?: if (track.url == sound.url) "Audio" else continue
                if (label !in audios) audios[label] = if (track.url == sound.url) audio else track
            }
            AppleSplitAdaptive(video,audio,mediaHeaders,
                indexed.mapKeys { "${it.key}p" },audios.toMap())
        }
        return AppleStreams(id,manifest?.let { AppleMediaFile(it,mediaHeaders) },selected,duration,originalLanguage,
            originals[chosen],details.text("isLive") == "true",
            rates[best] ?: 0,split,accountEpoch)
    }
}
