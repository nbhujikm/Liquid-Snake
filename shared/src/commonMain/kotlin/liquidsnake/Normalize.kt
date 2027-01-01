package liquidsnake

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

internal fun JsonElement?.array(): List<JsonElement> = (this as? JsonArray).orEmpty()
private fun JsonElement?.field(name: String): String? = at(name).string()
private fun JsonElement?.label(): String = string() ?: at("simpleText").string() ?: at("content").string()
    ?: at("runs").array().joinToString("") { it.field("text").orEmpty() }

private fun JsonElement?.image(): String? =
    (at("thumbnails") ?: at("sources")).array().lastNotNullOfOrNull { it.field("url") }
        ?.let { if (it.startsWith("//")) "https:$it" else it }

private fun <T, R : Any> List<T>.lastNotNullOfOrNull(transform: (T) -> R?): R? =
    asReversed().firstNotNullOfOrNull(transform)

private fun JsonElement?.objects(): Sequence<JsonObject> = sequence {
    when (val node = this@objects) {
        is JsonObject -> {
            yield(node)
            node.values.forEach { yieldAll(it.objects()) }
        }
        is JsonArray -> node.forEach { yieldAll(it.objects()) }
        else -> Unit
    }
}

private fun JsonElement?.oneOf(vararg keys: String): JsonElement? = keys.firstNotNullOfOrNull { at(it) }

private fun JsonElement?.occurrence(): Occurrence? = this?.let {
    Occurrence(field("params"), field("playerParams"), field("sequenceParams"),
        field("playlistId"), field("index")?.toIntOrNull())
}

private fun JsonElement?.authorId(): String? =
    at("runs").array().firstOrNull().at("navigationEndpoint", "browseEndpoint", "browseId").string()

private fun reelRow(reel: JsonElement?, details: JsonElement? = reel.at(
    "unserializedPrefetchData", "playerResponse", "videoDetails",
)): ContentRow? {
    val id = reel.field("videoId") ?: details.field("videoId") ?: return null
    return ContentRow(id, ContentKind.SHORT, details.field("title").orEmpty(),
        details.field("channelId"), details.field("author").orEmpty(),
        reel.at("thumbnail").image() ?: details.at("thumbnail").image(), occurrence = reel.occurrence())
}

private fun playlistLaunch(endpoint: JsonElement?, playlistId: String): PlaylistLaunch? {
    val id = endpoint.field("videoId")?.takeIf(videoId::matches) ?: return null
    if (endpoint.field("playlistId") != playlistId) return null
    return PlaylistLaunch(playlistId, id, endpoint.field("index")?.toIntOrNull() ?: 0, endpoint.field("params"))
}

