package liquidsnake.ios

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import liquidsnake.*

interface AppleServices {
    fun read(key: String): String?
    fun save(key: String, value: String)
    fun fetch(ticket: Int, url: String, headers: Map<String, String>, body: String?)
    fun cancel(ticket: Int)
}

interface AppleDisplay {
    fun display(page: ApplePage)
    fun progress(seconds: Double)
    fun report(message: String)
}

class AppleItem internal constructor(internal val command: Command, settings: SettingsSnapshot) {
    val action = command.offer.action.name
    val group = command.offer.group.name
    val target = command.offer.contentId.orEmpty()
    val checked = (settings[command] as? Input.Toggle)?.enabled == true
}

class AppleCard internal constructor(row: ContentRow) {
    val key = row.id
    val kind = row.kind.name
    val title = row.title
    val author = row.channelName.ifBlank { row.author }
    val channelKey = row.channelId.orEmpty()
    val imageURL = row.thumbnail ?: row.images.firstOrNull().orEmpty()
    val avatarURL = row.channelAvatar.orEmpty()
    val subtitle = listOf(row.countText, row.published).filter(String::isNotBlank).joinToString(" · ")
    val bodyText = row.text
}

class AppleSection internal constructor(section: Section, selectedId: String?) {
    val key = section.id
    val title = section.label
    val selected = section.id == selectedId
}

/** Presentation snapshot. Each action keeps the exact command issued by CONTROL. */
class ApplePage internal constructor(nav: ControlSnapshot, feed: FeedView, media: MediaView,
                                     search: SearchView, settings: SettingsSnapshot) {
    val items = nav.commands.map { AppleItem(it, settings) }
    val root = nav.navigation.root
    val context = nav.navigation.context
    val atRoot = nav.navigation.atRoot
    val modal = nav.navigation.modal != null
    val scopeKey = nav.navigation.scope.toString()
    val pathKeys = nav.navigation.path.map { it.scope.toString() }
    val depth = nav.navigation.path.size
    val commentOwner = feed.comments?.request?.contentId.orEmpty()
    val query = search.query
    val fromLastVideo = feed.collection?.fromLastVideo == true
    val rows = feed.collection?.rows.orEmpty().map(::AppleCard)
    val sections = feed.collection?.menus.orEmpty().flatMap { menu ->
        menu.sections.map { AppleSection(it, menu.selected) }
    }
    val channelName = feed.collection?.channel?.name.orEmpty()
    val channelImage = feed.collection?.channel?.avatar.orEmpty()
    val channelText = feed.collection?.channel?.description.orEmpty()
    // A cached feed may still belong to the outgoing route. Only CONTROL opens the viewer.
    val shorts = context == "SHORT_VIEW" || context == "SHORTS"
    val current = feed.current?.let(::AppleCard) ?: feed.shortsIndex?.let { rows.getOrNull(it) }
    val viewedKey = if (context == "WATCH" || shorts) current?.key.orEmpty() else ""
    val detailsLoading = if (shorts) feed.shortDetailsLoading else feed.collection?.state == LoadState.LOADING
    val commentsOpen = commentOwner.isNotEmpty() && commentOwner == viewedKey
    val comments = if (commentsOpen) feed.comments?.rows.orEmpty().map(::AppleCard) else emptyList()
    val commentsLoading = feed.comments?.state == LoadState.LOADING
    val commentsError = feed.comments?.error.orEmpty()
    val canMinimize = media.config.pip && (media.pendingVideo || media.active?.kind == PlayKind.VIDEO)
    val shortDescription = feed.shortDescription
    val commentCount = feed.commentsCount?.toString().orEmpty()
    val loading = feed.collection?.state == LoadState.LOADING ||
        (context == "HOME" && (feed.collection == null || feed.collection.state == LoadState.IDLE)) ||
        (context == "SEARCH" && search.pending != null)
    val message = media.error ?: search.error?.takeIf { context == "SEARCH" } ?: feed.collection?.error.orEmpty()
    val duration = (media.active?.duration ?: 0L) / 1000.0
    val playingShort = media.active?.kind == PlayKind.SHORT
    val activeKey = media.active?.contentId.orEmpty()
    val playing = media.active?.state == PlaybackState.PLAYING
    val paused = media.active?.state == PlaybackState.PAUSED
    val sessionKey = media.active?.sessionId?.toString().orEmpty()
    val elapsed = (media.active?.position ?: 0L) / 1000.0
    val pendingKey = media.pendingId.orEmpty()
    val shareURL = viewedKey.takeIf { it.matches(Regex("[a-zA-Z0-9_-]{11}")) }
        ?.let { if (shorts) "https://www.youtube.com/shorts/$it" else "https://www.youtube.com/watch?v=$it" }.orEmpty()
    internal val upNext = when {
        shorts && viewedKey.isNotEmpty() && viewedKey == pendingKey.ifEmpty { activeKey } ->
            feed.shortsIndex?.let { rows.getOrNull(it + 1) }?.takeIf { it.kind == "SHORT" && it.key != viewedKey }
        !shorts && activeKey.isEmpty() && pendingKey.isEmpty() -> feed.shortPreview?.let(::AppleCard)
        else -> null
    }
    val buffering = media.active?.state == PlaybackState.BUFFERING || media.pendingId != null
}

interface Mount {
    fun attach(container: Any)
    fun detach(container: Any)
}

