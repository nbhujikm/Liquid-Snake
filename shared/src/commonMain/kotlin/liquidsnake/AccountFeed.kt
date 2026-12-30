package liquidsnake

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

/** Only the platform account adapter can attach a credential. No URL is passed by callers. */
internal interface AccountReader {
    suspend fun library(operation: String, ids: String, token: String): HttpsReply
}

/** One connected account. Both views reuse the same bounded batches and provider cursors. */
internal class AccountFeed(private val reader: AccountReader, private val parsing: CoroutineDispatcher) {
    private data class Part(val items: List<JsonElement>, val next: String?)
    private data class Uploads(val list: String, val token: String)
    private data class Batch(val videos: List<ContentRow>, val next: String?, val follows: Set<String>,
                             val ratings: Map<String, String>)
    private val lock = Mutex()
    private val batches = mutableMapOf<String?, Batch>()
    private val pending = mutableListOf<Uploads>()
    private val seen = mutableSetOf<Uploads>()
    private val avatars = mutableMapOf<String,String>()
    private var subscriptions: String? = null
    val hasMoreCreators get() = subscriptions != null || pending.any { it.token.isEmpty() }
    private val channelsSeen = mutableSetOf<String>()
    var completeFollows: Set<String>? = null
        private set

    private suspend fun read(operation: String, ids: String = "", token: String = ""): Part {
        val reply = reader.library(operation, ids, token)
        return withContext(parsing) {
            val json = runCatching { Json.parseToJsonElement(reply.body) }.getOrNull()
            val reason = (json.at("error","errors") as? JsonArray)?.firstOrNull().at("reason").string()
            if (operation == "uploads" && reply.status == 404 && reason == "playlistNotFound")
                return@withContext Part(emptyList(),null)
            if (reply.status != 200) throw ProviderFailure(when {
                reply.status == 401 -> "Доступ Google истёк или отозван. Войдите снова в настройках."
                reply.status == 429 || reason in setOf("quotaExceeded","dailyLimitExceeded","rateLimitExceeded") ->
                    "Исчерпана квота YouTube. Повторите позже."
                reply.status == 403 -> "YouTube запретил чтение. Проверьте разрешения аккаунта."
                reply.status == 0 -> "Нет соединения с YouTube. Повторите загрузку."
                else -> "Ошибка чтения YouTube (HTTP " + reply.status + ")"
            })
            Part(json.at("items") as? JsonArray ?: throw ProviderFailure("Неполный ответ YouTube"),
                 json.at("nextPageToken").string()?.takeIf { it.isNotBlank() })
        }
    }

    private fun durationSeconds(text: String?): Long {
        val match = text?.let { Regex("PT(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+)S)?").matchEntire(it) } ?: return 0
        val (hours,minutes,seconds) = match.destructured
        val h = hours.toIntOrNull() ?: 0
        val m = minutes.toIntOrNull() ?: 0
        val s = seconds.toIntOrNull() ?: 0
        return 3600L*h + 60L*m + s
    }

    private fun duration(text:String?):String {
        val seconds = durationSeconds(text)
        if (seconds == 0L) return ""
        val h = seconds / 3600
        val m = seconds / 60 % 60
        val s = seconds % 60
        val prefix = if (h == 0L) m.toString() else "$h:" + m.toString().padStart(2,'0')
        return prefix + ":" + s.toString().padStart(2,'0')
    }

    private fun video(item: JsonElement): ContentRow? {
        val id = item.at("id").string()?.takeIf(videoId::matches) ?: return null
        val info = item.at("snippet")
        val title = info.at("title").string()?.takeIf { it.isNotBlank() } ?: return null
        val author = info.at("channelId").string() ?: return null
        val thumb = listOf("maxres","standard","high","medium","default").firstNotNullOfOrNull {
            info.at("thumbnails",it,"url").string()?.takeIf { url -> url.startsWith("https://") }
        }
        return ContentRow(id,ContentKind.VIDEO,title,author,info.at("channelTitle").string().orEmpty(),thumb,
            originalTitle=title,live=info.at("liveBroadcastContent").string()=="live",
            channelAvatar=avatars[author],published=info.at("publishedAt").string().orEmpty(),
            countText=item.at("statistics","viewCount").string().orEmpty(),
            durationText=duration(item.at("contentDetails","duration").string()),
            likes=item.at("statistics","likeCount").string()?.toLongOrNull())
    }