private fun row(node: JsonObject): ContentRow? {
    val video = node.oneOf("videoRenderer", "compactVideoRenderer", "gridVideoRenderer")
    video.field("videoId")?.let { id ->
        val shortEndpoint = video.at("navigationEndpoint","reelWatchEndpoint")
        val isShort = shortEndpoint != null || video.at("thumbnailOverlays").objects().any {
            it.at("thumbnailOverlayTimeStatusRenderer").field("style") == "SHORTS"
        }
        val owner = video.oneOf("ownerText", "shortBylineText", "longBylineText")
        return ContentRow(id, if (isShort) ContentKind.SHORT else ContentKind.VIDEO, video.at("title").label(), owner.authorId(),
            owner.label(), video.at("thumbnail").image(),
            video.at("channelThumbnailSupportedRenderers", "channelThumbnailWithLinkRenderer", "thumbnail").image(),
            (shortEndpoint ?: video.at("navigationEndpoint", "watchEndpoint")).occurrence(),
            live = video.objects().any { it.field("style") in setOf("BADGE_STYLE_TYPE_LIVE_NOW","LIVE") },
            published = video.at("publishedTimeText").label(),
            countText = video.oneOf("shortViewCountText","viewCountText").label(),
            durationText = video.at("lengthText").label().ifBlank {
                video.at("thumbnailOverlays").objects().firstNotNullOfOrNull {
                    it.at("thumbnailOverlayTimeStatusRenderer","text")?.label()
                }.orEmpty()
            })
    }
    val playlist = node.oneOf("playlistRenderer", "gridPlaylistRenderer", "compactPlaylistRenderer")
    playlist.field("playlistId")?.let { id ->
        val endpoint = playlist.at("navigationEndpoint","watchEndpoint") ?: playlist.at("playNavigationEndpoint","watchEndpoint")
        return ContentRow(id, ContentKind.PLAYLIST, playlist.at("title").label(),
            thumbnail = playlist.at("thumbnail").image() ?: playlist.at("thumbnails").array().firstOrNull().image(),
            playlist = playlistLaunch(endpoint, id),
            countText = playlist.oneOf("videoCountText", "videoCountShortText", "videoCount").label())
    }
    val lockup = node["lockupViewModel"]
    val lockId = lockup.field("contentId")
    val lockType = lockup.field("contentType").orEmpty()
    val meta = lockup.at("metadata", "lockupMetadataViewModel")
    val tap = lockup.at("rendererContext", "commandContext", "onTap", "innertubeCommand")
    val collectionImage = lockup.at("contentImage", "collectionThumbnailViewModel", "primaryThumbnail", "thumbnailViewModel")
    val thumbnail = lockup.at("contentImage", "thumbnailViewModel", "image").image() ?: collectionImage.at("image").image()
    if (lockId != null && playlistTypes.any(lockType::contains)) {
        return ContentRow(lockId, ContentKind.PLAYLIST, meta.at("title").label(), thumbnail = thumbnail,
            podcast = "PODCAST" in lockType || "SHOW" in lockType,
            playlist = playlistLaunch(tap.at("watchEndpoint"), lockId),
            countText = collectionImage.at("overlays").objects().firstNotNullOfOrNull {
                it.at("thumbnailBadgeViewModel", "text")?.label()
            }.orEmpty())
    }
    if (lockId != null && videoId.matches(lockId)) {
        val avatar = meta.at("image")
        val author = meta.at("metadata", "contentMetadataViewModel", "metadataRows").array().firstOrNull()
            .at("metadataParts").array().firstOrNull().at("text").label()
        val stats = meta.at("metadata","contentMetadataViewModel","metadataRows").array().getOrNull(1)
            .at("metadataParts").array().map { it.at("text").label() }
        val duration = lockup.at("contentImage","thumbnailViewModel","overlays").objects().firstNotNullOfOrNull {
            it.at("thumbnailBadgeViewModel","text")?.label()?.takeIf { label -> ':' in label }
        }.orEmpty()
        return ContentRow(lockId, if ("SHORT" in lockType || tap.at("reelWatchEndpoint") != null) ContentKind.SHORT else ContentKind.VIDEO,
            meta.at("title").label(), avatar.objects().firstNotNullOfOrNull { it.at("browseEndpoint").field("browseId") },
            author, thumbnail, (avatar.at("decoratedAvatarViewModel", "avatar") ?: avatar).at("avatarViewModel", "image").image(),
            tap.oneOf("watchEndpoint", "reelWatchEndpoint").occurrence(),
            live=lockup.objects().any { it.field("style") in setOf("BADGE_STYLE_TYPE_LIVE_NOW","LIVE") },
            countText=stats.getOrNull(0).orEmpty(),published=stats.getOrNull(1).orEmpty(),durationText=duration)
    }
    val short = node.oneOf("shortsLockupViewModel", "reelItemRenderer", "shortsLockupViewModelV2")
    val reel = short.at("onTap", "innertubeCommand", "reelWatchEndpoint")
        ?: short.at("navigationEndpoint", "reelWatchEndpoint")
        ?: short.at("rendererContext", "commandContext", "onTap", "innertubeCommand", "reelWatchEndpoint")
    val shortId = reel.field("videoId") ?: short.field("videoId")
    if (shortId != null) {
        return ContentRow(shortId, ContentKind.SHORT, (short.at("overlayMetadata", "primaryText") ?: short.at("headline")).label(),
            thumbnail = short.at("thumbnailViewModel", "thumbnailViewModel", "image").image()
                ?: short.at("thumbnailViewModel", "image").image() ?: short.at("thumbnail").image() ?: reel.at("thumbnail").image(),
            occurrence = reel.occurrence())
    }
    val post = node.oneOf("backstagePostRenderer", "postRenderer", "communityPostRenderer")
    post.field("postId")?.let { id ->
        val author = post.at("authorText")
        return ContentRow(id, ContentKind.POST, author.label(),
            post.at("authorEndpoint", "browseEndpoint").field("browseId") ?: author.authorId(),
            author.label(), channelAvatar = post.at("authorThumbnail").image(), text = post.at("contentText").label(),
            published = post.at("publishedTimeText").label(),
            images = post.oneOf("backstageAttachment", "attachment").objects().mapNotNull {
                (it.at("backstageImageRenderer", "image") ?: it.at("image")).image()
            }.distinct().toList())
    }
    return reelRow(node.at("command", "reelWatchEndpoint"))
}

