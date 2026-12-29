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
    private data class Video(val row: ContentRow, val category: String)
    private data class Batch(val videos: List<Video>, val next: String?, val follows: Set<String>,
                             val ratings: Map<String, String>)
    private val lock = Mutex()
    private val batches = mutableMapOf<String?, Batch>()
    private val pending = mutableListOf<Uploads>()
    private val seen = mutableSetOf<Uploads>()
    private val avatars = mutableMapOf<String,String>()
    private val catalog = mutableMapOf<String,Video>()
    private var interests: List<Video>? = null
    private var subscriptions: String? = null
    val hasMoreCreators get() = subscriptions != null || pending.any { it.token.isEmpty() }
    var nextStart = 0
        private set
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

    private fun duration(text: String?): String {
        val match = text?.let { Regex("PT(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+)S)?").matchEntire(it) } ?: return ""
        val (hours,minutes,seconds) = match.destructured
        val h = hours.toIntOrNull() ?: 0
        val m = minutes.toIntOrNull() ?: 0
        val s = seconds.toIntOrNull() ?: 0
        if (h == 0 && m == 0 && s == 0) return ""
        val prefix = if (h == 0) m.toString() else "$h:" + m.toString().padStart(2,'0')
        return prefix + ":" + s.toString().padStart(2,'0')
    }

    private fun video(item: JsonElement): Video? {
        val id = item.at("id").string()?.takeIf(videoId::matches) ?: return null
        val info = item.at("snippet")
        val title = info.at("title").string()?.takeIf { it.isNotBlank() } ?: return null
        val author = info.at("channelId").string() ?: return null
        val thumb = listOf("maxres","standard","high","medium","default").firstNotNullOfOrNull {
            info.at("thumbnails",it,"url").string()?.takeIf { url -> url.startsWith("https://") }
        }
        val row = ContentRow(id,ContentKind.VIDEO,title,author,info.at("channelTitle").string().orEmpty(),thumb,
            originalTitle=title,live=info.at("liveBroadcastContent").string()=="live",
            channelAvatar=avatars[author],published=info.at("publishedAt").string().orEmpty(),
            countText=item.at("statistics","viewCount").string().orEmpty(),
            durationText=duration(item.at("contentDetails","duration").string()),
            likes=item.at("statistics","likeCount").string()?.toLongOrNull())
        return Video(row,info.at("categoryId").string().orEmpty())
    }

    private suspend fun optional(operation: String, ids: String = ""): List<JsonElement> =
        try { read(operation, ids).items } catch (_: ProviderFailure) { emptyList() }

    private suspend fun next(key: String?, startAt:Int, limit:Int): Batch {
        if (key != null && batches.values.lastOrNull()?.next != key)
            throw ProviderFailure("Подборка обновилась. Обновите страницу.")
        val follows = mutableSetOf<String>()
        val queue = pending.toMutableList()
        var nextSubscription = subscriptions
        // Follow provider tokens far enough to reach the next creator window.
        // Never persist a token or reuse it in a new library.
        var start = 0
        if (key == null || nextSubscription != null) {
            val tokens = mutableSetOf<String>()
            do {
                val token = nextSubscription.orEmpty()
                tokens.add(token)
                val page = read("subscriptions",token=token)
                nextSubscription = page.next?.takeUnless { it in tokens }
                for (item in page.items) {
                    val snippet = item.at("snippet")
                    val channel = snippet.at("resourceId","channelId").string() ?: continue
                    follows.add(channel)
                    snippet.at("thumbnails","default","url").string()?.takeIf { it.startsWith("https://") }
                        ?.let { avatars[channel] = it }
                }
            } while (key == null && nextSubscription != null && follows.isNotEmpty() &&
                follows.size < startAt + limit && tokens.size < 20)
            val channels = follows.chunked(50).flatMap { group ->
                read("channels",group.joinToString(",")).items.sortedBy {
                    group.indexOf(it.at("id").string())
                }.mapNotNull { channel ->
                    channel.at("contentDetails","relatedPlaylists","uploads").string()?.let { Uploads(it,"") }
                }
            }.distinct().filter { it !in seen && it !in queue }
            if (key == null && channels.isNotEmpty()) start = startAt % channels.size
            queue.addAll(0,channels.drop(start) + channels.take(start))
        }
        val creatorCount = queue.size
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
            .distinctBy { it.row.id }.sortedByDescending { it.row.published }
        val liked = interests ?: optional("likes").mapNotNull(::video)
        val ratings = if (ids.isEmpty()) emptyMap() else optional("ratings",joined).mapNotNull { item ->
            val id = item.at("videoId").string()?.takeIf { it in ids } ?: return@mapNotNull null
            val value = item.at("rating").string()?.takeIf { it in setOf("like","dislike","none") }
            value?.let { id to it }
        }.toMap()
        currentCoroutineContext().ensureActive()
        interests = liked
        if (key == null) {
            val advanced = start + requests.size
            nextStart = when {
                creatorCount == 0 -> 0
                nextSubscription != null && advanced <= creatorCount -> advanced
                else -> advanced % creatorCount
            }
            completeFollows = if (nextSubscription == null) follows.toSet() else null
        }
        requests.forEach { seen.add(it) }
        subscriptions = nextSubscription
        pending.clear()
        pending.addAll(queue)
        videos.forEach { catalog[it.row.id] = it }
        val cursor = nextSubscription ?: queue.firstOrNull()?.let { it.list + "/" + it.token }
        return Batch(videos,cursor?.takeUnless { it == key || it in batches },follows,ratings)
    }

    private fun ranked(batch: Batch, state: AccountView): List<ContentRow> {
        val likes = interests.orEmpty().filter { state.ratings[it.row.id] !in setOf("none","dislike") } +
            catalog.values.filter { state.ratings[it.row.id] == "like" || it.row.id in state.saved }
        val creators = likes.mapNotNull { it.row.channelId }.toSet()
        val topics = likes.map { it.category }.filter(String::isNotBlank).toSet()
        val candidates = batch.videos.withIndex().toMutableList()
        val counts = mutableMapOf<String?, Int>()
        return buildList {
            while (candidates.isNotEmpty()) {
                val choice = candidates.maxBy { (index,video) ->
                    val author = video.row.channelId
                    var score = -index - (if (author == null) 0 else 12 * (counts[author] ?: 0))
                    if (author in creators) score += 9
                    if (video.category in topics) score += 5
                    if (author in state.subscriptions) score += if (video.row.kind == ContentKind.SHORT) 2 else 3
                    if (video.row.kind == ContentKind.SHORT && state.ratings[video.row.id] == "like") score += 7
                    if (state.ratings[video.row.id] == "dislike") score -= 50
                    score
                }
                candidates.remove(choice)
                val row = choice.value.row
                counts[row.channelId] = (counts[row.channelId] ?: 0) + 1
                add(row)
            }
        }
    }

    // Preserve the provider's Short classification, sequence metadata and opaque cursor.
    // Recommendations use a liked video as context, never the uploads playlist.
    suspend fun recommendationSeed(account: Account, turn:Int = 0, valid: () -> Boolean): String? {
        val liked = interests ?: optional("likes").mapNotNull(::video)
        if (!valid()) throw kotlinx.coroutines.CancellationException("Сессия заменена")
        interests = liked
        val state = account.snapshots.value
        val eligible = liked.filter { state.ratings[it.row.id] !in setOf("none","dislike") }
        return if (eligible.isEmpty()) null else eligible[turn % eligible.size].row.id
    }

    fun interleave(lists:List<List<ContentRow>>):List<ContentRow> = buildList<ContentRow> {
        for (index in 0 until (lists.maxOfOrNull { it.size } ?: 0)) {
            for (list in lists) list.getOrNull(index)?.let(::add)
        }
    }.distinctBy { it.id }

    private val publicCursors = mutableSetOf<Cursor>()
    fun isPublic(cursor:Cursor) = cursor in publicCursors

    // Discovery never enters the shared uploads batches used for subscriptions.
    fun discover(base:Page, public:Page?, related:List<Page>, state:AccountView):Page {
        val creators = base.rows.mapNotNull { it.channelId }.toSet() + state.subscriptions
        val suggestions = (related + listOfNotNull(public)).map { page ->
            page.rows.filter { row ->
                when (row.kind) {
                    ContentKind.VIDEO -> videoId.matches(row.id) && state.ratings[row.id] != "dislike" &&
                        (base.rows.isEmpty() || (row.channelId != null || row.channelName.isNotBlank()) &&
                            row.channelId !in creators)
                    ContentKind.SHORT -> videoId.matches(row.id) && state.ratings[row.id] != "dislike"
                    ContentKind.PLAYLIST,ContentKind.POST -> true
                    else -> false
                }
            }
        }
        val rows = interleave(listOf(base.rows) + suggestions)
        val next = base.continuation ?: public?.continuation?.also(publicCursors::add)
        return base.copy(rows=rows,continuation=next,sections=public?.sections.orEmpty(),
            defaultSection=public?.defaultSection)
    }

    // Only the order within this page is local. The selected shelf item stays first.
    suspend fun shorts(page: Page, account: Account, valid: () -> Boolean): Page {
        val clips = page.rows.filter { it.kind == ContentKind.SHORT && videoId.matches(it.id) }.distinctBy { it.id }
        if (clips.isEmpty()) return page
        val ids = clips.take(50).map { it.id }.toSet()
        val joined = ids.joinToString(",")
        val details = optional("videos",joined).mapNotNull(::video).associateBy { it.row.id }
        val ratings = optional("ratings",joined).mapNotNull { item ->
            val id = item.at("videoId").string()?.takeIf { it in ids } ?: return@mapNotNull null
            item.at("rating").string()?.takeIf { it in setOf("like","dislike","none") }?.let { id to it }
        }.toMap()
        currentCoroutineContext().ensureActive()
        if (!valid()) throw kotlinx.coroutines.CancellationException("Сессия заменена")
        account.include(emptySet(),ratings)
        val videos = clips.map { clip ->
            val extra = details[clip.id]
            val info = extra?.row
            val row = if (info == null) clip else clip.copy(
                originalTitle=info.title,title=clip.title.ifBlank { info.title }, channelId=clip.channelId ?: info.channelId,
                channelName=clip.channelName.ifBlank { info.channelName }, thumbnail=clip.thumbnail ?: info.thumbnail,
                likes=info.likes ?: clip.likes, countText=info.countText.ifBlank { clip.countText })
            Video(row,extra?.category.orEmpty())
        }
        val state = account.snapshots.value
        val ranked = ranked(Batch(videos,null,emptySet(),ratings),state)
        return page.copy(rows=ranked)
    }

    suspend fun page(context: RequestContext, cursor: Cursor?, account: Account, startAt:Int = 0, limit:Int = 5, valid: () -> Boolean): Page = lock.withLock {
        require(cursor == null || cursor.context == context)
        val key = cursor?.value
        val batch = batches[key] ?: next(key,startAt,limit).also { batches[key] = it }
        currentCoroutineContext().ensureActive()
        if (!valid()) throw kotlinx.coroutines.CancellationException("Сессия заменена")
        account.include(batch.follows,batch.ratings)
        val state = account.snapshots.value
        val rows = if (context.kind == ContextKind.SUBSCRIPTIONS) batch.videos.map { it.row }
            else ranked(batch,state)
        Page(rows,batch.next?.let { Cursor(context,it,Endpoint.BROWSE) })
    }
}
