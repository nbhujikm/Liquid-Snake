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
internal open class ProviderFailure(message: String, val homeNudge: Boolean = false) : IllegalStateException(message)
data class PlaylistEntry(val index:Int,val video:String,val title:String,val thumbnail:String,val params:String? = null)
data class PlaylistWindow(val position:PlaylistPosition,val title:String,val entries:List<PlaylistEntry>,val notice:String)

// Only structural reason codes reach diagnostics. Never log endpoint tokens or IDs.
internal class PlaylistFailure(val reason:Int) : ProviderFailure("YouTube не подтвердил позицию в плейлисте")

internal fun JsonObject.playlistPanel():JsonObject? {
    val contents = at("contents")
    val panel = contents.at("twoColumnWatchNextResults","playlist","playlist")
        ?: contents.at("singleColumnWatchNextResults","playlist","playlist")
    return (panel.at("playlistPanelRenderer") ?: panel).obj()
}

internal fun JsonElement.panelVideo():JsonObject? =
    (at("playlistPanelVideoRenderer") ?: at("playlistPanelVideoWrapperRenderer","primaryRenderer",
        "playlistPanelVideoRenderer")).obj()

internal fun playlistWindow(response:JsonObject, listId:String, expected:PlaylistLaunch? = null):PlaylistWindow {
    val panel = response.playlistPanel() ?: throw PlaylistFailure(1)
    val current = response.at("currentVideoEndpoint","watchEndpoint")
    val rows = panel.at("contents").array().mapNotNull { it.panelVideo() }
    if (rows.isEmpty()) throw PlaylistFailure(1)
    if (panel.at("playlistId").string()?.let { it != listId } == true ||
        current.at("playlistId").string()?.let { it != listId } == true) throw PlaylistFailure(2)
    val length = panel.at("totalVideos").string()?.toIntOrNull()?.takeIf { it > 0 }
        ?: throw PlaylistFailure(3)
    fun JsonElement?.index(key:String):Int? {
        val value = at(key) ?: return null
        return value.string()?.toIntOrNull()?.takeIf { it in 0 until length } ?: throw PlaylistFailure(4)
    }
    val local = panel.index("localCurrentIndex")
    val global = panel.index("currentIndex")
    val marked = rows.indices.filter { rows[it].at("selected").string() == "true" }
    if (marked.size > 1 || local != null && marked.isNotEmpty() && local != marked.single())
        throw PlaylistFailure(5)
    val offset = marked.singleOrNull() ?: local ?: rows.indices.singleOrNull {
        global != null && rows[it].at("navigationEndpoint","watchEndpoint").index("index") == global
    } ?: throw PlaylistFailure(5)
    val active = rows.getOrNull(offset) ?: throw PlaylistFailure(5)
    val endpoint = active.at("navigationEndpoint","watchEndpoint")
    val video = active.at("videoId").string()?.takeIf(videoId::matches) ?: throw PlaylistFailure(6)
    val index = global ?: endpoint.index("index") ?: current.index("index")
        ?: offset.takeIf { rows.size == length } ?: throw PlaylistFailure(4)
    if (listOfNotNull(panel.at("playlistId").string(),current.at("playlistId").string(),
            endpoint.at("playlistId").string()).none { it == listId }) throw PlaylistFailure(2)
    if (expected != null && (expected.id != listId || expected.index != index || expected.videoId != video))
        throw PlaylistFailure(6)
    if (current.at("videoId").string()?.let { it != video } == true ||
        current.index("index")?.let { it != index } == true ||
        active.at("selected").string() == "false" ||
        marked.isEmpty() && local == null && current.at("videoId").string() != video)
        throw PlaylistFailure(6)
    val entries = linkedMapOf<Int,PlaylistEntry>()
    for ((slot,row) in rows.withIndex()) {
        val watch = row.at("navigationEndpoint","watchEndpoint")
        val id = row.at("videoId").string()?.takeIf(videoId::matches) ?: continue
        if (watch.at("playlistId").string()?.let { it != listId } == true ||
            watch.at("videoId").string()?.let { it != id } == true) continue
        val at = watch.index("index") ?: when {
            slot == offset -> index
            rows.size == length && offset == index && watch != null -> slot
            else -> continue
        }
        if (slot == offset && at != index || at in entries) throw PlaylistFailure(7)
        val title = row.at("title","simpleText").string()
            ?: row.at("title","runs").array().joinToString("") { it.at("text").string().orEmpty() }
        val image = row.at("thumbnail","thumbnails").array().lastOrNull().at("url").string().orEmpty()
        val params = watch.at("params").string() ?: if (slot == offset)
            current.at("params").string() ?: expected?.params else null
        entries[at] = PlaylistEntry(at,id,title,image,params)
    }
    if (entries[index]?.video != video || endpoint.at("playlistId").string()?.let { it != listId } == true ||
        endpoint.at("videoId").string()?.let { it != video } == true) throw PlaylistFailure(7)
    val notice = panel.at("contents").array().firstNotNullOfOrNull {
        it.at("messageRenderer","subtext","messageSubtextRenderer","text","simpleText").string()
    }.orEmpty()
    return PlaylistWindow(PlaylistPosition(listId,index,length,entries.getValue(index).params),
        panel.at("title").string().orEmpty(),entries.values.sortedBy { it.index }.snapshotList(),notice)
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
            val page = playlistWindow(response,id)
            page.position.item(page.entries.single { it.index == page.position.index }.video)
        }
    }

    suspend fun playlist(item:PlaylistLaunch):PlaylistWindow {
        require(item.id.isNotBlank() && item.index >= 0 && videoId.matches(item.videoId))
        val owner = session()
        val response = upstream(Endpoint.NEXT,buildJsonObject {
            put("videoId",item.videoId)
            put("playlistId",item.id)
            put("index",item.index)
            item.params?.let { put("params",it) }
        },owner)
        return withContext(parsingDispatcher) { playlistWindow(response,item.id,item) }
    }

    suspend fun page(context: RequestContext, cursor: Cursor?, owner: NetworkSession): Page {
        val initial = context.initialToken?.takeIf { context.kind == ContextKind.HOME_TAB }
            ?.let { Cursor(context, it, Endpoint.BROWSE) }
        require(context.kind != ContextKind.LIBRARY)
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
            ContextKind.LIBRARY -> error("Local history has no network endpoint")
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
                ContextKind.LIBRARY -> error("Local history has no network payload")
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
