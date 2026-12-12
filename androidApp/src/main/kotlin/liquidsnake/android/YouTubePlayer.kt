package liquidsnake.android

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.view.ViewGroup
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import liquidsnake.Action
import liquidsnake.PlaybackState
import liquidsnake.PlayerAdapter
import liquidsnake.PlayerCapabilities
import liquidsnake.PlayerFailure
import liquidsnake.PlayerFrame
import liquidsnake.PlayerRequest
import liquidsnake.PlaylistPosition
import org.json.JSONObject

internal class YouTubePlayer(private val context: Context) : PlayerAdapter {
    private val origin = "https://${context.packageName.lowercase()}"
    private val viewContext = MutableContextWrapper(context)
    private var web: WebView? = null
    private var host: FrameLayout? = null
    private var active: PlayerRequest? = null
    private var loadCompletion: CompletableDeferred<PlayerFrame>? = null
    private var frame: PlayerFrame? = null
    private var transition: Transition? = null
    private var muted = true
    private val observers = linkedSetOf<(PlayerFrame) -> Unit>()
    private val template by lazy { context.assets.open("youtube-player.html").bufferedReader().use { it.readText() } }

    private class Transition(val expectedIndex: Int) {
        val result = CompletableDeferred<PlayerFrame>()
    }

    override val capabilities = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER).let {
        PlayerCapabilities(video = it, playlist = it)
    }

    fun attachSurface(surface: FrameLayout) {
        host = surface
        viewContext.baseContext = surface.context
        web?.let { attach(it, surface) }
    }

    fun detachSurface(surface: FrameLayout) {
        if (host !== surface) return
        web?.let { surface.removeView(it) }
        host = null
        viewContext.baseContext = context
    }

    private fun attach(view: WebView, surface: FrameLayout) {
        if (view.parent === surface) return
        (view.parent as? ViewGroup)?.removeView(view)
        surface.addView(view, FrameLayout.LayoutParams(-1, -1))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView = WebView(viewContext).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.isForMainFrame

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && web === view) failed("Документ плеера YouTube недоступен")
            }
        }
        WebViewCompat.addWebMessageListener(this, "LiquidSnakePlayer", setOf(origin)) { source, message, _, main, _ ->
            if (main && web === source) message.data?.let(::receive)
        }
        host?.let { attach(this, it) }
    }

    override fun observe(listener: (PlayerFrame) -> Unit): () -> Unit {
        observers += listener
        return { observers.remove(listener) }
    }

    override fun snapshot(): PlayerFrame? = frame

    override suspend fun load(request: PlayerRequest): PlayerFrame {
        if (!capabilities.video) throw PlayerFailure("Версия Android WebView не поддерживает плеер")
        stop()
        val completion = CompletableDeferred<PlayerFrame>()
        active = request
        loadCompletion = completion
        try {
            val params = JSONObject()
                .put("generation", request.generation)
                .put("video", request.contentId)
                .put("position", request.position / 1_000.0)
                .put("paused", request.paused)
                .put("muted", muted)
                .put("playlist", request.playlist?.id ?: JSONObject.NULL)
                .put("index", request.playlist?.index ?: 0)
            val document = template.replace("__PLAYER_REQUEST__", params.toString().replace("<", "\\u003c"))
            val view = createWebView()
            web = view
            view.loadDataWithBaseURL("$origin/", document, "text/html", "UTF-8", null)
            return withTimeoutOrNull(30_000) { completion.await() } ?: throw PlayerFailure("YouTube не подтвердил запуск за 30 с")
        } catch (failure: CancellationException) {
            cancelLoad(request.generation)
            throw failure
        } catch (failure: Exception) {
            cancelLoad(request.generation)
            throw failure
        } finally {
            if (loadCompletion === completion) loadCompletion = null
        }
    }

    private fun receive(raw: String) {
        val data = try { JSONObject(raw) } catch (_: org.json.JSONException) { return }
        val request = active?.takeIf { it.generation == data.optLong("generation") } ?: return
        if (data.has("error")) {
            val message = when (data.optString("error")) {
                "2" -> "Недопустимый идентификатор видео"
                "5" -> "Ошибка воспроизведения YouTube"
                "100" -> "Видео недоступно"
                "101", "150" -> "Владелец запретил встраивание видео"
                "153" -> "YouTube не принял идентификатор приложения"
                "autoplay" -> "YouTube заблокировал запуск видео"
                "api" -> "API плеера YouTube недоступен"
                else -> "Плеер YouTube сообщил об ошибке"
            }
            failed(message)
            return
        }
        val playlist = request.playlist?.let { launch ->
            val index = data.optInt("index", -1)
            val length = data.optInt("length")
            if (index !in 0 until length) return
            PlaylistPosition(launch.id, index, length)
        }
        val id = data.optString("video").takeIf { it.isNotBlank() } ?: return
        if (playlist == null && id != request.contentId) return
        val state = when (data.optInt("state", -1)) {
            0 -> PlaybackState.ENDED
            1 -> PlaybackState.PLAYING
            2, 5 -> PlaybackState.PAUSED
            3 -> PlaybackState.BUFFERING
            else -> return
        }
        val position = (data.optDouble("position", 0.0) * 1_000).toLong().coerceAtLeast(0)
        val duration = (data.optDouble("duration", 0.0) * 1_000).toLong().coerceAtLeast(0)
        val next = PlayerFrame(request.generation, id, state, position, duration, playlist)
        val loading = loadCompletion?.takeUnless { it.isCompleted }
        if (loading != null) {
            if (id != request.contentId || playlist != null && playlist.index != request.playlist?.index) return
            val paused = request.paused && state == PlaybackState.PAUSED
            if (paused || !request.paused && state == PlaybackState.PLAYING) loading.complete(next)
        }
        muted = data.optBoolean("muted", true)
        val move = transition
        if (move != null && playlist?.index == move.expectedIndex && state == PlaybackState.PLAYING) move.result.complete(next)
        frame = next
        observers.toList().forEach { it(next) }
    }

    private fun failed(message: String) {
        val error = PlayerFailure(message)
        loadCompletion?.completeExceptionally(error)
        transition?.result?.completeExceptionally(error)
        frame?.copy(state = PlaybackState.ERROR)?.let { next ->
            frame = next
            observers.toList().forEach { it(next) }
        }
    }

    private fun invoke(script: String) {
        web?.evaluateJavascript("if (typeof ready !== 'undefined' && ready) { $script }", null)
    }

    override fun cancelLoad(generation: Long) {
        if (active?.generation == generation) stop()
    }

    override fun pause() = invoke("player.pauseVideo();")
    override fun resume() = invoke("player.playVideo();")
    override fun seek(position: Long) = invoke("player.seekTo(${position / 1_000.0}, true); sample();")

    override suspend fun advance(action: Action): PlayerFrame {
        val playlist = frame?.playlist ?: throw PlayerFailure("Плейлист недоступен")
        val index = playlist.index + if (action == Action.NEXT) 1 else -1
        if (index !in 0 until playlist.length || transition != null) throw PlayerFailure("Переход недоступен")
        val move = Transition(index)
        transition = move
        try {
            invoke(if (action == Action.NEXT) "player.nextVideo();" else "player.previousVideo();")
            return withTimeoutOrNull(30_000) { move.result.await() } ?: throw PlayerFailure("Плеер не подтвердил переход")
        } finally {
            if (transition === move) transition = null
        }
    }

    override fun stop() {
        val removed = web
        web = null
        active = null
        frame = null
        loadCompletion?.cancel()
        loadCompletion = null
        transition?.result?.cancel()
        transition = null
        if (removed != null) {
            (removed.parent as? ViewGroup)?.removeView(removed)
            removed.stopLoading()
            removed.destroy()
        }
    }

    override fun release() {
        stop()
        host = null
        viewContext.baseContext = context
        observers.clear()
    }
}
