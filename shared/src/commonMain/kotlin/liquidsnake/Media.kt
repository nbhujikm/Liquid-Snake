package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

enum class PlaybackState { PLAYING, PAUSED, BUFFERING, ENDED, ERROR }
data class PlaylistPosition(val id: String, val index: Int, val length: Int)
data class PlayerFrame(
    val generation: Long, val contentId: String, val state: PlaybackState,
    val position: Long, val duration: Long, val playlist: PlaylistPosition? = null,
)
data class PlayerRequest(val generation: Long, val contentId: String, val position: Long,
                         val paused: Boolean, val playlist: PlaylistLaunch?)
data class PlayerCapabilities(val video: Boolean, val playlist: Boolean, val background: Boolean = false)
interface PlayerAdapter {
    val capabilities: PlayerCapabilities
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
)
enum class LifetimeCause { STOPPED, SHORT_CLOSED, SCOPE_ENDED }
sealed interface MediaEvent {
    val active: Session?
    val suspended: Session?

    data class Settled(val dispatch: Dispatch, val result: Outcome, override val active: Session?,
                       override val suspended: Session?) : MediaEvent
    data class PlaylistItem(override val active: Session, override val suspended: Session?) : MediaEvent
    data class Lifetime(val cause: LifetimeCause, override val active: Session?, override val suspended: Session?,
                        val cancelledDispatch: Dispatch? = null, val explicit: Boolean = false) : MediaEvent
}

data class MediaConfig(val pip: Boolean = true, val autoplay: Boolean = true)
interface SettingsOwner {
    val settingActions: Set<Action>
    suspend fun updateSetting(action: Action, value: Input?): Outcome
}

data class MediaView(val active: Session? = null, val suspended: Session? = null,
                     val pendingId: String? = null, val error: String? = null, val config: MediaConfig = MediaConfig())
data class Position(val sessionId: Long? = null, val contentId: String? = null, val milliseconds: Long = 0)

