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
    fun display(items: List<AppleItem>, status: String, duration: Double)
    fun progress(seconds: Double)
    fun report(message: String)
}

class AppleItem internal constructor(val title: String, val action: String, val group: String,
                                     internal val command: Command)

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

class AppleHost(private val services: AppleServices, surface: WebSurface,
                mount: Mount, private val display: AppleDisplay) {
    val screen = AppleScreen(PlayerSurface(mount::attach, mount::detach), ::activate)
    private val player = WebPlayer(surface)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var app: Application? = null
    private var visibility: ((Boolean) -> Unit)? = null
    private var visible = true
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
    fun foreground(active: Boolean) {
        player.foreground = active
        visible = active
        visibility?.invoke(active)
    }
    fun receive(token: Int, video: String, code: Int, time: Double, duration: Double, index: Int, length: Int) {
        player.update(token, video, code, time, duration, index, length)

    }
    fun start() {
        scope.launch {
            try {
                val instance = Application.create(Dispatchers.Main.immediate, storage, network, player, lifecycle)
                app = instance
                val ui = instance.ui
                launch { ui.positions.collect { display.progress(it.milliseconds / 1000.0) } }
                combine(ui.navigation, ui.collections, ui.playback, ui.query) { nav, feed, media, query ->
                    val rows = feed.collection?.rows.orEmpty().associateBy { it.id }
                    val items = nav.commands.map { command ->
                        val offer = command.offer
                        val id = offer.contentId.orEmpty()
                        AppleItem(rows[id]?.title?.ifBlank { id } ?: id, offer.action.name,
                            offer.group.name, command)
                    }
                    val status = media.error ?: query.error ?: feed.collection?.error
                        ?: feed.current?.title ?: media.active?.contentId.orEmpty()
                    display.display(items, status, (media.active?.duration ?: 0L) / 1000.0)
                }.collect()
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
                if (result is Rejected) display.report(result.reason)
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { display.report("Не удалось выполнить команду") }
        }
    }
    fun close() {
        scope.launch {
            try { app?.close() } finally {
                app = null
                scope.cancel()
            }
        }
    }
}