private val playlistTypes = listOf("PLAYLIST", "PODCAST", "SHOW")
private val listKeys = listOf(
    listOf("sectionListRenderer", "contents"), listOf("richGridRenderer", "contents"),
    listOf("gridRenderer", "items"), listOf("itemSectionRenderer", "contents"),
)
private val responseKeys = listOf("onResponseReceivedEndpoints", "onResponseReceivedActions", "onResponseReceivedCommands")
private fun pageLists(node: JsonElement?): List<JsonArray> = listKeys.mapNotNull { node.at(*it.toTypedArray()) as? JsonArray }
private fun commands(response: JsonObject): List<JsonElement> = responseKeys.flatMap { response[it].array() }

private fun cursor(node: JsonElement?, context: RequestContext, endpoint: Endpoint): Cursor? {
    val value = node.at("continuationCommand").field("token")?.takeIf { it.isNotBlank() } ?: return null
    val path = node.at("commandMetadata", "webCommandMetadata").field("apiUrl")?.substringAfter("/youtubei/v1/")
    return Cursor(context, value, Endpoint.entries.firstOrNull { it.path == path } ?: endpoint)
}

private fun pageCursor(root: JsonElement?, context: RequestContext, endpoint: Endpoint): Cursor? {
    val queue = ArrayDeque<JsonArray>()
    fun enqueue(node: JsonElement?) {
        queue.addAll(pageLists(node))
        listOf(node.at("twoColumnSearchResultsRenderer", "primaryContents", "sectionListRenderer", "contents"),
            node.at("secondaryResults", "results"), node.at("appendContinuationItemsAction", "continuationItems"),
            node.at("reloadContinuationItemsCommand", "continuationItems")).filterIsInstance<JsonArray>().forEach(queue::add)
    }
    if (root is JsonArray) root.forEach(::enqueue) else enqueue(root)
    while (queue.isNotEmpty()) {
        val list = queue.removeFirst()
        for (item in list) {
            val decorated = item.at("richItemRenderer", "content")
            val candidate = (item.at("continuationItemRenderer") ?: decorated.at("continuationItemRenderer"))
                .at("continuationEndpoint")
            cursor(candidate, context, endpoint)?.let { return it }
            queue.addAll(pageLists(item))
            if (decorated.at("gridRenderer") != null) queue.addAll(pageLists(decorated))
        }
    }
    return null
}

private fun commentCount(node: JsonElement?): Int? =
    Regex("^([0-9,]+)\\s*(?:comments?)?$", RegexOption.IGNORE_CASE)
        .matchEntire(node.at("countText").label())?.groupValues?.get(1)?.replace(",", "")?.toIntOrNull()