class Media(private val scope: CoroutineScope, private val player: PlayerAdapter) :
    Block, Executor, CommandProvider, SettingsOwner, Recoverable {

    private class Operation(val dispatch: Dispatch, val kind: PlayKind, val scope: Long) {
        var task: Deferred<Outcome>? = null
        var generation: Long? = null
    }

    private data class Retry(val dispatch: Dispatch, val launch: Launch, val identity: Long)
    private lateinit var control: Control
    private lateinit var feed: Feed
    private lateinit var storage: PersistentStorage
    private lateinit var supervisor: Supervisor
    private val subscriptions = mutableListOf<() -> Unit>()
    private var active: Session? = null
    private var saved: Session? = null
    private var currentGeneration: Long? = null
    private var serial = 0L
    private var pending: Operation? = null
    private var restoreJob: Job? = null
    private var retry: Retry? = null
    private var error: String? = null
    private var pendingId: String? = null
    private var visible = true
    private var queue = QueueAvailability()
    private var scheduledFor: Pair<Long, QueueAvailability>? = null
    private var autoplayJob: Job? = null
    private var autoplayAttempt: Long? = null
    private var lastWrite: Deferred<Outcome>? = null
    private var config = MediaConfig()
    private val view = MutableStateFlow(MediaView())
    val snapshots = view.asStateFlow()
    private val time = MutableStateFlow(Position())
    val positions = time.asStateFlow()
    val capabilities: PlayerCapabilities get() = player.capabilities
    val sessionEvents = Publication<MediaEvent?>(null) { supervisor.report(Address.FEED) }
    override val commandOffers = Publication<(Navigation) -> List<Offer>>({ emptyList() })
    override val settingActions = setOf(Action.PIP_ENABLED, Action.AUTOPLAY)

    override fun connect(registry: ModuleRegistry) {
        control = registry.require(Address.CONTROL)
        feed = registry.require(Address.FEED)
        storage = registry.require(Address.PERSISTENT_STORAGE)
        supervisor = registry.require(Address.SUPERVISOR)
        subscriptions += control.subscribeNavigation(Address.MEDIA, ::navigate)
        subscriptions += feed.queueAvailability.subscribe { next -> queue = next; publish() }
        subscriptions += player.observe(::onPlayer)
    }

    override suspend fun init() {
        try {
            val fields = storage.read(Address.MEDIA)?.split(',')
            config = if (fields?.size == 2) MediaConfig(fields[0].toBooleanStrict(), fields[1].toBooleanStrict()) else MediaConfig()
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            config = MediaConfig()
            supervisor.record(Address.MEDIA, "Не удалось прочитать настройки плеера")
        }
        publish()
    }

    override fun disconnect() {
        subscriptions.forEach { it() }
        subscriptions.clear()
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
        init()
    }

    override suspend fun updateSetting(action: Action, value: Input?): Outcome {
        val enabled = (value as? Input.Toggle)?.enabled ?: return Rejected("Недопустимое значение")
        val previous = lastWrite
        val write = scope.async<Outcome>(start = CoroutineStart.LAZY) {
            previous?.join()
            val next = when (action) {
                Action.PIP_ENABLED -> config.copy(pip = enabled)
                Action.AUTOPLAY -> config.copy(autoplay = enabled)
                else -> return@async Rejected("Настройка недоступна")
            }
            try {
                storage.write(Address.MEDIA, "${next.pip},${next.autoplay}")
                config = next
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

    private fun publish() {
        // Position samples have their own stream and do not republish feed or controls.
        view.value = MediaView(active, saved, pendingId, error, config)
        val session = active
        val b = Binding(session = session?.sessionId, content = session?.contentId)
        val offers = buildList {
            fun playerAction(action: Action, binding: Binding = b) =
                add(Offer.to(Address.MEDIA, Group.PLAYER, action, binding))
            if (session != null) {
                if (session.state == PlaybackState.PLAYING) playerAction(Action.PAUSE)
                if (session.state in setOf(PlaybackState.PAUSED, PlaybackState.ENDED, PlaybackState.ERROR) && canPlay()) {
                    playerAction(Action.RESUME)
                }
                if (pending == null && session.state != PlaybackState.BUFFERING && session.duration > 0) playerAction(Action.SEEK)
                playerAction(Action.STOP)
                if (saved != null) playerAction(Action.RESTORE)
                val playlist = session.playlist
                if (pending == null && playlist != null) {
                    if (playlist.index + 1 < playlist.length) playerAction(Action.NEXT)
                    if (playlist.index > 0) playerAction(Action.PREVIOUS)
                } else if (pending == null && queue.sessionId == session.sessionId) {
                    if (queue.next) playerAction(Action.NEXT)
                    if (queue.previous) playerAction(Action.PREVIOUS)
                }
                retry?.let { playerAction(Action.RETRY_PLAYBACK, b.copy(scope = it.identity)) }
            }
            if (session == null && pending != null) playerAction(Action.STOP)
        }
        commandOffers.publish { offers }
        scheduleAutoplay()
    }

    private fun canPlay() = visible || player.capabilities.background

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
    )

    private fun onPlayer(frame: PlayerFrame) {
        val session = active ?: return
        if (frame.generation != currentGeneration || pending?.generation == frame.generation) return
        if (frame.contentId != session.contentId && (session.playlist == null || frame.playlist?.id != session.playlist.id)) return
        val itemChanged = frame.contentId != session.contentId || frame.playlist?.index != session.playlist?.index
        if (itemChanged && frame.state != PlaybackState.PLAYING) return
        val updated = fromFrame(session, frame)
        if (updated.state == PlaybackState.ERROR) error = "Плеер YouTube сообщил об ошибке"
        time.value = Position(updated.sessionId, updated.contentId, updated.position)
        if (itemChanged || updated.state != session.state || updated.duration != session.duration || updated.playlist != session.playlist) {
            control.batch {
                active = updated
                if (itemChanged && updated.playlist != null) sessionEvents.publish(MediaEvent.PlaylistItem(updated, saved))
                publish()
            }
        }
    }

    private suspend fun begin(launch: Launch, dispatch: Dispatch): Outcome =
        runOperation(Operation(dispatch, launch.kind, launch.scope)) { op -> start(op, launch) }

    private suspend fun runOperation(op: Operation, work: suspend (Operation) -> Outcome): Outcome {
        val previous = pending
        pending = op
        previous?.generation?.let(player::cancelLoad)
        previous?.task?.cancel()
        restoreJob?.cancel()
        restoreJob = null
        retry = null
        error = null
        val task = scope.async(start = CoroutineStart.LAZY) {
            try {
                work(op)
            } finally {
                if (pending === op) {
                    pending = null
                    pendingId = null
                    publish()
                }
            }
        }
        op.task = task
        publish()
        task.start()
        return try {
            task.await()
        } catch (failure: CancellationException) {
            if (pending === op) cancelPending()
            if (task.isCancelled) Rejected("Воспроизведение отменено") else throw failure
        }
    }

    private suspend fun start(op: Operation, launch: Launch): Outcome {
        val dispatch = op.dispatch
        val prior = snapshotPosition(active)
        if (!canPlay() || !capabilities.video || launch.playlist != null && !capabilities.playlist) {
            return fail(op, launch, "Воспроизведение сейчас недоступно", prior, retryable = false)
        }
        if (!feed.isCurrent(dispatch)) return Rejected("Выбор уже заменён")
        if (launch.sessionId != null && prior?.sessionId != launch.sessionId) return Rejected("Сессия уже заменена")
        val generation = ++serial
        op.generation = generation
        currentGeneration = null
        pendingId = launch.contentId
        publish()
        try {
            val frame = player.load(PlayerRequest(generation, launch.contentId, 0, false, launch.playlist))
            if (pending !== op || !feed.isCurrent(dispatch)) return Rejected("Выбор уже заменён")
            if (frame.generation != generation || frame.contentId != launch.contentId || frame.state != PlaybackState.PLAYING) {
                return fail(op, launch, "Плеер не подтвердил выбранное видео", prior)
            }
            if (launch.kind == PlayKind.SHORT && control.navigationSnapshot().scope != launch.scope) {
                return fail(op, launch, "Shorts уже закрыты", prior, retryable = false)
            }
            val sessionId = launch.sessionId ?: ++serial
            if (launch.kind == PlayKind.SHORT && prior?.kind == PlayKind.VIDEO) saved = prior.takeIf { config.pip }
            if (launch.kind == PlayKind.VIDEO) saved = null
            currentGeneration = generation
            val committed = Session(launch.contentId, sessionId, launch.containerId, launch.kind, launch.scope,
                if (launch.sessionId != null) prior?.viewScope ?: launch.scope else launch.scope,
                frame.duration, frame.position, frame.state, frame.playlist)
            control.batch {
                active = committed
                time.value = Position(sessionId, committed.contentId, committed.position)
                autoplayAttempt = null
                pending = null
                pendingId = null
                sessionEvents.publish(MediaEvent.Settled(dispatch, Accepted(), committed, saved))
                publish()
            }
            if (!canPlay()) player.pause()
            return Accepted()
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            val message = (failure as? PlayerFailure)?.message ?: "Плеер YouTube не загрузил видео"
            return fail(op, launch, message, prior)
        }
    }

    private fun fail(op: Operation, launch: Launch, message: String, prior: Session?, retryable: Boolean = true): Outcome {
        if (pending !== op) return Rejected("Выбор уже заменён")
        val allowRetry = retryable && launch.sessionId != null && prior?.sessionId == launch.sessionId
        val result = Rejected(message, allowRetry)
        error = message
        if (allowRetry) retry = Retry(op.dispatch, launch, ++serial)
        supervisor.record(Address.MEDIA, message, launch.contentId)
        pending = null
        pendingId = null
        sessionEvents.publish(MediaEvent.Settled(op.dispatch, result, active, saved))
        if (op.generation != null) {
            if (prior == null) player.stop() else restore(prior)
        }
        publish()
        return result
    }

    private fun restore(session: Session) {
        restoreJob?.cancel()
        val generation = ++serial
        currentGeneration = null
        val paused = session.state != PlaybackState.PLAYING || !canPlay()
        active = session.copy(state = if (paused) PlaybackState.PAUSED else PlaybackState.BUFFERING)
        time.value = Position(session.sessionId, session.contentId, session.position)
        restoreJob = scope.launch {
            try {
                val playlist = session.playlist?.let { PlaylistLaunch(it.id, session.contentId, it.index) }
                val frame = player.load(PlayerRequest(generation, session.contentId, session.position, paused, playlist))
                if (active?.sessionId != session.sessionId || pending != null ||
                    frame.contentId != session.contentId || frame.generation != generation) return@launch
                currentGeneration = generation
                active = fromFrame(session, frame)
                time.value = Position(session.sessionId, session.contentId, frame.position)
            } catch (failure: CancellationException) {
                player.cancelLoad(generation)
                throw failure
            } catch (_: Exception) {
                if (active?.sessionId == session.sessionId && pending == null) {
                    active = session.copy(state = PlaybackState.ERROR)
                    error = "Не удалось восстановить видео"
                    supervisor.record(Address.MEDIA, requireNotNull(error), session.contentId)
                }
            } finally {
                publish()
            }
        }
    }

    private fun cancelPending(): Dispatch? {
        val old = pending ?: return null
        pending = null
        old.generation?.let(player::cancelLoad)
        old.task?.cancel()
        pendingId = null
        return old.dispatch
    }

    private fun navigate(next: Navigation, previous: Navigation) {
        if (next.scope == previous.scope) return
        val short = active?.takeIf { it.kind == PlayKind.SHORT && it.scope != next.scope }
        val inFlight = pending?.takeIf { it.kind == PlayKind.SHORT && it.scope != next.scope }
        if (short != null || inFlight != null) closeShorts(explicit = false)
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
            restoreJob?.cancel()
            player.stop()
            time.value = Position()
        }
        if (saved?.viewScope != nav.scope) saved = null
        if (activeVideo != null || cancelled != null) sessionEvents.publish(MediaEvent.Lifetime(
            LifetimeCause.SCOPE_ENDED, active, saved, cancelled,
        ))
    }

    private fun closeShorts(explicit: Boolean) {
        val ended = active?.kind == PlayKind.SHORT
        val replacing = pending?.takeIf { it.kind == PlayKind.SHORT }
        val cancelled = if (replacing != null) cancelPending() else null
        val retryDispatch = retry?.dispatch
        retry = null
        error = null
        if (ended || replacing?.generation != null) {
            player.stop()
            currentGeneration = null
            if (ended) {
                active = saved
                saved = null
            }
            val previous = active
            if (previous == null) time.value = Position() else restore(previous)
        }
        sessionEvents.publish(MediaEvent.Lifetime(LifetimeCause.SHORT_CLOSED, active, saved,
            cancelled ?: retryDispatch, explicit))
        publish()
    }

    private fun stop() {
        val cancelled = cancelPending()
        restoreJob?.cancel()
        restoreJob = null
        autoplayJob?.cancel()
        scheduledFor = null
        autoplayAttempt = null
        active = null
        saved = null
        retry = null
        error = null
        currentGeneration = null
        player.stop()
        time.value = Position()
        sessionEvents.publish(MediaEvent.Lifetime(LifetimeCause.STOPPED, null, null, cancelled))
        publish()
    }

    private suspend fun adjacent(action: Action, session: Session, dispatch: Dispatch): Outcome =
        runOperation(Operation(dispatch, session.kind, control.navigationSnapshot().scope)) { op ->
            val launch = feed.requestAdjacent(action, session.sessionId, dispatch)
                ?: return@runOperation Rejected("Следующая позиция недоступна")
            start(op, launch)
        }

    private fun scheduleAutoplay() {
        val session = active
        val eligible = config.autoplay && canPlay() && session?.state == PlaybackState.ENDED &&
            session.kind == PlayKind.VIDEO && session.playlist == null && pending == null && retry == null &&
            queue.sessionId == session.sessionId && queue.autoplay && queue.next && autoplayAttempt != session.sessionId
        val next = if (eligible) session.sessionId to queue else null
        if (next == scheduledFor) return
        autoplayJob?.cancel()
        scheduledFor = next
        if (next == null) return
        autoplayJob = scope.launch {
            delay((next.second.delaySeconds ?: 5).coerceIn(0, 30) * 1_000L)
            if (scheduledFor != next || active?.state != PlaybackState.ENDED) return@launch
            autoplayAttempt = next.first
            scheduledFor = null
            autoplayJob = null
            active?.takeIf { it.sessionId == next.first }?.let { adjacent(Action.NEXT, it, Dispatch()) }
        }
    }

    override fun lifecycle(visible: Boolean) {
        this.visible = visible
        if (!canPlay() && active != null) player.pause()
        publish()
    }

    override suspend fun execute(action: Action, value: Input?, command: Command, dispatch: Dispatch): Outcome {
        if (action == Action.PLAY || action == Action.PLAY_PLAYLIST) {
            return feed.readLaunch(dispatch)?.let { begin(it, dispatch) } ?: Rejected("PLAY не подготовлен")
        }
        if (!control.isAvailable(command)) return Rejected("Команда плеера устарела")
        val session = active
        if (action == Action.STOP && session == null && pending != null) {
            stop()
            return Accepted()
        }
        if (session == null || session.sessionId != command.offer.binding?.session) return Rejected("Сессия завершена")
        when (action) {
            Action.PAUSE -> player.pause()
            Action.RESUME -> {
                if (!canPlay()) return Rejected("Фоновое воспроизведение недоступно")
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
                player.seek(position)
            }
            Action.STOP, Action.RESTORE -> if (session.kind == PlayKind.SHORT) closeShorts(true) else stop()
            Action.NEXT, Action.PREVIOUS -> {
                if (session.playlist == null) return adjacent(action, session, dispatch)
                return try {
                    val frame = player.advance(action)
                    if (active?.sessionId != session.sessionId || frame.generation != currentGeneration ||
                        frame.playlist?.index == session.playlist.index) Rejected("Переход потерял актуальность")
                    else Accepted()
                } catch (failure: CancellationException) {
                    throw failure
                } catch (_: Exception) {
                    Rejected("Плеер не подтвердил переход", retryable = true)
                }
            }
            Action.RETRY_PLAYBACK -> {
                val candidate = retry?.takeIf { it.identity == command.offer.binding.scope && feed.isCurrent(it.dispatch) }
                    ?: return Rejected("Переход уже заменён")
                return begin(candidate.launch, candidate.dispatch)
            }
            else -> return Rejected("Неизвестная команда")
        }
        return Accepted()
    }
}

class PlayerFailure(message: String) : IllegalStateException(message)
