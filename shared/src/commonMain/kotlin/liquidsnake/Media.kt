package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.EmptyCoroutineContext

enum class PlaybackState { PLAYING, PAUSED, BUFFERING, ENDED, ERROR }
internal val playlistItemAction = Address.MEDIA.action("PLAYLIST_ITEM")
internal interface PlaylistNavigator {
    val supportsPlaylistStart:Boolean
    suspend fun playlistStart(id:String):PlaylistLaunch
    val playlistPage:PlaylistWindow?
    suspend fun choose(index:Int):PlayerFrame
}
data class PlaylistPosition(val id: String, val index: Int, val length: Int, val params:String? = null) {
    fun item(contentId: String) = PlaylistLaunch(id, contentId, index, params)
}
data class PlayerFrame(
    val generation: Long, val contentId: String, val state: PlaybackState,
    val position: Long, val duration: Long, val playlist: PlaylistPosition? = null,
    /** Only opt in when the active video output permits drawing over its picture. */
    val allowsOverlays: Boolean = false,
)
data class PlayerRequest(val generation: Long, val contentId: String, val position: Long,
                         val paused: Boolean, val playlist: PlaylistLaunch?) {
    internal var trace: TraceLink? = null
}
data class PlayerCapabilities(val video: Boolean, val playlist: Boolean, val background: Boolean = false)
enum class BackgroundMode { PIP, AUDIO, PAUSE }
val backgroundModeAction = Address.MEDIA.action("BACKGROUND_MODE")
val systemPipAction = Address.MEDIA.action("SYSTEM_PIP")

interface PlayerAdapter {
    val supportsSystemPip: Boolean get() = false
    val systemPipActive: Boolean get() = false
    fun requestSystemPip(): Boolean = false
    val capabilities: PlayerCapabilities
    /** Whether a new load (including fallback) may start while the app is hidden. */
    val canStartInBackground: Boolean get() = capabilities.background
    fun observe(listener: (PlayerFrame) -> Unit): () -> Unit
    fun snapshot(): PlayerFrame?
    suspend fun load(request: PlayerRequest): PlayerFrame
    fun cancelLoad(generation: Long)
    fun pause()
    fun resume()
    fun seek(position: Long)
    suspend fun advance(action: Action): PlayerFrame
    fun stop()
    fun release()
}

data class Session(
    val contentId: String, val sessionId: Long, val containerId: Long, val kind: PlayKind,
    val scope: Long, val viewScope: Long, val duration: Long, val position: Long,
    val state: PlaybackState, val playlist: PlaylistPosition? = null,
    val allowsOverlays: Boolean = false,
)
data class MediaConfig(val pip: Boolean = true, val autoplay: Boolean = true,
                       val backgroundMode: BackgroundMode = BackgroundMode.AUDIO,
                       val autoShort: Boolean = false, val originalAudio: Boolean = false) : SettingValues {
    override fun get(action: Action): Input? = when (action) {
        Action.PIP_ENABLED -> Input.Toggle(pip)
        Action.AUTOPLAY -> Input.Toggle(autoplay)
        autoShortAction -> Input.Toggle(autoShort)
        originalAudioAction -> Input.Toggle(originalAudio)
        backgroundModeAction -> Input.Text(backgroundMode.name)
        else -> null
    }
}

data class MediaView(val active: Session? = null, val suspended: Session? = null,
                     val pendingId: String? = null, val error: String? = null, val config: MediaConfig = MediaConfig(),
                     val backgroundPlayback: Boolean = false, val pendingVideo: Boolean = false,
                     val menu: PlayerMenu = PlayerMenu(), val repeat: Boolean = false,
                     val sleep: Int = 0, val supportsPip: Boolean = false, val countdown: Int = 0,
                     val playlistPage:PlaylistWindow? = null)
data class Position(val sessionId: Long? = null, val contentId: String? = null, val milliseconds: Long = 0)

