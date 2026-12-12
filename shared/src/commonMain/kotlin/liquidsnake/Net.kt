package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.time.TimeSource

enum class ContextKind {
    HOME, HOME_TAB, SUBSCRIPTIONS, SHORTS, CHANNEL, CHANNEL_TAB, WATCH, COMMENTS, SEARCH, SHORT_LIBRARY,
}
enum class ContentKind { VIDEO, SHORT, PLAYLIST, POST, COMMENT, CHANNEL }

data class Occurrence(
    val params: String? = null,
    val playerParams: String? = null,
    val sequenceParams: String? = null,
    val playlistId: String? = null,
    val index: Int? = null,
)

data class RequestContext(
    val kind: ContextKind,
    val query: String? = null,
    val contentId: String? = null,
    val channelId: String? = null,
    val section: String? = null,
    val params: String? = null,
    val initialToken: String? = null,
    val endpoint: Endpoint? = null,
    val occurrence: Occurrence? = null,
)

enum class Endpoint(val path: String) {
    SEARCH("search"), BROWSE("browse"), NEXT("next"), RESOLVE("navigation/resolve_url"),
    REEL_ITEM("reel/reel_item_watch"), REEL_SEQUENCE("reel/reel_watch_sequence");
}

data class Cursor(val context: RequestContext, val value: String, val endpoint: Endpoint)
data class PlaylistLaunch(val id: String, val videoId: String, val index: Int) {
    fun watchItem() = ContentRow(videoId, ContentKind.VIDEO, occurrence = Occurrence(playlistId = id, index = index))
}
data class ContentRow(
    val id: String,
    val kind: ContentKind,
    val title: String = "",
    val channelId: String? = null,
    val channelName: String = "",
    val thumbnail: String? = null,
    val channelAvatar: String? = null,
    val occurrence: Occurrence? = null,
    val playlist: PlaylistLaunch? = null,
    val text: String = "",
    val author: String = "",
    val published: String = "",
    val countText: String = "",
    val images: List<String> = emptyList(),
)

data class Section(val id: String, val label: String, val request: RequestContext, val shorts: Boolean = false)
data class Channel(val id: String, val name: String, val avatar: String?, val description: String?)
data class Comments(val request: RequestContext, val count: Int?)
data class PlaybackLinks(val next: ContentRow?, val previous: ContentRow?, val delaySeconds: Int?)
data class Page(
    val rows: List<ContentRow>,
    val continuation: Cursor? = null,
    val sections: List<Section> = emptyList(),
    val defaultSection: String? = null,
    val channel: Channel? = null,
    val current: ContentRow? = null,
    val playback: PlaybackLinks? = null,
    val comments: Comments? = null,
    val count: Int? = null,
)

data class NetworkSession(val id: Long, val authenticated: Boolean = false)
data class HttpsReply(val status: Int, val body: String)
interface NetworkTransport {
    suspend fun request(url: String, headers: Map<String, String>, body: String? = null): HttpsReply
    fun release() {}
}

internal const val YOUTUBE = "https://www.youtube.com"
internal val videoId = Regex("[A-Za-z0-9_-]{11}")
internal class ProviderFailure(message: String) : IllegalStateException(message)