private fun comments(response: JsonObject, context: RequestContext, endpoint: Endpoint): Page {
    val entities = response.at("frameworkUpdates", "entityBatchUpdate", "mutations").array().mapNotNull {
        val payload = it.at("payload", "commentEntityPayload") ?: return@mapNotNull null
        val key = payload.field("key") ?: it.field("entityKey") ?: return@mapNotNull null
        key to payload
    }.toMap()
    val legacy = response.at("continuationContents", "itemSectionContinuation")
    val lists = commands(response).mapNotNull {
        val command = it.oneOf("reloadContinuationItemsCommand", "appendContinuationItemsAction")
        if (command.field("targetId")?.let { id -> id != "comments-section" } == true) null
        else command.at("continuationItems") as? JsonArray
    } + listOfNotNull(legacy.at("contents") as? JsonArray)
    if (lists.isEmpty()) throw ProviderFailure("YouTube не предоставил комментарии")
    var next: Cursor? = null
    var count: Int? = null
    var unresolved = false
    val rows = lists.flatten().mapNotNull { item ->
        count = commentCount(item.at("commentsHeaderRenderer")) ?: count
        next = cursor(item.at("continuationItemRenderer", "continuationEndpoint"), context, endpoint) ?: next
        val thread = item.at("commentThreadRenderer") ?: item
        val old = thread.at("comment", "commentRenderer") ?: thread.at("commentRenderer")
        val view = thread.at("commentViewModel", "commentViewModel") ?: thread.at("commentViewModel")
        val entity = entities[view.field("commentKey")]
        val props = entity.at("properties")
        val id = props.field("commentId") ?: view.field("commentId") ?: old.field("commentId") ?: return@mapNotNull null
        val author = entity.at("author").field("displayName") ?: old.at("authorText").label()
        val text = (props.at("content") ?: old.at("contentText")).label()
        if (author.isEmpty() || text.isEmpty()) {
            unresolved = true
            return@mapNotNull null
        }
        val channel = entity.at("author").field("channelId")
            ?: entity.at("author", "channelCommand", "innertubeCommand", "browseEndpoint").field("browseId")
            ?: old.at("authorEndpoint", "browseEndpoint").field("browseId")
            ?: old.at("authorText").authorId()
        ContentRow(id, ContentKind.COMMENT, text = text, author = author, channelId = channel?.takeIf { it.startsWith("UC") },
            thumbnail = entity.at("author").field("avatarThumbnailUrl") ?: old.at("authorThumbnail").image(),
            published = props.field("publishedTime") ?: old.at("publishedTimeText").label(),
            countText = entity.at("toolbar").field("likeCountNotliked") ?: old.at("voteCount").label())
    }.distinctBy { it.id }
    if (unresolved && rows.isEmpty()) throw ProviderFailure("YouTube не предоставил данные комментариев")
    val fallback = legacy.at("continuations").array().firstOrNull().at("nextContinuationData").field("continuation")
    return Page(rows, next ?: fallback?.let { Cursor(context, it, endpoint) }, count = count)
}