class AppleScreen internal constructor(
    private val surface: PlayerSurface<Any>,
    private val submit: (AppleItem, String, Double) -> Unit
) {
    fun attach(container: Any) = surface.attach(container)
    fun detach(container: Any) = surface.detach(container)
    fun activate(item: AppleItem, text: String, seconds: Double) = submit(item, text, seconds)
}

class AppleHost(private val services: AppleServices, private val surface: WebSurface,
                mount: Mount, private val display: AppleDisplay) {
    val screen = AppleScreen(PlayerSurface(mount::attach, mount::detach), ::activate)
    private val player = WebPlayer(surface)
    private var sessionRequest: Job? = null
    fun cancelSession() {
        sessionRequest?.cancel()
        sessionRequest = null
    }
    fun requestSession(token: Int, video: String) {
        val native = surface as? NativeSurface ?: return
        val generation = player.generation(token) ?: return
        if (!player.presenting(video)) return
        cancelSession()
        val short = app?.ui?.navigation?.value?.navigation?.context in listOf("SHORTS", "SHORT_VIEW")
        if (!Regex("[A-Za-z0-9_-]{11}").matches(video)) {
            player.nativeFailure(token, "SABR: invalid contentId")
            return
        }
        sessionRequest = scope.launch {
            val reply = try {
                network.request("https://www.youtube.com/watch?v=$video", mapOf("Accept" to "text/html"))
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { HttpsReply(503, "") }
            if (isActive && player.generation(token) == generation)
                native.sessionReady(token, generation, short, reply.status, reply.body)
        }
    }
    fun playbackFailure(token: Int, reason: String) {
        player.nativeFailure(token, reason)
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var app: Application? = null
    private var visibility: ((Boolean) -> Unit)? = null
    private var visible = true
    private var nextClip: AppleCard? = null
    private fun stage() {
        val next = nextClip.takeIf { visible }
        surface.prepare(next?.key.orEmpty(), next?.imageURL.orEmpty())
    }
    private var counter = 0
    private val requests = mutableMapOf<Int, CompletableDeferred<HttpsReply>>()
    private val network = object : NetworkTransport {
        override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply =
            withContext(Dispatchers.Main.immediate) {
                val id = ++counter
                val wait = CompletableDeferred<HttpsReply>()
                requests[id] = wait
                try {
                    services.fetch(id, url, headers, body)
                    wait.await()
                } finally {
                    requests.remove(id)
                    services.cancel(id)
                }
            }
    }
    private val storage = object : Storage {
        override suspend fun read(key: String) = services.read(key)
        override suspend fun write(key: String, value: String) = services.save(key, value)
    }
    private val lifecycle = object : LifecycleSource {
        override fun subscribe(listener: (Boolean) -> Unit): () -> Unit {
            visibility = listener
            listener(visible)
            return { visibility = null }
        }
    }
    fun reply(ticket: Int, status: Int, text: String) {
        requests[ticket]?.complete(HttpsReply(status, text))
    }
    fun leavingForeground() = player.leavingForeground()
    fun cancelHandoff() = player.cancelHandoff()
    fun foreground(active: Boolean) {
        player.foreground = active
        visible = active
        if (!active || nextClip != null) stage()
        visibility?.invoke(active)
    }
    fun receive(token: Int, video: String, code: Int, time: Double, duration: Double, index: Int, length: Int) {
        player.update(token, video, code, time, duration, index, length)

    }
    fun start() {
        scope.launch {
            try {
                val instance = Application.create(Dispatchers.Main.immediate, storage, network, player, lifecycle,
                    rememberLastVideo = true, preloadShorts = surface !is NativeSurface)
                app = instance
                val ui = instance.ui
                launch { ui.positions.collect { display.progress(it.milliseconds / 1000.0) } }
                combine(ui.navigation, ui.collections, ui.playback, ui.query, ui.settings, ::ApplePage)
                    .collect { page ->
                        // Keep a primed seed through navigation. Move on to its neighbour only
                        // once present() has taken ownership, even if PLAYING has not arrived.
                        if (surface !is NativeSurface && (!page.shorts || player.presenting(page.viewedKey) || page.message.isNotEmpty())) {
                            val next = page.upNext
                            if (next?.key != nextClip?.key) {
                                nextClip = next
                                stage()
                            }
                        }
                        display.display(page)
                    }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { display.report("Не удалось запустить ядро") }
        }
    }
    private fun activate(item: AppleItem, text: String, seconds: Double) {
        val ui = app?.ui ?: return
        val input = when (item.command.offer.action) {
            Action.QUERY -> Input.Text(text)
            Action.SEEK -> Input.Position((seconds * 1000).toLong())
            Action.AUTOPLAY -> Input.Toggle(!ui.playback.value.config.autoplay)
            Action.PIP_ENABLED -> Input.Toggle(!ui.playback.value.config.pip)
            else -> null
        }
        scope.launch {
            try {
                val result = ui.activate(item.command, input)
                if (result is Rejected && !result.cancelled && item.action != "CHANNEL_INFO") display.report(result.reason)
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { display.report("Не удалось выполнить команду") }
        }
    }
    internal suspend fun awaitClosed() = scope.coroutineContext.job.join()

    fun close() {
        cancelSession()
        nextClip = null
        stage()
        scope.launch {
            try { app?.close() } finally {
                app = null
                scope.cancel()
            }
        }
    }
}