class Net(
    private val scope: CoroutineScope,
    private val transport: NetworkTransport,
    private val parsingDispatcher: CoroutineDispatcher = Dispatchers.Default,
) : Block {
    private class Client(
        val key: String, val version: String, val visitor: String?, val context: JsonObject,
        val created: TimeSource.Monotonic.ValueTimeMark,
    )

    var session = NetworkSession(1)
        private set
    private var client: Client? = null
    private val operations = mutableSetOf<Deferred<Page>>()

    fun resetSession(): NetworkSession {
        session = NetworkSession(session.id + 1)
        client = null
        operations.forEach { it.cancel() }
        operations.clear()
        return session
    }

    override suspend fun dispose() {
        val pending = operations.toList()
        resetSession()
        pending.forEach { it.join() }
        transport.release()
    }

    suspend fun query(query: String): Page = fetch(RequestContext(ContextKind.SEARCH, query = query))
    suspend fun collection(context: RequestContext, cursor: Cursor? = null): Page = fetch(context, cursor)

    private suspend fun fetch(context: RequestContext, cursor: Cursor? = null): Page {
        val operationSession = session
        val job = scope.async {
            val (endpoint, request) = plan(context, cursor)
            val response = upstream(endpoint, request, operationSession)
            if (endpoint != Endpoint.RESOLVE) {
                return@async withContext(parsingDispatcher) { normalize(response, context, endpoint, cursor != null) }
            }
            val reel = response["endpoint"].at("reelWatchEndpoint").obj()
                ?: throw ProviderFailure("YouTube не предоставил вход в Shorts")
            if (context.kind == ContextKind.SHORTS) {
                val item = upstream(Endpoint.REEL_ITEM, reel, operationSession)
                withContext(parsingDispatcher) { shortSeed(item, context) }
            } else {
                val params = reel["sequenceParams"].string()
                    ?: throw ProviderFailure("YouTube не предоставил последовательность Shorts")
                val sequence = upstream(Endpoint.REEL_SEQUENCE, buildJsonObject { put("sequenceParams", params) }, operationSession)
                withContext(parsingDispatcher) { normalize(sequence, context, Endpoint.REEL_SEQUENCE, false) }
            }
        }
        operations += job
        try {
            val result = job.await()
            if (operationSession != session) throw CancellationException("Network session changed")
            return result
        } finally {
            job.cancel()
            operations.remove(job)
        }
    }

    private fun plan(context: RequestContext, cursor: Cursor?): Pair<Endpoint, JsonObject> {
        if (cursor != null) {
            require(cursor.context == context && cursor.value.isNotBlank() && cursor.endpoint in cursorEndpoints)
            return cursor.endpoint to buildJsonObject { put("continuation", cursor.value) }
        }
        val endpoint = when (context.kind) {
            ContextKind.SEARCH -> Endpoint.SEARCH
            ContextKind.HOME, ContextKind.HOME_TAB, ContextKind.SUBSCRIPTIONS,
            ContextKind.CHANNEL, ContextKind.CHANNEL_TAB -> Endpoint.BROWSE
            ContextKind.SHORTS -> Endpoint.RESOLVE
            ContextKind.WATCH -> Endpoint.NEXT
            ContextKind.COMMENTS -> (context.endpoint ?: Endpoint.NEXT).also { require(it == Endpoint.NEXT) }
            ContextKind.SHORT_LIBRARY ->
                if (context.occurrence?.sequenceParams != null) Endpoint.REEL_SEQUENCE else Endpoint.RESOLVE
        }
        return endpoint to buildJsonObject {
            when (context.kind) {
                ContextKind.SEARCH -> {
                    put("query", requireNotNull(context.query))
                    put("params", "EgA%3D")
                }
                ContextKind.HOME, ContextKind.HOME_TAB -> {
                    put("browseId", "FEwhat_to_watch")
                    context.params?.let { put("params", it) }
                }
                ContextKind.SUBSCRIPTIONS -> put("browseId", "FEsubscriptions")
                ContextKind.CHANNEL, ContextKind.CHANNEL_TAB -> {
                    put("browseId", requireNotNull(context.channelId))
                    context.params?.let { put("params", it) }
                }
                ContextKind.WATCH -> {
                    put("videoId", requireNotNull(context.contentId))
                    put("racyCheckOk", true)
                    put("contentCheckOk", true)
                    context.occurrence?.let {
                        it.params?.let { put("params", it) }
                        it.playerParams?.let { put("playerParams", it) }
                        it.playlistId?.let { put("playlistId", it) }
                        it.index?.let { put("index", it) }
                    }
                }
                ContextKind.COMMENTS -> put("continuation", requireNotNull(context.initialToken))
                ContextKind.SHORTS -> put("url", "$YOUTUBE/shorts")
                ContextKind.SHORT_LIBRARY -> {
                    val id = requireNotNull(context.contentId)
                    require(videoId.matches(id))
                    val sequence = context.occurrence?.sequenceParams
                    if (sequence == null) put("url", "$YOUTUBE/shorts/$id") else put("sequenceParams", sequence)
                }
            }
        }
    }

    private suspend fun upstream(endpoint: Endpoint, body: JsonObject, owner: NetworkSession): JsonObject {
        val config = client?.takeIf { it.created.elapsedNow().inWholeMinutes < 30 } ?: bootstrap(owner)
        check(config.key.all { it.isLetterOrDigit() || it == '-' || it == '_' })
        val headers = mapOf(
            "Content-Type" to "application/json",
            "X-Youtube-Client-Name" to "1",
            "X-Youtube-Client-Version" to config.version,
            "Origin" to YOUTUBE,
            "User-Agent" to userAgent,
        ) + (config.visitor?.let { mapOf("X-Goog-Visitor-Id" to it) } ?: emptyMap())
        val payload = JsonObject(body + ("context" to config.context)).toString()
        val response = transport.request("$YOUTUBE/youtubei/v1/${endpoint.path}?key=${config.key}", headers, payload)
        validateSession(owner)
        if (response.status !in 200..299) throw ProviderFailure("YouTube: HTTP ${response.status}")
        return withContext(parsingDispatcher) {
            try {
                Json.parseToJsonElement(response.body).obj()
            } catch (_: IllegalArgumentException) {
                null
            } ?: throw ProviderFailure("YouTube вернул неизвестный формат")
        }
    }

    private suspend fun bootstrap(owner: NetworkSession): Client {
        val response = transport.request("$YOUTUBE/", mapOf("User-Agent" to userAgent, "Accept-Language" to "en-US,en;q=0.9"))
        validateSession(owner)
        if (response.status !in 200..299) throw ProviderFailure("Сессия YouTube: HTTP ${response.status}")
        val parsed = withContext(parsingDispatcher) { parseClient(response.body) }
        validateSession(owner)
        client = parsed
        return parsed
    }

    private fun parseClient(html: String): Client {
        fun field(key: String) = Regex(""""$key"\s*:\s*"([^"]+)"""").find(html)?.groupValues?.get(1)
        val key = field("INNERTUBE_API_KEY") ?: throw ProviderFailure("Недоступна конфигурация YouTube")
        val version = field("INNERTUBE_CLIENT_VERSION") ?: throw ProviderFailure("Недоступна версия клиента YouTube")
        val visitor = field("VISITOR_DATA")
        val context = objectField(html, "INNERTUBE_CONTEXT") ?: buildJsonObject {
            put("client", buildJsonObject {
                put("hl", "en")
                put("gl", "RU")
                put("clientName", "WEB")
                put("clientVersion", version)
                put("platform", "DESKTOP")
                visitor?.let { put("visitorData", it) }
            })
        }
        return Client(key, version, visitor, context, TimeSource.Monotonic.markNow())
    }

    private suspend fun validateSession(owner: NetworkSession) {
        currentCoroutineContext().ensureActive()
        if (owner != session) throw CancellationException("Network session changed")
    }

    private fun objectField(html: String, name: String): JsonObject? {
        val match = Regex(""""$name"\s*:\s*\{""").find(html) ?: return null
        val start = match.range.last
        var depth = 0
        var quoted = false
        var escaped = false
        for (i in start until html.length) {
            val ch = html[i]
            if (quoted) {
                if (escaped) escaped = false
                else if (ch == '\\') escaped = true
                else if (ch == '"') quoted = false
            } else when (ch) {
                '"' -> quoted = true
                '{' -> depth++
                '}' -> if (--depth == 0) return Json.parseToJsonElement(html.substring(start, i + 1)).obj()
            }
        }
        return null
    }

    private companion object {
        val cursorEndpoints = setOf(Endpoint.BROWSE, Endpoint.NEXT, Endpoint.SEARCH, Endpoint.REEL_SEQUENCE)
        const val userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
    }
}

internal fun JsonElement?.obj(): JsonObject? = this as? JsonObject
internal fun JsonElement?.at(vararg keys: String): JsonElement? = keys.fold(this) { node, key -> node.obj()?.get(key) }
internal fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeUnless { it.toString() == "null" }?.content