internal fun normalize(response: JsonObject, context: RequestContext, endpoint: Endpoint, continuation: Boolean): Page {
    if (context.kind == ContextKind.COMMENTS) return comments(response, context, endpoint)
    val contents = response["contents"]
    fun invalid(): Nothing = throw ProviderFailure("Неизвестная структура YouTube: ${context.kind}")
    val reel = endpoint == Endpoint.REEL_SEQUENCE
    if (!continuation && context.kind == ContextKind.WATCH) {
        val id = response.at("currentVideoEndpoint", "watchEndpoint").field("videoId")
        if (id != null && id != context.contentId) throw ProviderFailure("Получены данные другого видео")
    }
    val watch = contents.at("twoColumnWatchNextResults")
    val tabs = contents.at("twoColumnBrowseResultsRenderer", "tabs")
    val chosen = tabs.array().mapNotNull { it.at("tabRenderer") }.firstOrNull { it.field("selected") == "true" }
    val raw = when {
        reel -> response["entries"] as? JsonArray ?: invalid()
        continuation || context.kind == ContextKind.HOME_TAB && contents == null -> JsonArray(commands(response).filter {
            it.at("appendContinuationItemsAction", "continuationItems") is JsonArray ||
                it.at("reloadContinuationItemsCommand", "continuationItems") is JsonArray
        }.ifEmpty { invalid() })
        context.kind == ContextKind.SEARCH ->
            contents.at("twoColumnSearchResultsRenderer", "primaryContents").takeIf { pageLists(it).isNotEmpty() } ?: invalid()
        context.kind == ContextKind.WATCH -> {
            val secondary = watch.at("secondaryResults")
            if (secondary.at("secondaryResults", "results") is JsonArray) secondary
            else if (secondary == null && watch.at("results", "results", "contents") is JsonArray) null
            else invalid()
        }
        else -> {
            if (context.kind == ContextKind.SUBSCRIPTIONS && contents.objects().any { "backgroundPromoRenderer" in it })
                throw ProviderFailure("Для подписок YouTube нужен вход")
            val content = if (tabs is JsonArray) chosen.at("content") else contents
            if (context.kind == ContextKind.HOME && contents.objects().any { "feedNudgeRenderer" in it } &&
                content.objects().none { row(it) != null })
                throw ProviderFailure("YouTube не предоставил анонимную главную ленту", homeNudge = true)
            content.takeIf { pageLists(it).isNotEmpty() } ?: invalid()
        }
    }
    val rows = if (reel) raw.array().mapNotNull { reelRow(it.at("command", "reelWatchEndpoint")) }
        else raw.objects().mapNotNull(::row).toList()
    val matching = rows.filter {
        when {
            context.kind in setOf(ContextKind.SHORTS, ContextKind.SHORT_LIBRARY) -> it.kind == ContentKind.SHORT
            context.kind == ContextKind.SEARCH -> it.kind in setOf(ContentKind.VIDEO, ContentKind.SHORT)
            context.section == "shorts" -> it.kind == ContentKind.SHORT
            context.section == "playlists" -> it.kind == ContentKind.PLAYLIST
            context.section in setOf("posts", "community") -> it.kind == ContentKind.POST
            else -> true
        }
    }.distinctBy { it.id }
    val next = if (reel) cursor(response["continuationEndpoint"], context, endpoint) else pageCursor(raw, context, endpoint)
    val page = Page(matching, next)
    if (continuation) return page
    return when (context.kind) {
        ContextKind.HOME -> {
            val sections = homeSections(response)
            page.copy(sections = sections, defaultSection = sections.firstOrNull()?.id)
        }
        ContextKind.CHANNEL -> channelPage(response, context, page, tabs, chosen)
        ContextKind.WATCH -> watchPage(watch, context, page)
        else -> page
    }
}

// Only publish actions the HOME response can actually resolve.
data class PersonalNotice(val key:String, val text:String, val time:String, val avatar:String,
                          val comment:Boolean, val mention:Boolean)

internal fun personalNotices(response:JsonObject):List<PersonalNotice> {
    if (response.at("responseContext","mainAppWebResponseContext").field("loggedOut") == "true")
        throw ProviderFailure("Войдите на YouTube")
    val actions = response["actions"] as? JsonArray ?: throw ProviderFailure("Неизвестный формат уведомлений")
    return actions.objects().mapNotNull { item ->
        val notice = item["notificationRenderer"] ?: return@mapNotNull null
        val text = notice.at("shortMessage").label().trim().ifEmpty { return@mapNotNull null }
        val time = notice.at("sentTimeText").label()
        val endpoint = notice.at("navigationEndpoint")
        val url = endpoint.at("commandMetadata","webCommandMetadata").field("url").orEmpty()
        val type = notice.field("notificationType").orEmpty().uppercase()
        // Many inbox items only expose a localized sentence and a comment deep link.
        val sentence = text.substringBefore(": ").lowercase()
        val mention = "MENTION" in type || "упомянул" in sentence || "mentioned you" in sentence
        val comment = "COMMENT" in type || "REPLY" in type || "?lc=" in url || "&lc=" in url ||
            endpoint.objects().any { "commentId" in it || "linkedCommentId" in it } ||
            "комментар" in sentence || "ответил" in sentence || " comment" in sentence ||
            "replied" in sentence || "your reply" in sentence
        if (!mention && !comment) return@mapNotNull null
        PersonalNotice(notice.field("notificationId")?.takeIf { it.isNotBlank() } ?: "$text/$time",
            text,time,notice.at("thumbnail").image().orEmpty(),comment,mention)
    }.distinctBy { it.key }.toList().snapshotList()
}

