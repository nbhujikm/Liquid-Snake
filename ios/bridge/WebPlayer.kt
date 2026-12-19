package liquidsnake.ios

import liquidsnake.*
import kotlinx.coroutines.*

interface WebSurface {
    fun prepare(video: String, image: String) {}
    fun present(token: Int, video: String, listId: String, index: Int, seconds: Double, paused: Boolean)
    fun send(operation: String, seconds: Double)
    fun clear()
}

internal class WebPlayer(private val surface: WebSurface) : PlayerAdapter {
    override val capabilities = PlayerCapabilities(video = true, playlist = true)
    private val observers = mutableSetOf<(PlayerFrame) -> Unit>()
    private var serial = 0
    private var request: PlayerRequest? = null
    private var frame: PlayerFrame? = null
    private var loading: CompletableDeferred<PlayerFrame>? = null
    private var moving: CompletableDeferred<PlayerFrame>? = null
    private var target = -1
    private var released = false
    var foreground = true

    override fun observe(listener: (PlayerFrame) -> Unit): () -> Unit {
        observers.add(listener)
        return { observers.remove(listener) }
    }
    override fun snapshot() = frame

    override suspend fun load(request: PlayerRequest): PlayerFrame {
        check(!released)
        stop()
        val ticket = serial
        this.request = request
        val pending = CompletableDeferred<PlayerFrame>()
        loading = pending
        try {
            surface.present(ticket, request.contentId, request.playlist?.id.orEmpty(),
                request.playlist?.index ?: 0, request.position / 1000.0, request.paused)
            return withTimeoutOrNull(25000) { pending.await() }
                ?: throw PlayerFailure("YouTube не подтвердил запуск")
        } catch (e: Exception) {
            if (ticket == serial) stop()
            throw e
        } finally {
            if (loading === pending) loading = null
        }
    }

    fun update(token: Int, video: String, code: Int, time: Double, duration: Double, index: Int, length: Int) {
        if (token != serial || released) return
        val r = request ?: return
        if (!foreground && code == 1) {
            pause()
            loading?.completeExceptionally(PlayerFailure("Not visible"))
            return
        }
        if (code < -1) {
            val failure = PlayerFailure("Ошибка YouTube " + -code)
            loading?.completeExceptionally(failure)
            moving?.completeExceptionally(failure)
            frame?.let { publish(it.copy(state = PlaybackState.ERROR)) }
            return
        }
        if (video.isBlank() || !time.isFinite() || !duration.isFinite()) return
        val state = when (code) {
            0 -> PlaybackState.ENDED
            1 -> PlaybackState.PLAYING
            2, 5 -> PlaybackState.PAUSED
            3 -> PlaybackState.BUFFERING
            else -> return
        }
        val playlist = r.playlist?.let {
            if (index !in 0 until length) return
            PlaylistPosition(it.id, index, length)
        }
        if (playlist == null && r.contentId != video) return
        if (frame == null && (video != r.contentId || playlist?.index != r.playlist?.index ||
                state != (if (r.paused) PlaybackState.PAUSED else PlaybackState.PLAYING))) return
        if (moving != null && (index != target || state != PlaybackState.PLAYING)) return
        val next = PlayerFrame(r.generation, video, state, (time * 1000).toLong().coerceAtLeast(0),
            (duration * 1000).toLong().coerceAtLeast(0), playlist)
        val start = loading
        val transition = moving
        publish(next)
        if (serial == token) {
            start?.complete(next)
            transition?.complete(next)
        }
    }
    private fun publish(next: PlayerFrame) {
        frame = next
        observers.toList().forEach { it(next) }
    }
    override suspend fun advance(action: Action): PlayerFrame {
        val list = frame?.playlist ?: throw PlayerFailure("Нет плейлиста")
        if (moving != null || action !in listOf(Action.NEXT, Action.PREVIOUS)) throw PlayerFailure("Переход недоступен")
        target = list.index + if (action == Action.NEXT) 1 else -1
        if (target !in 0 until list.length) throw PlayerFailure("Граница плейлиста")
        val wait = CompletableDeferred<PlayerFrame>()
        moving = wait
        try {
            surface.send(if (action == Action.NEXT) "next" else "previous", 0.0)
            return withTimeoutOrNull(15000) { wait.await() } ?: throw PlayerFailure("Нет подтверждения перехода")
        } finally {
            if (moving === wait) moving = null
        }
    }
    override fun pause() = surface.send("pause", 0.0)
    override fun resume() = surface.send("play", 0.0)
    override fun seek(position: Long) = surface.send("seek", position / 1000.0)
    override fun cancelLoad(generation: Long) { if (request?.generation == generation) stop() }
    override fun stop() {
        serial++
        request = null
        frame = null
        loading?.cancel()
        moving?.cancel()
        loading = null
        moving = null
        surface.clear()
    }
    override fun release() {
        released = true
        observers.clear()
        stop()
    }
}