    private suspend fun optional(operation: String, ids: String = ""): List<JsonElement> =
        try { read(operation, ids).items } catch (_: ProviderFailure) { emptyList() }

    private suspend fun next(key: String?, limit:Int): Batch {
        if (key != null && batches.values.lastOrNull()?.next != key)
            throw ProviderFailure("Подборка обновилась. Обновите страницу.")
        val follows = mutableSetOf<String>()
        val queue = pending.toMutableList()
        var nextSubscription = subscriptions
        if (key == null || nextSubscription != null) {
            val page = read("subscriptions", token=nextSubscription.orEmpty())
            nextSubscription = page.next?.takeUnless { it == key || it in batches }
            for (item in page.items) {
                val snippet = item.at("snippet")
                val channel = snippet.at("resourceId","channelId").string() ?: continue
                follows.add(channel)
                snippet.at("thumbnails","default","url").string()?.takeIf { it.startsWith("https://") }
                    ?.let { avatars[channel] = it }
            }
            val channels = follows.chunked(50).flatMap { group ->
                read("channels",group.joinToString(",")).items.sortedBy {
                    group.indexOf(it.at("id").string())
                }.mapNotNull { channel ->
                    channel.at("contentDetails","relatedPlaylists","uploads").string()?.let { Uploads(it,"") }
                }
            }.distinct().filter { it !in seen && it !in queue }
            // Process every new creator before going deeper into older uploads.
            queue.addAll(queue.indexOfFirst { it.token.isNotEmpty() }.let { if (it < 0) queue.size else it }, channels)
        }
        val ids = linkedSetOf<String>()
        val requests = mutableListOf<Uploads>()
        // Avoid stalling on a window of inactive channels. Keep the burst
        // bounded and consume responses in request order, not completion order.
        while (ids.isEmpty() && queue.isNotEmpty() && requests.size < limit * 3) {
            val window = if (queue.first().token.isEmpty()) queue.takeWhile { it.token.isEmpty() }.take(limit)
                else queue.take(limit)
            queue.subList(0,window.size).clear()
            requests.addAll(window)
            for (group in window.chunked(3)) {
                val replies = coroutineScope {
                    group.map { req -> async { read("uploads",req.list,req.token) } }.awaitAll()
                }
                for ((req,uploads) in group.zip(replies)) {
                    uploads.items.mapNotNullTo(ids) { it.at("contentDetails","videoId").string()?.takeIf(videoId::matches) }
                    uploads.next?.let { Uploads(req.list,it) }?.takeUnless {
                        it in requests || it in seen || it in queue
                    }?.let(queue::add)
                }
            }
        }
        val joined = ids.joinToString(",")
        val videos = if (ids.isEmpty()) emptyList() else read("videos",joined).items.mapNotNull(::video)
            .distinctBy { it.id }.sortedByDescending { it.published }
        val ratings = if (ids.isEmpty()) emptyMap() else optional("ratings",joined).mapNotNull { item ->
            val id = item.at("videoId").string()?.takeIf { it in ids } ?: return@mapNotNull null
            val value = item.at("rating").string()?.takeIf { it in setOf("like","dislike","none") }
            value?.let { id to it }
        }.toMap()
        currentCoroutineContext().ensureActive()
        channelsSeen.addAll(follows)
        if (nextSubscription == null && completeFollows == null) completeFollows = channelsSeen.toSet()
        requests.forEach { seen.add(it) }
        subscriptions = nextSubscription
        pending.clear()
        pending.addAll(queue)
        val cursor = nextSubscription ?: queue.firstOrNull()?.let { it.list + "/" + it.token }
        return Batch(videos,cursor?.takeUnless { it == key || it in batches },follows,ratings)
    }