private fun homeSections(contents: JsonElement?): List<Section> {
    val bar = contents.objects().firstNotNullOfOrNull { it["feedFilterChipBarRenderer"] ?: it["chipCloudRenderer"] }
        ?: return emptyList()
    val chips = (bar.at("contents") ?: bar.at("chips")).array().mapNotNull {
        it.at("chipCloudChipRenderer") ?: it.at("chipViewModel")
    }
    val selected = chips.firstOrNull { it.field("isSelected") == "true" }
    val home = RequestContext(ContextKind.HOME)
    val all = Section("all", selected.at("text").label().ifBlank { "Все" }, home)
    val sections = chips.mapNotNull { chip ->
        if (chip == selected) return@mapNotNull null
        val label = (chip.at("text") ?: chip.at("title")).label().trim().takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val action = chip.at("navigationEndpoint") ?: chip.at("tapCommand","innertubeCommand")
            ?: chip.at("rendererContext","commandContext","onTap","innertubeCommand")
        val actions = listOfNotNull(action) + action.at("commandExecutorCommand","commands").array()
        val browse = actions.firstNotNullOfOrNull { it.at("browseEndpoint") }
        val params = browse.field("params")?.takeIf { browse.field("browseId") == "FEwhat_to_watch" && it.isNotBlank() }
        val token = actions.firstNotNullOfOrNull {
            cursor(it, home, Endpoint.BROWSE)?.takeIf { value -> value.endpoint == Endpoint.BROWSE }?.value
        }
        if (params == null && token == null) return@mapNotNull null
        val key = "topic:$label"
        Section(key, label, RequestContext(ContextKind.HOME_TAB, section = key, params = params, initialToken = token))
    }.distinctBy { it.id }
    return if (sections.isEmpty()) emptyList() else listOf(all) + sections
}

private fun channelPage(response: JsonObject, context: RequestContext, page: Page, tabs: JsonElement?, selected: JsonElement?): Page {
    val metadata = response.at("metadata", "channelMetadataRenderer")
    val id = requireNotNull(context.channelId)
    val actual = metadata.field("externalId")
    if (actual != null && actual != id) throw ProviderFailure("Получены данные другого канала")
    val header = response.at("header")
    val legacy = header.at("c4TabbedHeaderRenderer")
    val modern = header.at("pageHeaderRenderer","content","pageHeaderViewModel")
    val parts = modern.at("metadata","contentMetadataViewModel","metadataRows").array()
        .flatMap { it.at("metadataParts").array() }.map { it.at("text").label() }.filter(String::isNotBlank)
    val channel = Channel(id, (metadata.at("title") ?: legacy.at("title") ?: modern.at("title","dynamicTextViewModel","text")).label(),
        metadata.at("avatar").image() ?: header.at("pageHeaderRenderer", "content", "pageHeaderViewModel", "image",
            "decoratedAvatarViewModel", "avatar", "avatarViewModel", "image").image() ?: legacy.at("avatar").image(),
        metadata.field("description"),
        banner = modern.at("banner","imageBannerViewModel","image").image() ?: legacy.at("banner").image(),
        handle = legacy.at("channelHandleText").label().ifBlank { parts.firstOrNull { it.startsWith("@") }.orEmpty() },
        stats = (listOf(legacy.at("subscriberCountText").label(),legacy.at("videosCountText").label())
            .filter(String::isNotBlank).ifEmpty { parts.filterNot { it.startsWith("@") } }).joinToString(" · "))
    val sections = tabs.array().mapNotNull { entry ->
        val tab = entry.at("tabRenderer")
        val title = tab.field("title") ?: return@mapNotNull null
        val action = tab.at("endpoint")
        val browse = action.at("browseEndpoint") ?: return@mapNotNull null
        val slug = action.at("commandMetadata", "webCommandMetadata").field("url")?.substringBefore('?')?.substringAfterLast('/')
        val key = when (slug) {
            "home", "featured" -> "home"
            "videos", "shorts", "streams", "playlists", "posts", "community", "shows", "podcasts", "releases", "courses" -> slug
            else -> title.lowercase()
        }
        val request = if (tab == selected) context else RequestContext(ContextKind.CHANNEL_TAB,
            channelId = id, section = key, params = browse.field("params"))
        if (tab != selected && request.params.isNullOrBlank()) return@mapNotNull null
        Section(key, title, request)
    }.distinctBy { it.id }
    return page.copy(channel = channel, sections = sections, defaultSection = sections.firstOrNull { it.request == context }?.id)
}