class Media(private val scope: CoroutineScope, private val player: PlayerAdapter) :
    Executor, CommandProvider, SettingsOwner, Recoverable {
    override val address = Address.MEDIA

    private class Operation(val dispatch: Dispatch, val kind: PlayKind, val scope: Long) {
        var selection: Launch? = null
        var task: Deferred<Outcome>? = null
        var generation: Long? = null
        var contentId: String? = null
    }

    private data class Retry(val launch: Launch, val identity: Long)
    private lateinit var control: Control
    private lateinit var feed: CollectionSource
    private lateinit var activation: Port<Activation, Outcome>
    private lateinit var neighbor: Port<Neighbor, ContentRow?>
    private lateinit var readSettings: Port<Unit, String?>
    private lateinit var writeSettings: Port<String, Unit>
    private lateinit var links: Links
    private lateinit var supervisor: Supervisor
    private var removePlayer: (() -> Unit)? = null
    private var active: Session? = null
    private var saved: Session? = null
    // Only a surviving Shorts root visit can reclaim this confirmed session.
    private var channelShort: Session? = null
    private var shortEpoch = 1L
    private var currentGeneration: Long? = null
    private var serial = 0L
    private var pending: Operation? = null
    private var restoreJob: Deferred<Outcome>? = null
    private var retry: Retry? = null
    // Keep the failed selection only for this WATCH visit, without creating a session.
    private var failedWatch: Launch? = null
    private var error: String? = null
    private var visible = true
    private var queue = QueueAvailability()
    private var scheduledFor: Pair<Long, QueueAvailability>? = null
    private val controls get() = (player as? PlayerControls)?.takeIf { it.available }
    private val modeSupported get() = controls != null || player.supportsSystemPip
    private var repeatItem = false
    private var sleepMinutes = 0
    private var sleepJob: Job? = null
    private var remaining = 0
    private var autoplayJob: Job? = null
    private var autoplayAttempt: Long? = null
    private var lastWrite: Deferred<Outcome>? = null
    private var config = MediaConfig()
    private val configPublisher = Publication(config)
    override val settingValues = configPublisher.updates
    private val view = MutableStateFlow(MediaView())
    val snapshots = view.asStateFlow()
    private val time = MutableStateFlow(Position())
    val positions = time.asStateFlow()
    private val supportsVideo get() = player.capabilities.video
    private val supportsPlaylist get() = player.capabilities.playlist
    private var movingPlaylist:Long? = null
    private var history: RecommendationHistory? = null
    private var connected = false
    private var intent = 0L
    private var cardOffers = emptyList<Offer>()
    private val offerPublisher = Publication<OfferSelector>({ emptyList() })
    override val commandOffers = offerPublisher.updates
    override val settingActions = buildSet {
        add(Action.PIP_ENABLED)
        add(Action.AUTOPLAY)
        if (modeSupported) add(backgroundModeAction)
        if (controls != null) { add(autoShortAction); add(originalAudioAction) }
    }

    override fun connect(links: Links) {
        control = links.require(Address.CONTROL)
        feed = links.require(Address.FEED)
        this.links = links
        val storage = links.require<PersistentStorage>(Address.PERSISTENT_STORAGE)
        readSettings = links.port(storage, PersistentStorage::read)
        writeSettings = links.port(storage, PersistentStorage::write)
        activation = links.port(control, Control::activate)
        neighbor = links.port(feed, CollectionSource::neighbor)
        supervisor = links.require(Address.SUPERVISOR)
        links.observe(control.navigationChanges) { navigate(it.next, it.previous) }
        connected = true
        links.observe(feed.changes) {
            val epoch = feed.snapshots.value.accountEpoch
            if (shortEpoch != epoch) {
                shortEpoch = epoch
                channelShort = null
                if (active?.kind == PlayKind.SHORT || pending?.kind == PlayKind.SHORT) closeShorts(explicit = true)
            }
            cardOffers = cards()
            publish()
        }
        removePlayer = player.observe(::onPlayer)
    }

    override suspend fun init() {
        // Register after FEED has connected so the new page exists when the event arrives.
        links.observe(control.navigationChanges) { autoStart(it.next, it.previous) }
        restoreSettings()
    }

    private suspend fun restoreSettings() {
        val defaults = MediaConfig(backgroundMode = if (player.supportsSystemPip && controls == null) BackgroundMode.PIP else BackgroundMode.AUDIO)
        try {
            val fields = readSettings(Unit)?.split(',')
            config = if (fields != null && fields.size in 2..5) {
                val mode = BackgroundMode.values().find { it.name == fields.getOrNull(2) }
                MediaConfig(fields[0].toBooleanStrict(), fields[1].toBooleanStrict(),
                    mode?.takeIf { modeSupported && (it != BackgroundMode.PIP || player.supportsSystemPip) } ?: defaults.backgroundMode,
                    fields.getOrNull(3)?.toBooleanStrictOrNull() ?: false,
                    fields.getOrNull(4)?.toBooleanStrictOrNull() ?: false)
            } else defaults
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            config = defaults
            supervisor.record(Address.MEDIA, "Не удалось прочитать настройки плеера")
        }
        controls?.setMode(config.backgroundMode)
        controls?.preferOriginal(config.originalAudio)
        publish()
    }

    override fun disconnect() {
        sleepJob?.cancel()
        connected = false
        removePlayer?.invoke()
        removePlayer = null
    }

    override suspend fun dispose() {
        val tasks = listOfNotNull(pending?.task, restoreJob, autoplayJob, lastWrite)
        stop()
        lastWrite?.cancel()
        tasks.forEach { it.join() }
        player.release()
    }

    override suspend fun recover() {
        stop()
        restoreSettings()
    }

    override suspend fun updateSetting(message: Message<SettingChange>): Outcome {
        if (message.from != Settings.ID || message.to != Address.MEDIA) return Rejected("Настройка недоступна")
        val (action, value) = message.body
        val enabled = (value as? Input.Toggle)?.enabled
        val mode = BackgroundMode.values().find { it.name == (value as? Input.Text)?.value }
        if (action == backgroundModeAction && (mode == null || !modeSupported || mode == BackgroundMode.PIP && !player.supportsSystemPip))
            return Rejected("Недопустимый режим")
        val previous = lastWrite
        val write = scope.async<Outcome>(start = CoroutineStart.LAZY) {
            previous?.join()
            val next = when (action) {
                Action.PIP_ENABLED -> config.copy(pip = enabled ?: return@async Rejected("Недопустимое значение"))
                Action.AUTOPLAY -> config.copy(autoplay = enabled ?: return@async Rejected("Недопустимое значение"))
                originalAudioAction -> config.copy(originalAudio = enabled ?: return@async Rejected("Недопустимое значение"))
                autoShortAction -> config.copy(autoShort = enabled ?: return@async Rejected("Недопустимое значение"))
                backgroundModeAction -> config.copy(backgroundMode = checkNotNull(mode))
                else -> return@async Rejected("Настройка недоступна")
            }
            try {
                val extra = when {
                    controls != null -> ",${next.backgroundMode.name},${next.autoShort},${next.originalAudio}"
                    player.supportsSystemPip -> ",${next.backgroundMode.name}"
                    else -> ""
                }
                writeSettings("${next.pip},${next.autoplay}$extra", message.dispatch)
                val audioChanged = config.originalAudio != next.originalAudio
                config = next
                if (audioChanged) controls?.preferOriginal(next.originalAudio)
                controls?.setMode(config.backgroundMode)
                if (!canPlay() && currentGeneration != null) player.pause()
                enforceScope(control.navigationSnapshot())
                publish()
                Accepted()
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                supervisor.record(Address.MEDIA, "Не удалось сохранить настройки плеера")
                Rejected("Настройки не сохранены", retryable = true)
            }
        }
        lastWrite = write
        write.start()
        return try {
            write.await()
        } finally {
            if (lastWrite === write && write.isCompleted) lastWrite = null
        }
    }

    private fun availability(): QueueAvailability {
        val s = active ?: return QueueAvailability()
        if (s.playlist != null || retry != null) return QueueAvailability(s.sessionId)
        if (s.kind == PlayKind.SHORT) {
            val c = feed.collection(s.containerId) ?: return QueueAvailability(s.sessionId)
            val i = c.rows.indexOfFirst { it.id == s.contentId }
            return QueueAvailability(s.sessionId, i >= 0 && (i < c.rows.lastIndex || c.continuation != null), i > 0)
        }
        history?.links = feed.links(s.containerId)
        return history?.availability(s.sessionId, s.contentId) ?: QueueAvailability(s.sessionId)
    }

    private fun publish() {
        if (!connected) return
        queue = availability()
        // Position samples have their own stream and do not republish feed or controls.
        // Keep the last confirmed frame for rollback. The surface may already belong to the next item.
        val session = active
        val busy = pending != null || restoreJob != null || movingPlaylist != null && movingPlaylist == session?.sessionId
        val page = (player as? PlaylistNavigator)?.playlistPage?.takeIf { it.position == session?.playlist }
            ?: view.value.playlistPage?.takeIf {
                it.position == session?.playlist && view.value.active?.sessionId == session.sessionId
            }
        val shown = if (restoreJob != null || pending?.generation != null)
            session?.copy(state = PlaybackState.BUFFERING, allowsOverlays = false) else session
        val configChanged = view.value.config != config
        view.value = MediaView(shown, saved, pending?.contentId, error, config,
            backgroundPlayback = currentGeneration != null && !busy && mayContinue(),
            pendingVideo = pending?.kind == PlayKind.VIDEO,
            menu = if (session != null && !busy) controls?.menu ?: PlayerMenu() else PlayerMenu(),
            repeat = repeatItem, sleep = sleepMinutes, supportsPip = player.supportsSystemPip, countdown = remaining,
            playlistPage = page)
        if (configChanged) configPublisher.publish(config)
        val b = Binding(session = session?.sessionId, content = session?.contentId)
        val offers = buildList {
            addAll(selectionOffers())
            fun playerAction(action: Action, binding: Binding = b) =
                add(Offer.to(Address.MEDIA, Group.PLAYER, action, binding))
            // A swipe can replace a slow load as soon as its neighbour is in the feed.
            val starting = pending
            if (starting?.kind == PlayKind.SHORT && starting.generation != null && canStart()) {
                val source = Binding(scope = starting.scope, collection = starting.selection?.containerId,
                    content = starting.contentId, session = starting.generation)
                if (pendingNeighbor(starting, Action.NEXT) != null) playerAction(Action.NEXT, source)
                if (pendingNeighbor(starting, Action.PREVIOUS) != null) playerAction(Action.PREVIOUS, source)
            }
            // Until the first frame STOP belongs to the incoming Short, not the previous video.
            if (starting?.kind == PlayKind.SHORT && session?.kind != PlayKind.SHORT) {
                playerAction(Action.STOP, Binding(scope = starting.scope, content = starting.selection?.contentId))
                return@buildList
            }
            if (session != null) {
                playerAction(Action.STOP)
                if (saved != null) playerAction(Action.RESTORE)
                if (busy) return@buildList
                val options = controls?.menu
                if (options != null && currentGeneration != null && session.state != PlaybackState.ERROR) {
                    playerAction(rateAction)
                    playerAction(muteAction)
                    playerAction(repeatAction)
                    playerAction(sleepAction)
                    if (remaining > 0) playerAction(cancelNextAction)
                    if (options.qualities.isNotEmpty()) playerAction(qualityAction)
                    if (options.audioTracks.isNotEmpty()) playerAction(trackAction)
                    if (options.captionTracks.isNotEmpty()) playerAction(captionAction)
                }
                if (visible && player.supportsSystemPip && currentGeneration != null &&
                    session.state == PlaybackState.PLAYING) playerAction(systemPipAction)
                when (session.state) {
                    PlaybackState.PLAYING -> playerAction(Action.PAUSE)
                    PlaybackState.BUFFERING -> Unit
                    else -> if (canPlay()) playerAction(Action.RESUME)
                }
                if (currentGeneration != null && session.duration > 0 &&
                    session.state != PlaybackState.BUFFERING && session.state != PlaybackState.ERROR &&
                    (options?.live != true || options.windowEnd > options.windowStart)) {
                    playerAction(Action.SEEK)
                    if (options != null && session.kind == PlayKind.VIDEO && !options.live && control.navigationSnapshot().context == Modal.WATCH.name) {
                        playerAction(previewAction)
                        playerAction(frameSeek)
                    }
                }
                val playlist = session.playlist
                if (playlist != null && currentGeneration != null) {
                    if (playlist.index + 1 < playlist.length && page?.entries?.any { it.index == playlist.index+1 } != false) playerAction(Action.NEXT)
                    if (playlist.index > 0 && page?.entries?.any { it.index == playlist.index-1 } != false) playerAction(Action.PREVIOUS)
                    val nav = control.navigationSnapshot()
                    if (page != null && nav.context == Modal.WATCH.name) {
                        for (entry in page.entries) if (entry.index != playlist.index)
                            add(Offer.to(address,Group.PLAYER,playlistItemAction,b.copy(scope=nav.scope),entry.index.toString()))
                    }
                } else if (playlist == null && queue.sessionId == session.sessionId) {
                    if (queue.next) playerAction(Action.NEXT)
                    if (queue.previous) playerAction(Action.PREVIOUS)
                }
                retry?.let { playerAction(Action.RETRY_PLAYBACK, b.copy(scope = it.identity)) }
            }
            if (session == null && pending != null) playerAction(Action.STOP)
        }
        offerPublisher.publish { offers }
        scheduleAutoplay()
    }

    private fun mayContinue() = when (config.backgroundMode) {
        BackgroundMode.PIP -> player.systemPipActive || controls != null && player.capabilities.background
        BackgroundMode.AUDIO -> (!player.systemPipActive || controls != null) && player.capabilities.background
        BackgroundMode.PAUSE -> false
    }
    private fun canPlay() = visible || mayContinue()
    private fun canStart() = visible || (config.backgroundMode == BackgroundMode.AUDIO && player.canStartInBackground)

    private fun snapshotPosition(session: Session?): Session? {
        if (session == null) return null
        val snapshot = player.snapshot()
        return snapshot?.takeIf { it.generation == currentGeneration && it.contentId == session.contentId }
            ?.let { session.copy(position = it.position, duration = it.duration, state = it.state) }
            ?: session.copy(position = time.value.takeIf { it.sessionId == session.sessionId }?.milliseconds ?: session.position)
    }

    private fun fromFrame(session: Session, frame: PlayerFrame): Session = session.copy(
        contentId = frame.contentId, duration = frame.duration, position = frame.position, state = frame.state,
        playlist = frame.playlist ?: session.playlist,
        allowsOverlays = frame.allowsOverlays,
    )

    private fun PlayerFrame.confirms(request: PlayerRequest): Boolean =
        generation == request.generation && contentId == request.contentId &&
            playlist?.id == request.playlist?.id && playlist?.index == request.playlist?.index &&
            state == (if (request.paused) PlaybackState.PAUSED else PlaybackState.PLAYING)

    private fun onPlayer(frame: PlayerFrame) {
        val session = active ?: return
        if (frame.generation != currentGeneration || pending?.generation == frame.generation) return
        if (frame.playlist?.id != session.playlist?.id) return
        if (frame.contentId != session.contentId && session.playlist == null) return
        val itemChanged = frame.contentId != session.contentId || frame.playlist?.index != session.playlist?.index
        if (itemChanged && frame.state != PlaybackState.PLAYING && frame.state != PlaybackState.PAUSED) return
        if (frame.state == PlaybackState.PLAYING && !canPlay()) {
            player.pause()
            return
        }
        val updated = fromFrame(if (itemChanged) session.copy(sessionId = ++serial) else session, frame)
        if (updated.state == PlaybackState.PLAYING && session.state != PlaybackState.PLAYING)
            autoplayAttempt = null
        if (updated.state == PlaybackState.ERROR) error = "Плеер сообщил об ошибке"
        if (session.state == PlaybackState.ERROR && updated.state == PlaybackState.PLAYING) error = null
        time.value = Position(updated.sessionId, updated.contentId, updated.position)
        if (itemChanged || controls?.menu?.let { it != view.value.menu } == true || updated.state != session.state || updated.duration != session.duration ||
            updated.playlist != session.playlist || updated.allowsOverlays != session.allowsOverlays) {
            control.batch {
                active = updated
                if (itemChanged && updated.playlist != null) {
                    val item = updated.playlist.item(updated.contentId).watchItem()
                    feed.replaceItem(updated.containerId, item)
                    if (updated.state == PlaybackState.PLAYING) feed.confirmSelection(updated.containerId)
                }
                publish()
            }
        }
    }

    private fun selectionOffers(): List<Offer> = buildList {
        val nav = control.navigationSnapshot()
        val page = feed.snapshots.value.collection
        val current = active
        val shorts = page != null && feed.isShorts(page.id)
        if (nav.modal == null && !shorts) {
            val loading = pending
            val binding = when {
                loading?.kind == PlayKind.VIDEO && config.pip && loading.generation != null ->
                    Binding(scope = nav.scope, collection = loading.selection?.containerId,
                        content = loading.contentId, session = loading.generation)
                loading == null && current?.kind == PlayKind.VIDEO -> Binding(session = current.sessionId)
                else -> null
            }
            if (binding != null) add(Offer.to(Address.MEDIA, Group.PLAYER, Action.EXPAND, binding))
        }
        if (shorts && (current?.containerId == page?.id || pending?.kind == PlayKind.SHORT)) return@buildList
        addAll(cardOffers)
    }

    // Only a collection publication can change card identities. Playback ticks and state do not rebuild them.
    private fun cards(): List<Offer> = buildList {
        val nav = control.navigationSnapshot()
        val page = feed.snapshots.value.collection ?: return@buildList
        if (!supportsVideo) return@buildList
        val shorts = feed.isShorts(page.id)
        val binding = Binding(scope = nav.scope, collection = page.id, content = page.request.contentId)
        fun select(action: Action, id: String? = null) =
            add(Offer.to(Address.MEDIA, Group.FEED, action, binding, id))
        feed.snapshots.value.replay?.takeIf { restart -> page.rows.none { it.id == restart.id } }?.let {
            select(Action.PLAY,it.id)
        }
        if (page.rows.isEmpty()) return@buildList
        if (shorts && (nav.modal == null || nav.context == Modal.SHORT_VIEW.name)) select(Action.START_SHORTS)
        for (row in if (shorts) page.rows.take(1) else page.rows) {
            when (row.kind) {
                ContentKind.VIDEO, ContentKind.SHORT -> {
                    select(Action.PLAY, row.id)
                    if (row.kind == ContentKind.VIDEO && nav.context in setOf("HOME","SUBSCRIPTIONS"))
                        select(Action.PLAY_COMMENTS,row.id)
                }
                ContentKind.PLAYLIST -> if (supportsPlaylist && (row.playlist != null ||
                        (player as? PlaylistNavigator)?.supportsPlaylistStart == true && row.id.isNotBlank()))
                    select(Action.PLAY_PLAYLIST, row.id)
                else -> Unit
            }
        }
    }

    private fun autoStart(next: Navigation, previous: Navigation) {
        val returningToShort = next.context == Modal.SHORT_VIEW.name && previous.context.startsWith("CHANNEL:")
            && next.path.size < previous.path.size
        if (!supportsVideo || next.scope == previous.scope) return
        if (!returningToShort && (next.modal != null || previous.modal != null || next.context == Modal.SHORT_VIEW.name)) return
        val id = feed.snapshots.value.collection?.id ?: return
        if (!feed.isShorts(id)) return
        if (next.atRoot && next.context == "SHORTS") {
            val parked = channelShort
            channelShort = null
            if (parked != null && parked.scope == next.scope && parked.containerId == id &&
                previous.context.startsWith("CHANNEL:") && active == null && pending == null &&
                feed.collection(id)?.rows?.any { it.id == parked.contentId } == true) {
                val task = restore(parked)
                retainCollections()
                control.trackNavigation(next.revision, task)
                return
            }
        }
        val loading = if (feed.collection(id)?.rows.isNullOrEmpty()) feed.loading(id) else null
        val serial = intent
        val task = scope.async(start = CoroutineStart.LAZY) {
            val loaded = loading?.invoke()
            if (loaded is Rejected) return@async loaded
            if (intent != serial || next.revision != control.navigationSnapshot().revision)
                return@async Rejected("Выбор изменился")
            val collection = feed.collection(id)
            if (next.context == "SHORTS" && collection?.state == LoadState.READY && collection.rows.isEmpty())
                return@async Accepted()
            val command = control.snapshot().commands.firstOrNull {
                it.offer.action == Action.START_SHORTS && it.offer.binding?.collection == id
            } ?: return@async Rejected("Shorts недоступны")
            activation(Activation(command))
        }
        control.trackNavigation(next.revision, task)
    }

    private suspend fun select(message:Message<Execution>): Outcome {
        val command = message.body.command
        val dispatch = message.dispatch
        val offer = command.offer
        val nav = control.navigationSnapshot()
        val page = feed.snapshots.value.collection?.takeIf { it.id == offer.binding?.collection && nav.scope == offer.binding.scope }
            ?: return Rejected("Коллекция изменилась")
        val selected = (if (offer.action == Action.START_SHORTS) page.rows.getOrNull(feed.snapshots.value.shortsIndex ?: 0)
            else page.rows.find { it.id == offer.contentId }
                ?: feed.snapshots.value.replay?.takeIf { offer.action == Action.PLAY && it.id == offer.contentId }) ?: return Rejected("Карточка недоступна")
        val playlist = if (offer.action != Action.PLAY_PLAYLIST) null else selected.playlist ?: run {
            // Some YouTube cards carry only a list ID. Resolve the selected seed
            // before changing navigation, then revalidate the original offer.
            val navigator = player as? PlaylistNavigator ?: return Rejected("Плейлист недоступен")
            val choice = ++intent
            val link = supervisor.trace?.let { TraceLink(it,it.child(it.link(dispatch).context)) }
            val first = try {
                withContext(link ?: EmptyCoroutineContext) { navigator.playlistStart(selected.id) }
            } catch (e:CancellationException) { throw e }
              catch (failure:Exception) {
                link?.emit(address,Stage.LOAD,ResultKind.FAILED,failure.playlistMeasurement())
                null
            }
            if (intent != choice || !control.accepts(message,address) || nav.scope != control.navigationSnapshot().scope)
                return Rejected("Выбор изменился",cancelled=true)
            first ?: return Rejected("Нет доступных видео в плейлисте",retryable=true)
        }
        val item = playlist?.watchItem() ?: selected
        val short = item.kind == ContentKind.SHORT
        val fromWatch = nav.context == Modal.WATCH.name
        intent++
        val launch = control.batch {
            val previous = ordinary()?.containerId
            control.browse.closeComments(page.id)
            val inlineShort = short && feed.isShorts(page.id)
            if (short && !inlineShort) {
                // Keep the same tab commands for every clip. BACK pops to the source,
                // restoring WATCH only if its previous video is still retained.
                control.push(Modal.SHORT_VIEW.name, "SHORT_VIEW",
                    if (fromWatch) ({ previous != null && ordinary()?.containerId == previous }) else null)
            } else if (!short && !fromWatch) control.openModal(Modal.WATCH, "WATCH")
            val id = when {
                inlineShort -> page.id
                short -> feed.temporary(RequestContext(ContextKind.SHORT_LIBRARY, contentId = item.id,
                    occurrence = item.occurrence), page.id, item, dispatch)
                else -> feed.temporary(RequestContext(ContextKind.WATCH, contentId = item.id,
                    occurrence = item.occurrence), if (fromWatch) page.parent ?: page.id else page.id, item, dispatch)
            }
            if (offer.action == Action.PLAY_COMMENTS) control.browse.requestDiscussion(id)
            Launch(item, if (short) PlayKind.SHORT else PlayKind.VIDEO, id,
                control.navigationSnapshot().scope, playlist, fromWatch = fromWatch)
        }
        return begin(launch, dispatch)
    }

    private fun ordinary() = active?.takeIf { it.kind == PlayKind.VIDEO } ?: saved

    private fun retainCollections() {
        if (!connected) return
        val choice = pending?.selection ?: failedWatch
        val watch = choice?.takeIf { it.kind == PlayKind.VIDEO }?.containerId ?: ordinary()?.containerId
        // Details follow selection. Playback and history still require a confirmed frame.
        val focus = choice?.takeIf { it.kind == PlayKind.SHORT }?.let { it.containerId to it.contentId }
            ?: active?.takeIf { it.kind == PlayKind.SHORT }?.let { it.containerId to it.contentId }
        control.browse.show(watch, focus?.first)
        if (ordinary() == null) history = null
        feed.retain(setOfNotNull(active?.containerId, saved?.containerId, choice?.containerId), focus)
    }

    private fun confirm(launch: Launch, prior: Session?, dispatch: Dispatch) {
        if (launch.kind != PlayKind.VIDEO) {
            feed.confirmSelection()
            return
        }
        val previous = prior?.let { feed.focused(it.containerId) }
        if (launch.direction != null) {
            previous?.let { history?.confirm(launch.direction, it, launch.item) }
            feed.replaceItem(launch.containerId, launch.item, dispatch)
        } else {
            val visits = history
            history = if (launch.playlist != null) null else RecommendationHistory().also {
                if (launch.fromWatch && visits != null && previous != null && previous.id != launch.contentId)
                    it.branchFrom(visits, previous)
            }
        }
        feed.confirmSelection(launch.containerId)
    }

    private suspend fun begin(launch: Launch, dispatch: Dispatch): Outcome =
        runOperation(Operation(dispatch, launch.kind, launch.scope).also { it.selection = launch }) { op -> start(op, launch) }

    private suspend fun runOperation(op: Operation, work: suspend (Operation) -> Outcome): Outcome {
        val previous = pending
        failedWatch = null
        pending = op
        previous?.generation?.let(player::cancelLoad)
        previous?.task?.cancel()
        cancelRestore()
        retry = null
        error = null
        val task = scope.async(start = CoroutineStart.LAZY) {
            try {
                work(op)
            } finally {
                if (pending === op) {
                    pending = null
                    publish()
                }
            }
        }
        op.task = task
        retainCollections()
        publish()
        task.start()
        return try {
            task.await()
        } catch (failure: CancellationException) {
            if (pending === op) cancelPending()
            if (task.isCancelled) Rejected("Воспроизведение отменено", cancelled = true) else throw failure
        }
    }

    private suspend fun start(op: Operation, launch: Launch): Outcome {
        val prior = snapshotPosition(active)
        if (!canStart() || (!visible && controls != null && launch.sessionId == null) || !supportsVideo || launch.playlist != null && !supportsPlaylist) {
            return fail(op, launch, "Воспроизведение сейчас недоступно", prior, retryable = false)
        }
        if (pending !== op) return Rejected("Выбор уже заменён", cancelled = true)
        if (launch.sessionId != null && prior?.sessionId != launch.sessionId) return Rejected("Сессия уже заменена", cancelled = true)
        val generation = ++serial
        // load() releases the old surface. Persist its clock before it can be cancelled.
        active = prior
        op.generation = generation
        op.contentId = launch.contentId
        currentGeneration = null
        publish()
        try {
            val request = PlayerRequest(generation, launch.contentId, 0, false, launch.playlist)
            val journal = supervisor.trace
            if (journal != null) {
                val ctx = journal.child(journal.link(op.dispatch).context)
                request.trace = TraceLink(journal,ctx,generation)
                journal.emit(address,Stage.LOAD,ResultKind.STARTED,ctx,generation=generation,scope=op.scope,
                    short=launch.kind == PlayKind.SHORT)
            }
            val frame = player.load(request)
            if (pending !== op) return Rejected("Выбор уже заменён", cancelled = true)
            if (!frame.confirms(request)) {
                return fail(op, launch, "Плеер не подтвердил выбранное видео", prior)
            }
            if (launch.kind == PlayKind.SHORT && control.navigationSnapshot().scope != launch.scope) {
                return fail(op, launch, "Shorts уже закрыты", prior, retryable = false)
            }
            // launch.sessionId identifies the predecessor. Each confirmed item owns fresh commands.
            val sessionId = ++serial
            if (launch.kind == PlayKind.SHORT && prior?.kind == PlayKind.VIDEO) saved = prior.takeIf { config.pip }
            if (launch.kind == PlayKind.VIDEO) saved = null
            currentGeneration = generation
            repeatItem = false
            val committed = Session(launch.contentId, sessionId, launch.containerId, launch.kind, launch.scope,
                if (launch.sessionId != null) prior?.viewScope ?: launch.scope else launch.scope,
                frame.duration, frame.position, frame.state, frame.playlist, allowsOverlays = frame.allowsOverlays)
            control.batch {
                active = committed
                time.value = Position(sessionId, committed.contentId, committed.position)
                autoplayAttempt = null
                pending = null
                confirm(launch, prior, op.dispatch)
                request.trace?.let { link ->
                    link.journal.emit(address,Stage.CONFIRM,ResultKind.OK,link.context,generation=generation,
                        session=active?.sessionId,scope=op.scope,short=launch.kind == PlayKind.SHORT)
                }
                retainCollections()
                publish()
            }
            if (!canPlay()) player.pause()
            return Accepted()
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            val message = (failure as? PlayerFailure)?.message ?: "Плеер не загрузил видео"
            return fail(op, launch, message, prior)
        }
    }

    private fun fail(op: Operation, launch: Launch, message: String, prior: Session?, retryable: Boolean = true): Outcome {
        if (pending !== op) return Rejected("Выбор уже заменён", cancelled = true)
        val allowRetry = retryable && launch.sessionId != null && prior?.sessionId == launch.sessionId
        val result = Rejected(message, allowRetry)
        error = message
        if (allowRetry) retry = Retry(launch, ++serial)
        supervisor.record(Address.MEDIA, message, launch.contentId)
        if (launch.playlist != null && prior == null && control.navigationSnapshot().scope == launch.scope) {
            failedWatch = launch
        }
        pending = null
        control.batch {
            retainCollections()
            if (launch.sessionId == null) {
                if (launch.kind == PlayKind.SHORT && prior?.kind != PlayKind.SHORT &&
                    control.navigationSnapshot().context == Modal.SHORT_VIEW.name) control.back()
                if (launch.kind == PlayKind.VIDEO && launch.playlist == null &&
                    (!launch.fromWatch || ordinary() == null)) control.dismissModal(Modal.WATCH)
            }
        }
        if (op.generation != null) {
            if (prior == null) player.stop() else restore(prior)
        }
        publish()
        return result
    }

    private fun cancelRestore() {
        val old = restoreJob
        restoreJob = null
        old?.cancel()
    }

    private fun restore(session: Session, resume: Boolean = false): Deferred<Outcome> {
        cancelRestore()
        val generation = ++serial
        currentGeneration = null
        val paused = !canStart() || (!resume && session.state != PlaybackState.PLAYING)
        active = session
        time.value = Position(session.sessionId, session.contentId, session.position)
        if (resume) error = null
        lateinit var task: Deferred<Outcome>
        val recovery = supervisor.trace?.let { TraceLink(it,it.root(),generation) }
        task = scope.async(start = CoroutineStart.LAZY) {
            try {
                val playlist = session.playlist?.item(session.contentId)
                val request = PlayerRequest(generation, session.contentId, session.position, paused, playlist)
                request.trace = recovery
                recovery?.emit(address,Stage.RECOVER,ResultKind.STARTED)
                val frame = player.load(request)
                if (restoreJob !== task) return@async Rejected("Восстановление отменено", cancelled = true)
                check(frame.confirms(request))
                currentGeneration = generation
                active = fromFrame(session, frame)
                time.value = Position(session.sessionId, session.contentId, frame.position)
                recovery?.emit(address,Stage.RECOVER,ResultKind.OK)
                // Visibility may have changed since load() started.
                if (!canPlay() && frame.state == PlaybackState.PLAYING) player.pause()
                Accepted()
            } catch (failure: CancellationException) {
                player.cancelLoad(generation)
                throw failure
            } catch (failure: Exception) {
                if (restoreJob !== task) return@async Rejected("Восстановление отменено", cancelled = true)
                recovery?.journal?.emit(address,Stage.RECOVER,ResultKind.FAILED,recovery.context,
                    generation=generation,session=session.sessionId,data=failure.playlistMeasurement(),notify=true)
                currentGeneration = null
                player.cancelLoad(generation)
                active = session.copy(state = PlaybackState.ERROR, allowsOverlays = false)
                val message = "Не удалось восстановить видео"
                error = message
                supervisor.record(Address.MEDIA, message, session.contentId)
                Rejected(message, retryable = true)
            } finally {
                if (restoreJob === task) {
                    restoreJob = null
                    publish()
                }
            }
        }
        restoreJob = task
        publish()
        task.start()
        return task
    }

    private fun cancelPending(): Dispatch? {
        val old = pending ?: return null
        pending = null
        old.generation?.let(player::cancelLoad)
        old.task?.cancel()
        return old.dispatch
    }

    private fun navigate(next: Navigation, previous: Navigation) {
        if (next.scope == previous.scope) return
        if (failedWatch != null) {
            failedWatch = null
            error = null
            retainCollections()
        }
        val short = active?.takeIf { it.kind == PlayKind.SHORT && it.scope != next.scope }
        val inFlight = pending?.takeIf { it.kind == PlayKind.SHORT && it.scope != next.scope }
        if (channelShort?.scope != next.path.first().scope) channelShort = null
        if (short != null || inFlight != null) {
            if (previous.atRoot && previous.context == "SHORTS" && next.context.startsWith("CHANNEL:")) {
                channelShort = snapshotPosition(short)
            }
            cancelRestore()
            closeShorts(explicit = false)
        }
        if (next.context == Modal.WATCH.name && active?.kind == PlayKind.VIDEO && pending == null) {
            active = active?.copy(viewScope = next.scope)
        }
        enforceScope(next)
        publish()
    }

    private fun enforceScope(nav: Navigation) {
        if (config.pip) return
        val activeVideo = active?.takeIf { it.kind == PlayKind.VIDEO && it.viewScope != nav.scope }
        val pendingVideo = pending?.takeIf { it.kind == PlayKind.VIDEO && it.scope != nav.scope }
        val cancelled = if (pendingVideo != null) cancelPending() else null
        if (activeVideo != null) {
            active = null
            retry = null
            currentGeneration = null
            cancelRestore()
            player.stop()
            time.value = Position()
        }
        val removedSaved = saved?.let { it.viewScope != nav.scope } == true
        if (removedSaved) saved = null
        if (activeVideo != null || cancelled != null || removedSaved) retainCollections()
    }

    private fun closeShorts(explicit: Boolean) {
        val ended = active?.kind == PlayKind.SHORT
        val replacing = pending?.takeIf { it.kind == PlayKind.SHORT }
        if (replacing != null) cancelPending()
        retry = null
        error = null
        val toChannel = !explicit && control.navigationSnapshot().context.startsWith("CHANNEL:")
        if (ended || replacing?.generation != null || (toChannel && replacing != null)) {
            // Before the first Short frame the original video is still the rollback session.
            // Park it just as we do after a confirmed Short, until the user leaves Shorts.
            if (toChannel && !ended && config.pip) saved = snapshotPosition(active) ?: saved
            player.stop()
            currentGeneration = null
            if (toChannel) active = null
            else if (ended) {
                active = saved
                saved = null
            }
            val previous = active
            if (previous == null) time.value = Position() else restore(previous)
        }
        retainCollections()
        if (explicit && control.navigationSnapshot().context == Modal.SHORT_VIEW.name) control.back()
        publish()
    }

    private fun stop() {
        repeatItem = false
        sleepJob?.cancel()
        sleepMinutes = 0
        channelShort = null
        failedWatch = null
        cancelPending()
        cancelRestore()
        autoplayJob?.cancel()
        scheduledFor = null
        remaining = 0
        autoplayAttempt = null
        active = null
        saved = null
        retry = null
        error = null
        currentGeneration = null
        player.stop()
        time.value = Position()
        intent++
        history = null
        if (connected) control.batch {
            retainCollections()
            control.dismissModal(Modal.WATCH)
            control.dismissModal(Modal.SHORT_VIEW)
        }
        publish()
    }

    private fun pendingNeighbor(op: Operation, action: Action): Launch? {
        val source = op.selection ?: return null
        if (source.kind != PlayKind.SHORT || op.scope != control.navigationSnapshot().scope) return null
        val rows = feed.collection(source.containerId)?.rows ?: return null
        val index = rows.indexOfFirst { it.id == source.contentId }
        if (index < 0) return null
        val item = rows.getOrNull(index + if (action == Action.NEXT) 1 else -1) ?: return null
        if (item.kind != ContentKind.SHORT || item.id == source.contentId) return null
        return source.copy(item = item, direction = action)
    }

    private suspend fun adjacent(action: Action, session: Session, dispatch: Dispatch): Outcome =
        runOperation(Operation(dispatch, session.kind, control.navigationSnapshot().scope)) { op ->
            val item = (if (session.kind == PlayKind.SHORT)
                neighbor(Neighbor(session.containerId, session.contentId, action == Action.NEXT), dispatch)
                else history?.destination(action))?.takeUnless { it.id == session.contentId }
                ?: return@runOperation Rejected("Следующая позиция недоступна")
            if (pending !== op || active?.sessionId != session.sessionId) return@runOperation Rejected("Сессия заменена", cancelled = true)
            val launch = Launch(item, session.kind, session.containerId, op.scope, sessionId = session.sessionId, direction = action)
            op.selection = launch
            if (launch.kind == PlayKind.SHORT) retainCollections()
            start(op, launch)
        }

    private fun scheduleAutoplay() {
        val session = active
        val native = controls != null
        if (session?.state == PlaybackState.ENDED && native && pending == null && restoreJob == null &&
            autoplayAttempt != session.sessionId && scheduledFor == null) {
            if (sleepMinutes == -1) {
                sleepMinutes = 0
                autoplayAttempt = session.sessionId
                publish()
                return
            }
            if (repeatItem || (session.kind == PlayKind.SHORT && !config.autoShort)) {
                autoplayAttempt = session.sessionId
                if (canPlay()) {
                    player.seek(0)
                    player.resume()
                }
                return
            }
        }
        val autoPlaylist = native && session?.playlist != null &&
            (player as? PlaylistNavigator)?.playlistPage?.entries?.any { it.index == session.playlist.index+1 } == true
        val autoShort = native && session?.kind == PlayKind.SHORT && config.autoShort
        val eligible = (if (autoShort) true else config.autoplay) && canStart() && session?.state == PlaybackState.ENDED &&
            (autoShort || session.kind == PlayKind.VIDEO) && pending == null && restoreJob == null && retry == null &&
            queue.sessionId == session.sessionId && autoplayAttempt != session.sessionId && movingPlaylist == null &&
            (autoPlaylist || session.playlist == null && (autoShort || queue.autoplay) && queue.next)
        val next = if (eligible) session.sessionId to queue else null
        if (next == scheduledFor) return
        autoplayJob?.cancel()
        scheduledFor = next
        if (next == null) {
            if (remaining != 0) { remaining = 0; publish() }
            return
        }
        autoplayJob = scope.launch(CoroutineExceptionHandler { _, _ ->
            scope.launch { if (connected) supervisor.report(address) }
        }) {
            val wait = if (autoShort || autoPlaylist) 0 else (next.second.delaySeconds ?: 5).coerceIn(0,30)
            if (native) {
                for (second in wait downTo 1) {
                    remaining = second
                    publish()
                    delay(1000)
                }
                remaining = 0
            } else delay(wait * 1000L)
            if (scheduledFor != next || active?.state != PlaybackState.ENDED) return@launch
            autoplayAttempt = next.first
            scheduledFor = null
            autoplayJob = null
            active?.takeIf { it.sessionId == next.first }?.let {
                if (autoPlaylist) movePlaylist(it,Action.NEXT,Dispatch()) else adjacent(Action.NEXT, it, Dispatch())
            }
        }
    }

    private suspend fun movePlaylist(session:Session,action:Action,dispatch:Dispatch,index:Int? = null):Outcome {
        val list = session.playlist ?: return Rejected("Нет плейлиста")
        val target = index ?: (list.index + if (action == Action.NEXT) 1 else -1)
        val generation = currentGeneration ?: return Rejected("Сессия завершена")
        if (movingPlaylist != null || pending != null || restoreJob != null || !canStart() ||
            target !in 0 until list.length || target == list.index) return Rejected("Переход недоступен")
        val prior = snapshotPosition(session) ?: session
        val link = supervisor.trace?.let { TraceLink(it,it.child(it.link(dispatch).context),generation) }
        fun step(result: ResultKind, data: Measurement = Measurement()) {
            link?.journal?.emit(address,Stage.LOAD,result,link.context,action,generation,
                session=session.sessionId,data=data,notify=result == ResultKind.FAILED)
        }
        movingPlaylist = session.sessionId
        error = null
        publish()
        step(ResultKind.STARTED)
        try {
            val frame = withContext(link ?: EmptyCoroutineContext) {
                if (index == null) player.advance(action)
                else (player as PlaylistNavigator).choose(index)
            }
            if (generation != currentGeneration || pending != null) {
                step(ResultKind.CANCELLED)
                return Rejected("Сессия заменена",cancelled=true)
            }
            if (frame.generation != generation || frame.state != PlaybackState.PLAYING ||
                frame.playlist?.id != list.id || frame.playlist.index != target)
                throw PlayerFailure("Переход потерял актуальность")
            if (active?.sessionId == session.sessionId) onPlayer(frame)
            if (active?.contentId != frame.contentId || active?.playlist?.index != target)
                throw PlayerFailure("Переход потерял актуальность")
            step(ResultKind.OK)
            return Accepted()
        } catch (failure:CancellationException) {
            step(ResultKind.CANCELLED)
            throw failure
        } catch (failure:Exception) {
            if (generation != currentGeneration || active?.sessionId != session.sessionId || pending != null) {
                step(ResultKind.CANCELLED)
                return Rejected("Сессия заменена",cancelled=true)
            }
            error = "Плеер не подтвердил переход"
            step(ResultKind.FAILED,failure.playlistMeasurement())
            if (player.snapshot() == null) restore(prior)
            return Rejected("Плеер не подтвердил переход",retryable=true)
        } finally {
            movingPlaylist = null
            publish()
        }
    }

    override fun lifecycle(visible: Boolean) {
        this.visible = visible
        if (!canPlay() && currentGeneration != null) player.pause()
        publish()
    }

    override suspend fun execute(message: Message<Execution>): Outcome {
        val (action, value, command) = message.body
        val dispatch = message.dispatch
        if (!control.accepts(message, address)) return Rejected("Команда плеера устарела")
        if (action == Action.PLAY || action == Action.PLAY_COMMENTS || action == Action.PLAY_PLAYLIST || action == Action.START_SHORTS)
            return select(message)
        val session = active
        val starting = pending
        if (action == Action.EXPAND && starting?.kind == PlayKind.VIDEO) {
            if (!config.pip || starting.generation == null || command.offer.binding?.session != starting.generation)
                return Rejected("Загрузка уже заменена", cancelled = true)
            return if (control.openModal(Modal.WATCH, "WATCH")) Accepted() else Rejected("Окно недоступно")
        }
        if (starting?.kind == PlayKind.SHORT && (action == Action.NEXT || action == Action.PREVIOUS)) {
            if (!canStart() || starting.generation == null || command.offer.binding?.session != starting.generation)
                return Rejected("Загрузка уже заменена", cancelled = true)
            val next = pendingNeighbor(starting, action) ?: return Rejected("Соседний ролик недоступен")
            return begin(next, dispatch)
        }
        if (action == Action.STOP && starting?.kind == PlayKind.SHORT && session?.kind != PlayKind.SHORT) {
            if (command.offer.binding?.scope != starting.scope ||
                command.offer.binding.content != starting.selection?.contentId) return Rejected("Выбор уже заменён", cancelled = true)
            closeShorts(explicit = true)
            return Accepted()
        }
        if (action == Action.STOP && session == null && pending != null) {
            stop()
            return Accepted()
        }
        if (session == null || session.sessionId != command.offer.binding?.session) return Rejected("Сессия завершена")
        when (action) {
            Action.EXPAND -> return if (session.kind == PlayKind.VIDEO && control.openModal(Modal.WATCH, "WATCH"))
                Accepted() else Rejected("Окно недоступно")
            in playbackActions -> {
                val options = controls ?: return Rejected("Параметры недоступны")
                val text = (value as? Input.Text)?.value ?: return Rejected("Не задан параметр")
                if (action in setOf(previewAction,frameSeek) && text != "off") {
                    val time = text.substringBefore(',').toDoubleOrNull() ?: return Rejected("Нет позиции")
                    if (time !in 0.0..(session.duration/1000.0)) return Rejected("Недопустимая позиция")
                }
                if (currentGeneration == null || !options.menu.accepts(action,text) ||
                    !options.applyPlayback(action.name.substringAfter('.'),text)) return Rejected("Параметр не применён")
                if (action != previewAction) publish()
            }
            cancelNextAction -> {
                autoplayAttempt = session.sessionId
                remaining = 0
                publish()
            }
            repeatAction -> {
                repeatItem = !repeatItem
                publish()
            }
            sleepAction -> {
                val minutes = (value as? Input.Text)?.value?.toIntOrNull()
                if (minutes == null || minutes !in -1..1440) return Rejected("Недопустимый таймер")
                sleepJob?.cancel()
                sleepMinutes = minutes
                if (minutes > 0) sleepJob = scope.launch {
                    while (sleepMinutes > 0) {
                        delay(60000)
                        sleepMinutes--
                        if (sleepMinutes == 0) {
                            autoplayAttempt = active?.sessionId
                            if (pending != null) cancelPending()
                            if (currentGeneration != null) player.pause()
                        }
                        publish()
                    }
                }
                publish()
            }
            Action.PAUSE -> player.pause()
            systemPipAction -> if (!visible || session.state != PlaybackState.PLAYING ||
                !player.supportsSystemPip || !player.requestSystemPip()) return Rejected("Системный PiP недоступен")
            Action.RESUME -> {
                if (!canPlay()) return Rejected("Фоновое воспроизведение недоступно")
                if (session.state == PlaybackState.ERROR || currentGeneration == null) {
                    val task = restore(snapshotPosition(session) ?: session, resume = true)
                    return try {
                        task.await()
                    } catch (failure: CancellationException) {
                        if (task.isCancelled) Rejected("Восстановление отменено", cancelled = true) else throw failure
                    }
                }
                if (session.state == PlaybackState.ENDED) {
                    autoplayJob?.cancel()
                    scheduledFor = null
                    autoplayAttempt = null
                    player.seek(0)
                }
                player.resume()
            }
            Action.SEEK -> {
                val position = (value as? Input.Position)?.milliseconds ?: return Rejected("Недопустимая позиция")
                if (position !in 0..session.duration) return Rejected("Недопустимая позиция")
                val window = controls?.menu
                if (window?.live == true && (window.windowEnd <= window.windowStart ||
                    position !in (window.windowStart*1000).toLong()..(window.windowEnd*1000).toLong()))
                    return Rejected("Позиция вне доступной части эфира")
                player.seek(position)
            }
            Action.STOP, Action.RESTORE -> if (session.kind == PlayKind.SHORT) closeShorts(true) else stop()
            Action.NEXT, Action.PREVIOUS -> {
                if (session.playlist == null) return adjacent(action, session, dispatch)
                return movePlaylist(session,action,dispatch)
            }
            playlistItemAction -> {
                val index = command.offer.contentId?.toIntOrNull() ?: return Rejected("Нет позиции")
                if (value != null || command.offer.binding.scope != control.navigationSnapshot().scope)
                    return Rejected("Представление изменилось")
                return movePlaylist(session,action,dispatch,index)
            }
            Action.RETRY_PLAYBACK -> {
                val candidate = retry?.takeIf { it.identity == command.offer.binding.scope && it.launch.sessionId == session.sessionId }
                    ?: return Rejected("Переход уже заменён", cancelled = true)
                return begin(candidate.launch, dispatch)
            }
            else -> return Rejected("Неизвестная команда")
        }
        return Accepted()
    }
}

open class PlayerFailure(message: String) : IllegalStateException(message)

internal class PlaybackTimeout(message: String) : PlayerFailure(message)

internal fun Exception.playlistMeasurement(): Measurement = when (this) {
    is PlaylistFailure -> Measurement(domain=FailureDomain.PLAYLIST_POSITION, code=reason)
    is PlaybackTimeout -> Measurement(domain=FailureDomain.TIMEOUT)
    else -> Measurement(domain=FailureDomain.OTHER)
}
