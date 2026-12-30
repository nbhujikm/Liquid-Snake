package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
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

internal const val YOUTUBE = "https://www.youtube.com"
internal val videoId = Regex("[A-Za-z0-9_-]{11}")
internal class ProviderFailure(message: String, val homeNudge: Boolean = false) : IllegalStateException(message)
data class PlaylistEntry(val index:Int,val video:String,val title:String,val thumbnail:String)
data class PlaylistWindow(val position:PlaylistPosition,val title:String,val entries:List<PlaylistEntry>,val notice:String)

internal fun playlistWindow(response:JsonObject, item:PlaylistLaunch):PlaylistWindow {
    fun invalid():Nothing = throw ProviderFailure("YouTube не подтвердил позицию в плейлисте")
    val list = response.at("contents","twoColumnWatchNextResults","playlist","playlist")
    val index = list.at("currentIndex").string()?.toIntOrNull() ?: invalid()
    val length = list.at("totalVideos").string()?.toIntOrNull() ?: invalid()
    if (list.at("playlistId").string() != item.id || index != item.index || index !in 0 until length) invalid()
    val entries = linkedMapOf<Int,PlaylistEntry>()
    var selected = false
    for (entry in list.at("contents").array()) {
        val row = entry.at("playlistPanelVideoRenderer") ?: continue
        val endpoint = row.at("navigationEndpoint","watchEndpoint")
        val id = row.at("videoId").string()?.takeIf(videoId::matches) ?: continue
        if (endpoint.at("playlistId").string() != item.id || endpoint.at("videoId").string() != id) continue
        val at = endpoint.at("index").string()?.toIntOrNull() ?: continue
        if (at !in 0 until length) continue
        if (at in entries) invalid()
        if (at == index) selected = id == item.videoId && row.at("selected").string() == "true"
        val title = row.at("title","simpleText").string()
            ?: row.at("title","runs").array().joinToString("") { it.at("text").string().orEmpty() }
        val image = row.at("thumbnail","thumbnails").array().lastOrNull().at("url").string().orEmpty()
        entries[at] = PlaylistEntry(at,id,title,image)
    }
    if (!selected) invalid()
    val notice = list.at("contents").array().firstNotNullOfOrNull {
        it.at("messageRenderer","subtext","messageSubtextRenderer","text","simpleText").string()
    }.orEmpty()
    return PlaylistWindow(PlaylistPosition(item.id,index,length),list.at("title").string().orEmpty(),
        entries.values.sortedBy { it.index }.snapshotList(),notice)
}

/** The provider owns URL construction even when a native adapter reads the page. */
internal suspend fun NetworkTransport.watchPage(id: String): HttpsReply {
    require(videoId.matches(id))
    return request("$YOUTUBE/watch?v=$id",mapOf("Accept" to "text/html"))
}

internal val Endpoint.path get() = when (this) {
    Endpoint.SEARCH -> "search"
    Endpoint.BROWSE -> "browse"
    Endpoint.NEXT -> "next"
    Endpoint.RESOLVE -> "navigation/resolve_url"
    Endpoint.REEL_ITEM -> "reel/reel_item_watch"
    Endpoint.REEL_SEQUENCE -> "reel/reel_watch_sequence"
}

/** Provider protocol and client profile stay behind NET's normalized page boundary. */
internal class YouTubeSource(
    private val transport: NetworkTransport,
    private val parsingDispatcher: CoroutineDispatcher,
    private val session: () -> NetworkSession,
) {
    private class Client(
        val key: String, val version: String, val visitor: String?, val context: JsonObject,
        val created: TimeSource.Monotonic.ValueTimeMark,
    )

    private var client: Client? = null
    fun reset() { client = null }

    suspend fun playlistStart(id:String):PlaylistLaunch {
        val response = upstream(Endpoint.NEXT,buildJsonObject { put("playlistId",id) },session())
        return withContext(parsingDispatcher) {
            val list = response.at("contents","twoColumnWatchNextResults","playlist","playlist")
            val video = list.at("contents").array().mapNotNull { it.at("playlistPanelVideoRenderer") }
                .singleOrNull { it.at("selected").string() == "true" }?.at("videoId").string()
                ?: throw ProviderFailure("Нет доступных видео в плейлисте")
            val index = list.at("currentIndex").string()?.toIntOrNull()
                ?: throw ProviderFailure("YouTube не подтвердил позицию в плейлисте")
            val item = PlaylistLaunch(id,video,index)
            playlistWindow(response,item)
            item
        }
    }

    suspend fun playlist(item:PlaylistLaunch):PlaylistWindow {
        require(item.id.isNotBlank() && item.index >= 0 && videoId.matches(item.videoId))
        val owner = session()
        val response = upstream(Endpoint.NEXT,buildJsonObject {
            put("videoId",item.videoId)
            put("playlistId",item.id)
            put("index",item.index)
        },owner)
        return withContext(parsingDispatcher) { playlistWindow(response,item) }
    }

    suspend fun page(context: RequestContext, cursor: Cursor?, owner: NetworkSession): Page {
        val initial = context.initialToken?.takeIf { context.kind == ContextKind.HOME_TAB }
            ?.let { Cursor(context, it, Endpoint.BROWSE) }
        val (endpoint, request) = plan(context, cursor ?: initial)
        val response = upstream(endpoint, request, owner)
        if (endpoint != Endpoint.RESOLVE) {
            return withContext(parsingDispatcher) { normalize(response, context, endpoint, cursor != null || initial != null) }
        }
        val reel = response["endpoint"].at("reelWatchEndpoint").obj()
            ?: throw ProviderFailure("YouTube не предоставил вход в Shorts")
        return if (context.kind == ContextKind.SHORTS) {
            val item = upstream(Endpoint.REEL_ITEM, reel, owner)
            withContext(parsingDispatcher) { shortSeed(item, context) }
        } else {
            val params = reel["sequenceParams"].string()
                ?: throw ProviderFailure("YouTube не предоставил последовательность Shorts")
            val sequence = upstream(Endpoint.REEL_SEQUENCE, buildJsonObject { put("sequenceParams", params) }, owner)
            withContext(parsingDispatcher) { normalize(sequence, context, Endpoint.REEL_SEQUENCE, false) }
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

    suspend fun notifications(owner:NetworkSession):List<PersonalNotice> {
        val response = upstream("notification/get_notification_menu",buildJsonObject {
            put("notificationsMenuRequestType","NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX")
        },owner)
        return withContext(parsingDispatcher) { personalNotices(response) }
    }

    private suspend fun upstream(endpoint: Endpoint, body: JsonObject, owner: NetworkSession) =
        upstream(endpoint.path,body,owner)

    private suspend fun upstream(path: String, body: JsonObject, owner: NetworkSession): JsonObject {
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
        val response = transport.request("$YOUTUBE/youtubei/v1/$path?key=${config.key}", headers, payload)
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
        val supplied = objectField(html, "INNERTUBE_CONTEXT")
        val profile = supplied?.get("client") as? JsonObject
        // Bind the header and JSON to the same fresh identity from this cookie-bound bootstrap.
        val visitor = listOf((profile?.get("visitorData") as? JsonPrimitive)?.takeIf { it.isString }?.content, field("VISITOR_DATA"))
            .filterNotNull().firstOrNull { it.length in 1..4096 && it.all { ch -> ch in '!'..'~' } }
        val context = if (supplied != null && profile != null && visitor != null)
            JsonObject(supplied + ("client" to JsonObject(profile + ("visitorData" to JsonPrimitive(visitor)))))
        else supplied ?: buildJsonObject {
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
        if (owner != session()) throw CancellationException("Network session changed")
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