private fun watchPage(watch: JsonElement?, context: RequestContext, page: Page): Page {
    val autoplay = watch.at("autoplay", "autoplay")
    val sets = autoplay.at("sets").array()
    val set = sets.firstOrNull { it.field("mode") == "NORMAL" } ?: sets.firstOrNull()
    fun target(endpoint: JsonElement?): ContentRow? {
        val action = endpoint.at("watchEndpoint")
        val id = action.field("videoId")?.takeIf(videoId::matches) ?: return null
        return ContentRow(id, ContentKind.VIDEO, occurrence = action.occurrence())
    }
    val links = PlaybackLinks(target(set.oneOf("autoplayVideo", "nextButtonVideo")), target(set.at("previousButtonVideo")),
        autoplay.field("countDownSecs")?.toIntOrNull()?.coerceAtLeast(0))
    val primary = watch.at("results", "results", "contents").array()
    val info = primary.firstNotNullOfOrNull { it.at("videoPrimaryInfoRenderer") }
    val secondary = primary.firstNotNullOfOrNull { it.at("videoSecondaryInfoRenderer") }
    val owner = secondary.at("owner", "videoOwnerRenderer")
    val description = secondary.at("attributedDescription").label().ifBlank { secondary.at("description").label() }
    val current = if (info == null && owner == null) null else ContentRow(requireNotNull(context.contentId), ContentKind.VIDEO,
        info.at("title").label(), owner.at("navigationEndpoint", "browseEndpoint").field("browseId") ?: owner.at("title").authorId(),
        owner.at("title").label(), channelAvatar = owner.at("thumbnail").image(),
        likes = info.at("videoActions").objects().firstNotNullOfOrNull { obj ->
            val button = obj.at("likeButtonViewModel")
            button.field("likeCount")?.toLongOrNull()?.takeIf { it >= 0 }
        },
        text = description, countText = info.at("viewCount", "videoViewCountRenderer", "viewCount").label(),
        live = info.at("viewCount","videoViewCountRenderer","isLive").string()=="true" ||
            watch.at("conversationBar","liveChatRenderer").let { it != null && it.at("isReplay").string()!="true" },
        published = info.at("dateText").label())
    val section = primary.mapNotNull { it.at("itemSectionRenderer") }
        .firstOrNull { it.field("sectionIdentifier") == "comment-item-section" }
    val token = section.at("contents").array().firstNotNullOfOrNull {
        cursor(it.at("continuationItemRenderer", "continuationEndpoint"), context, Endpoint.NEXT)
    }
    val comments = token?.let { Comments(RequestContext(ContextKind.COMMENTS, contentId = context.contentId,
        initialToken = it.value, endpoint = it.endpoint), commentCount(section.at("header", "commentsHeaderRenderer"))) }
    return page.copy(current = current, playback = links, comments = comments)
}

internal fun shortSeed(response: JsonObject, context: RequestContext): Page {
    val first = reelRow(response.at("replacementEndpoint", "reelWatchEndpoint"), response.at("playerResponse", "videoDetails"))
        ?.takeIf { videoId.matches(it.id) } ?: throw ProviderFailure("YouTube не предоставил первый Short")
    return Page(listOf(first), response.field("sequenceContinuation")?.takeIf { it.isNotBlank() }
        ?.let { Cursor(context, it, Endpoint.REEL_SEQUENCE) })
}