    // Hydrate cards in place. The provider owns ordering, membership and cursors.
    suspend fun metadata(page:Page, account:Account, requireDetails:Boolean = false, valid:()->Boolean):Page {
        if (!valid()) throw kotlinx.coroutines.CancellationException("Сессия заменена")
        val ids = page.rows.asSequence().filter { it.kind == ContentKind.VIDEO || it.kind == ContentKind.SHORT }
            .map { it.id }.filter(videoId::matches).distinct().toList()
        if (ids.isEmpty()) return page
        val details = mutableMapOf<String,ContentRow>()
        val shortCandidates = mutableSetOf<String>()
        val ratings = mutableMapOf<String,String>()
        for (group in ids.chunked(50)) {
            val joined = group.joinToString(",")
            val items = if (requireDetails) read("videos",joined).items else optional("videos",joined)
            for (item in items) {
                val info = video(item) ?: continue
                if (info.id !in group) continue
                details[info.id] = info
                // The provider identifies Shorts. Reject contradictory API metadata.
                if (item.at("snippet","liveBroadcastContent").string() == "none" &&
                    durationSeconds(item.at("contentDetails","duration").string()) in 1L..180L)
                    shortCandidates += info.id
            }
            currentCoroutineContext().ensureActive()
            if (!valid()) throw kotlinx.coroutines.CancellationException("Account changed")
            for (item in optional("ratings",joined)) {
                val id = item.at("videoId").string()?.takeIf { it in group } ?: continue
                val value = item.at("rating").string()?.takeIf { it in setOf("like","dislike","none") } ?: continue
                ratings[id] = value
            }
            currentCoroutineContext().ensureActive()
            if (!valid()) throw kotlinx.coroutines.CancellationException("Account changed")
        }
        account.include(emptySet(),ratings)
        val rows = page.rows.mapNotNull { clip ->
            if (clip.kind != ContentKind.VIDEO && clip.kind != ContentKind.SHORT) return@mapNotNull clip
            val info = details[clip.id] ?: return@mapNotNull if (requireDetails) null else clip
            if (requireDetails && clip.kind == ContentKind.SHORT && clip.id !in shortCandidates)
                return@mapNotNull null
            clip.copy(
                originalTitle=info.title,title=clip.title.ifBlank { info.title }, channelId=clip.channelId ?: info.channelId,
                channelName=clip.channelName.ifBlank { info.channelName }, thumbnail=clip.thumbnail ?: info.thumbnail,
                durationText=clip.durationText.ifBlank { info.durationText },
                published=clip.published.ifBlank { info.published }, live=clip.live || info.live,
                channelAvatar=clip.channelAvatar ?: info.channelAvatar,
                likes=info.likes ?: clip.likes, countText=info.countText.ifBlank { clip.countText })
        }
        if (requireDetails && rows.isEmpty() && page.rows.any { it.kind == ContentKind.VIDEO }) throw ProviderFailure("Ролики из рекомендаций недоступны через YouTube API")
        return page.copy(rows=rows)
    }

    suspend fun page(context: RequestContext, cursor: Cursor?, account: Account, limit:Int = 5, valid: () -> Boolean): Page = lock.withLock {
        require(cursor == null || cursor.context == context)
        val key = cursor?.value
        val batch = batches[key] ?: next(key,limit).also { batches[key] = it }
        currentCoroutineContext().ensureActive()
        if (!valid()) throw kotlinx.coroutines.CancellationException("Сессия заменена")
        account.include(batch.follows,batch.ratings)
        Page(batch.videos,batch.next?.let { Cursor(context,it,Endpoint.BROWSE) })
    }
}
