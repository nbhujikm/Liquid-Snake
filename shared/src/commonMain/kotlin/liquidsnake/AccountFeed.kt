package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.CoroutineDispatcher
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
    private val catalog = mutableMapOf<String,Video>()
    private var interests: List<Video>? = null
    private var subscriptions: String? = null

    private suspend fun read(operation: String, ids: String = "", token: String = ""): Part {
        val reply = reader.library(operation, ids, token)
        return withContext(parsing) {
            val json = runCatching { Json.parseToJsonElement(reply.body) }.getOrNull()
            val reason = (json.at("error","errors") as? JsonArray)?.firstOrNull().at("reason").string()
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

    private fun video(item: JsonElement): Video? {
        val id = item.at("id").string()?.takeIf(videoId::matches) ?: return null
        val info = item.at("snippet")
        val title = info.at("title").string()?.takeIf { it.isNotBlank() } ?: return null
        val author = info.at("channelId").string() ?: return null
        val thumb = listOf("maxres","standard","high","medium","default").firstNotNullOfOrNull {
            info.at("thumbnails",it,"url").string()?.takeIf { url -> url.startsWith("https://") }
        }
        val row = ContentRow(id,ContentKind.VIDEO,title,author,info.at("channelTitle").string().orEmpty(),thumb,
            published=info.at("publishedAt").string().orEmpty(),
            countText=item.at("statistics","viewCount").string().orEmpty(),
            likes=item.at("statistics","likeCount").string()?.toLongOrNull())
        return Video(row,info.at("categoryId").string().orEmpty())
    }

    private suspend fun optional(operation: String, ids: String = ""): List<JsonElement> =
        try { read(operation, ids).items } catch (_: ProviderFailure) { emptyList() }

    private suspend fun next(key: String?): Batch {
        if (key != null && batches.values.lastOrNull()?.next != key)
            throw ProviderFailure("Подборка обновилась. Обновите страницу.")
        val follows = mutableSetOf<String>()
        val queue = pending.toMutableList()
        var nextSubscription = subscriptions
        val requests = if (key == null || nextSubscription != null) {
            val page = read("subscriptions", token=nextSubscription.orEmpty())
            nextSubscription = page.next?.takeUnless { it == nextSubscription }
            page.items.mapNotNullTo(follows) { it.at("snippet","resourceId","channelId").string() }
            if (follows.isEmpty()) emptyList()
            else read("channels",follows.joinToString(",")).items.mapNotNull { channel ->
                channel.at("contentDetails","relatedPlaylists","uploads").string()?.let { Uploads(it,"") }
            }.distinct().take(5)
        } else queue.take(5).also { queue.subList(0,it.size).clear() }
        val ids = linkedSetOf<String>()
        for (req in requests) {
            val uploads = read("uploads",req.list,req.token)
            uploads.items.mapNotNullTo(ids) { it.at("contentDetails","videoId").string()?.takeIf(videoId::matches) }
            uploads.next?.let { Uploads(req.list,it) }?.takeUnless {
                it == req || it in seen || it in queue
            }?.let(queue::add)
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
                    if (author in state.subscriptions) score += if (video.row.kind == ContentKind.SHORT) 14 else 3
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

    // Each provider cursor stays paired with its channel. Copy the queue for
    // every attempt so cancellation and retries cannot advance a different page.
    private data class ChannelBatch(val creator: Channel, val cursor: Cursor)
    private data class ShortPosition(
        val nextSubscriptions: String?,
        val channels: List<ChannelBatch>,
        val seen: Set<Cursor>,
        val next: Cursor?
    )
    private var position: ShortPosition? = null
    private val channelId = Regex("UC[a-zA-Z0-9_-]{22}")

    suspend fun subscribedShorts(
        context: RequestContext, cursor: Cursor?, account: Account,
        load: suspend (RequestContext, Cursor?) -> Page, valid: () -> Boolean
    ): Page {
        require(context.kind == ContextKind.SHORTS)
        val prior = position
        if (cursor != null && (cursor.context != context || prior?.next != cursor))
            throw ProviderFailure("Подборка Shorts обновилась. Откройте её снова.")
        val start = prior.takeIf { cursor != null }
        val pending = start?.channels.orEmpty().toMutableList()
        val seen = start?.seen.orEmpty().toMutableSet()
        val followed = linkedSetOf<String>()
        val clips = linkedMapOf<String,ContentRow>()
        var token = start?.nextSubscriptions
        var needChannels = cursor == null || token != null
        var failure: ProviderFailure? = null
        fun checkOwner() {
            if (!valid()) throw CancellationException("Сессия заменена")
        }
        fun collect(creator: Channel, page: Page) {
            if (creator.id in account.snapshots.value.removedChannels) return
            for (row in page.rows) {
                if (row.kind != ContentKind.SHORT || row.channelId != null && row.channelId != creator.id) continue
                if (row.id !in clips) clips[row.id] = row.copy(
                    channelId=creator.id, channelName=row.channelName.ifBlank { creator.name },
                    channelAvatar=row.channelAvatar ?: creator.avatar)
            }
            page.continuation?.takeIf { it !in seen && pending.none { p -> p.cursor == it } }
                ?.let { pending.add(ChannelBatch(creator,it)) }
        }
        // Bound work even for accounts with no Shorts. The adapter reads five
        // subscriptions per page. Only two public channel lookups run at once.
        var attempts = 0
        while (clips.isEmpty() && (needChannels || pending.isNotEmpty()) && attempts++ < 3) {
            checkOwner()
            if (needChannels) {
                val subscriptions = read("subscriptions",token=token.orEmpty())
                checkOwner()
                val ids = subscriptions.items.mapNotNull { it.at("snippet","resourceId","channelId").string() }
                    .filter { channelId.matches(it) && followed.add(it) &&
                        it !in account.snapshots.value.removedChannels }
                if (token != null) seen.add(Cursor(context,token,Endpoint.BROWSE))
                token = subscriptions.next?.takeUnless { Cursor(context,it,Endpoint.BROWSE) in seen }
                needChannels = token != null
                for (group in ids.chunked(2)) {
                    checkOwner()
                    val pages = coroutineScope {
                        group.map { id -> async {
                            try {
                                val home = load(RequestContext(ContextKind.CHANNEL,channelId=id),null)
                                checkOwner()
                                val creator = home.channel?.takeIf { it.id == id } ?: return@async null
                                val tab = home.sections.firstOrNull { it.id == "shorts" && it.request.channelId == id }
                                val page = when {
                                    tab == null -> Page(home.rows.filter { it.kind == ContentKind.SHORT })
                                    tab.request.kind == ContextKind.CHANNEL -> home
                                    else -> load(tab.request,null)
                                }
                                creator to page
                            } catch (e: ProviderFailure) { failure = e; null }
                        } }.awaitAll()
                    }
                    checkOwner()
                    pages.filterNotNull().forEach { (creator,page) -> collect(creator,page) }
                }
            } else {
                val batch = pending.take(3)
                pending.subList(0,batch.size).clear()
                for ((creator,continuation) in batch) {
                    if (!seen.add(continuation) || creator.id in account.snapshots.value.removedChannels) continue
                    val page = load(continuation.context,continuation)
                    checkOwner()
                    collect(creator,page)
                }
            }
        }
        checkOwner()
        val next = (token ?: pending.firstOrNull()?.cursor?.value)?.let { Cursor(context,it,Endpoint.BROWSE) }
        if (clips.isEmpty() && failure != null) throw requireNotNull(failure)
        if (clips.isEmpty() && next == null && cursor == null)
            throw ProviderFailure("В подписках нет доступных Shorts. Обновите подборку позже.")
        if (interests == null && clips.isNotEmpty()) {
            val liked = optional("likes").mapNotNull(::video)
            checkOwner()
            interests = liked
        }
        account.include(followed,emptyMap())
        val ranked = shorts(Page(clips.values.toList(),next),account,valid)
        currentCoroutineContext().ensureActive()
        checkOwner()
        if (prior !== position) throw CancellationException("Страница заменена")
        position = ShortPosition(token,pending,seen,next)
        return ranked.copy(rows=ranked.rows.filter { it.channelId !in account.snapshots.value.removedChannels })
    }

    // Preserve the provider's Short classification, sequence metadata and opaque cursor.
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
                title=clip.title.ifBlank { info.title }, channelId=clip.channelId ?: info.channelId,
                channelName=clip.channelName.ifBlank { info.channelName }, thumbnail=clip.thumbnail ?: info.thumbnail,
                likes=info.likes ?: clip.likes, countText=info.countText.ifBlank { clip.countText })
            Video(row,extra?.category.orEmpty())
        }
        val state = account.snapshots.value
        val ranked = ranked(Batch(videos,null,emptySet(),ratings),state)
        return page.copy(rows=ranked)
    }

    suspend fun page(context: RequestContext, cursor: Cursor?, account: Account, valid: () -> Boolean): Page = lock.withLock {
        require(cursor == null || cursor.context == context)
        val key = cursor?.value
        val batch = batches[key] ?: next(key).also { batches[key] = it }
        currentCoroutineContext().ensureActive()
        if (!valid()) throw kotlinx.coroutines.CancellationException("Сессия заменена")
        account.include(batch.follows,batch.ratings)
        val state = account.snapshots.value
        val rows = if (context.kind == ContextKind.SUBSCRIPTIONS) batch.videos.map { it.row }
            else ranked(batch,state)
        Page(rows,batch.next?.let { Cursor(context,it,Endpoint.BROWSE) })
    }
}
