package liquidsnake.ios

import liquidsnake.*
import kotlinx.coroutines.*
import kotlin.coroutines.EmptyCoroutineContext

interface NativeSurface {
    fun backgroundReady(): Boolean = false
    fun remoteControls(): Boolean = false
    fun present(token: Int, video: String, listId: String, index: Int, seconds: Double, paused: Boolean)
    fun send(operation: String, seconds: Double)
    fun clear()
    fun sessionReady(token: Int, generation: Long, shortClip: Boolean, streams: AppleStreams)
}

interface PlaybackSurface : NativeSurface {
    fun configureMode(mode: String)
    fun supportsPip(): Boolean
    fun pipActive(): Boolean
    fun startPip(): Boolean
    fun tune(option: String, value: String): Boolean
}

// The caller stops waiting at the deadline even if a synchronous parser is still
// returning on Default. The host owns and cancels the task, never a global scope.
internal suspend fun <T : Any> CoroutineScope.playbackStep(
    timeout: Long, reason: String, block: suspend () -> T
): T {
    val task = async(currentCoroutineContext()[TraceLink] ?: EmptyCoroutineContext, start=CoroutineStart.LAZY) { block() }
    return try {
        withTimeoutOrNull(timeout) { task.await() } ?: throw PlaybackTimeout(reason)
    } finally { task.cancel() }
}

internal class NativePlayerAdapter(private val surface: NativeSurface,
                         private val scope: CoroutineScope,
                         private val playlists:(()->YouTubeSource)? = null) : PlayerAdapter, PlayerControls, PlaylistNavigator {
    override val supportsPlaylistStart get() = playlists != null
    override suspend fun playlistStart(id:String) = scope.playbackStep(15000,"Нет ответа от плейлиста") {
        requireNotNull(playlists).invoke().playlistStart(id)
    }
    private var window:PlaylistWindow? = null
    override val playlistPage get() = window?.takeIf { it.position == frame?.playlist }
    private var resolving:Deferred<PlaylistWindow>? = null
    private suspend fun resolve(item:PlaylistLaunch, link:TraceLink?):PlaylistWindow {
        val source = playlists?.invoke() ?: throw PlayerFailure("Плейлисты недоступны")
        val task = scope.async(link ?: EmptyCoroutineContext, start=CoroutineStart.LAZY) { source.playlist(item) }
        resolving = task
        try {
            val result = withTimeoutOrNull(15000) { task.await() }
                ?: throw PlaybackTimeout("Нет ответа от плейлиста")
            val pos = result.position
            if (pos.id != item.id || pos.index != item.index || pos.index !in 0 until pos.length)
                throw PlaylistFailure(4)
            return result
        } finally {
            task.cancel()
            if (resolving === task) resolving = null
        }
    }
    private val native get() = surface as? PlaybackSurface
    override val available get() = native != null
    override var menu = PlayerMenu()
        private set
    override fun preferOriginal(enabled: Boolean) { native?.tune("ORIGINAL_AUDIO",enabled.toString()) }
    override fun setMode(mode: BackgroundMode) { native?.configureMode(mode.name) }
    override fun applyPlayback(action: String, value: String) = native?.tune(action, value) == true
    override val supportsSystemPip get() = native?.supportsPip() == true
    override val systemPipActive get() = native?.pipActive() == true
    override fun requestSystemPip() = native?.startPip() == true
    internal fun options(token: Int, next: PlayerMenu) {
        if (generation(token) == null || menu == next) return
        menu = next
        frame?.let(::publish)
    }
    private var backgroundLoad = false
    override val canStartInBackground get() = available && frame != null && surface.backgroundReady()
    override val capabilities get() = PlayerCapabilities(video = true, playlist = supportsPlaylistStart,
        background = surface.backgroundReady() && (foreground || continuing != null || remoteResumeAvailable() || available && frame != null))
    private fun remoteResumeAvailable() = frame?.state == PlaybackState.PAUSED && surface.remoteControls()
    private val observers = mutableSetOf<(PlayerFrame) -> Unit>()
    private var serial = 0
    private var request: PlayerRequest? = null
    private var frame: PlayerFrame? = null
    private var loading: CompletableDeferred<PlayerFrame>? = null
    private var released = false
    private var continuing: PlayerFrame? = null
    private var pauseRequested = false
    private var confirmedPlayback = false
    var foreground = true
        set(value) {
            if (value == field) return
            field = value
            if (value) backgroundLoad = false
            // A permission to continue belongs to one already playing item, never to its successor.
            continuing = frame?.takeIf {
                !value && !pauseRequested && confirmedPlayback &&
                    (it.state == PlaybackState.PLAYING || it.state == PlaybackState.BUFFERING) &&
                    loading == null && surface.backgroundReady()
            }
        }

    override fun observe(listener: (PlayerFrame) -> Unit): () -> Unit {
        observers.add(listener)
        return { observers.remove(listener) }
    }
    internal fun presenting(key: String) = request?.contentId == key
    internal fun trace(token: Int) = request?.trace?.takeIf { generation(token) != null }
    internal fun generation(token: Int): Long? = request?.generation?.takeIf { token == serial && !released }
    internal fun nativeFailure(token: Int, reason: String, domain:FailureDomain = FailureDomain.OTHER) {
        if (generation(token) == null) return
        trace(token)?.let { link ->
            link.journal.emit(Address.MEDIA,Stage.LOAD,ResultKind.FAILED,link.context,
                generation=link.generation,notify=loading == null,data=Measurement(domain=domain))
        }
        loading?.completeExceptionally(PlayerFailure(reason))
        if (token == serial) frame?.let { publish(it.copy(state = PlaybackState.ERROR)) }
    }
    override fun snapshot() = frame

    override suspend fun load(request: PlayerRequest): PlayerFrame = start(request,null)

    private suspend fun start(request:PlayerRequest, prepared:PlaylistWindow?):PlayerFrame {
        check(!released)
        val successor = !foreground && canStartInBackground
        stop()
        backgroundLoad = successor
        val ticket = serial
        this.request = request
        val pending = CompletableDeferred<PlayerFrame>()
        loading = pending
        try {
            if (request.playlist != null) {
                val result = prepared ?: resolve(request.playlist,request.trace)
                if (ticket != serial || released) throw CancellationException("Playlist replaced")
                window = result
            }
            surface.present(ticket, request.contentId, request.playlist?.id.orEmpty(),
                request.playlist?.index ?: 0, request.position / 1000.0, request.paused)
            return withTimeoutOrNull(25000) { pending.await() }
                ?: throw PlaybackTimeout("Превышено время ожидания первого кадра")
        } catch (e: Exception) {
            if (ticket == serial && e !is CancellationException &&
                (request.playlist != null && window == null || e is PlaybackTimeout)) {
                request.trace?.emit(Address.MEDIA,Stage.LOAD,ResultKind.FAILED,e.playlistMeasurement())
            }
            if (ticket == serial) stop()
            if (e is ProviderFailure) throw PlayerFailure(e.message ?: "Плейлист недоступен")
            throw e
        } finally {
            if (loading === pending) loading = null
        }
    }

    fun update(token: Int, video: String, code: Int, time: Double, duration: Double, index: Int) {
        if (token != serial || released) return
        val r = request ?: return
        val nativePosition = window?.position
        if (video != r.contentId || r.playlist != null && nativePosition?.index != index) return
        if (!foreground && code >= 0) {
            val allowed = continuing
            val same = allowed != null && allowed.contentId == video &&
                (allowed.playlist == null || allowed.playlist.index == index)
            val starting = backgroundLoad && video == r.contentId && loading != null
            if (code == 1 && ((!same && !starting) || !surface.backgroundReady())) {
                pause()
                loading?.completeExceptionally(PlayerFailure("Not visible"))
                return
            }
            val current = frame
            if (current != null && (video != current.contentId ||
                    (current.playlist != null && current.playlist.index != index))) return
        }
        if (video.isBlank() || !time.isFinite() || !duration.isFinite()) return
        val state = when (code) {
            0 -> PlaybackState.ENDED
            1 -> PlaybackState.PLAYING
            2, 5 -> PlaybackState.PAUSED
            3 -> PlaybackState.BUFFERING
            else -> return
        }
        val playlist = nativePosition
        if (frame == null && (video != r.contentId || playlist?.index != r.playlist?.index ||
                state != (if (r.paused) PlaybackState.PAUSED else PlaybackState.PLAYING))) return
        val next = PlayerFrame(r.generation, video, state, (time * 1000).toLong().coerceAtLeast(0),
            (duration * 1000).toLong().coerceAtLeast(0), playlist)
        if (backgroundLoad && state == PlaybackState.PLAYING) {
            continuing = next
            backgroundLoad = false
        }
        val start = loading
        publish(next)
        if (serial == token) start?.complete(next)
    }
    private fun publish(next: PlayerFrame) {
        val previous = frame
        confirmedPlayback = when (next.state) {
            PlaybackState.PLAYING -> true
            PlaybackState.BUFFERING -> confirmedPlayback && previous?.contentId == next.contentId &&
                previous.playlist?.index == next.playlist?.index
            else -> false
        }
        if (!confirmedPlayback) continuing = null
        frame = next
        observers.toList().forEach { it(next) }
    }
    override suspend fun advance(action: Action): PlayerFrame {
        val list = frame?.playlist ?: throw PlayerFailure("Нет плейлиста")
        if (action !in listOf(Action.NEXT, Action.PREVIOUS)) throw PlayerFailure("Переход недоступен")
        return choose(list.index + if (action == Action.NEXT) 1 else -1)
    }
    override suspend fun choose(index:Int):PlayerFrame {
        if (resolving != null || loading != null) throw PlayerFailure("Переход уже выполняется")
        val owner = request ?: throw PlayerFailure("Нет запуска")
        val page = playlistPage ?: throw PlayerFailure("Нет плейлиста")
        val entry = page.entries.singleOrNull { it.index == index && index != page.position.index }
            ?: throw PlayerFailure("YouTube не предоставил позицию")
        val item = PlaylistLaunch(page.position.id,entry.video,index,entry.params)
        val link = currentCoroutineContext()[TraceLink]
        val step = resolve(item,link)
        if (request !== owner || playlistPage !== page || !foreground && !canStartInBackground)
            throw PlayerFailure("Плейлист закрыт")
        val next = PlayerRequest(owner.generation,entry.video,0,false,item).also { it.trace = link }
        return start(next,step)
    }
    override fun pause() {
        continuing = null
        pauseRequested = true
        confirmedPlayback = false
        surface.send("pause", 0.0)
    }
    override fun resume() {
        if (!foreground) {
            if (!surface.backgroundReady() || !(remoteResumeAvailable() || available && frame?.state == PlaybackState.ENDED)) return
            continuing = frame
        }
        pauseRequested = false
        surface.send("play", 0.0)
    }
    override fun seek(position: Long) {
        if (released || request == null || frame == null) return
        surface.send("seek", position / 1000.0)
    }
    override fun cancelLoad(generation: Long) { if (request?.generation == generation) stop() }
    override fun stop() {
        resolving?.cancel()
        resolving = null
        window = null
        request?.trace?.emit(Address.MEDIA,Stage.RELEASE,ResultKind.OK)
        serial++
        menu = PlayerMenu()
        backgroundLoad = false
        continuing = null
        pauseRequested = false
        request = null
        confirmedPlayback = false
        frame = null
        loading?.cancel()
        loading = null
        surface.clear()
    }
    override fun release() {
        released = true
        observers.clear()
        stop()
    }
}
