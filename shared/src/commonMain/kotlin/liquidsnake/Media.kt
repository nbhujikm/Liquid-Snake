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
data class PlaylistPosition(val id: String, val index: Int, val length: Int) {
    fun item(contentId: String) = PlaylistLaunch(id, contentId, index)
}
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
private fun Session.ref() = SessionRef(sessionId, containerId, contentId, kind)

data class MediaConfig(val pip: Boolean = true, val autoplay: Boolean = true)
interface SettingsOwner {
    val settingActions: Set<Action>
    suspend fun updateSetting(action: Action, value: Input?): Outcome
}

data class MediaView(val active: Session? = null, val suspended: Session? = null,
                     val pendingId: String? = null, val error: String? = null, val config: MediaConfig = MediaConfig())
data class Position(val sessionId: Long? = null, val contentId: String? = null, val milliseconds: Long = 0)

class Media(private val scope: CoroutineScope, private val player: PlayerAdapter) :
    Block, MediaSessions, Executor, CommandProvider, SettingsOwner, Recoverable {

    private class Operation(val dispatch: Dispatch, val kind: PlayKind, val scope: Long) {
        var task: Deferred<Outcome>? = null
        var generation: Long? = null
        var contentId: String? = null
    }

    private data class Retry(val dispatch: Dispatch, val launch: Launch, val identity: Long)
    private lateinit var control: Control
    private lateinit var feed: PlaybackSource
    private lateinit var storage: PersistentStorage
    private lateinit var supervisor: Supervisor
    private val subscriptions = mutableListOf<() -> Unit>()
    private var active: Session? = null
    private var saved: Session? = null
    private var currentGeneration: Long? = null
    private var serial = 0L
    private var pending: Operation? = null
    private var restoreJob: Deferred<Outcome>? = null
    private var retry: Retry? = null
    private var error: String? = null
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
    override val supportsVideo get() = player.capabilities.video
    override val supportsPlaylist get() = player.capabilities.playlist
    private val sessionEvents = Publication<MediaEvent?>(null) { supervisor.report(Address.FEED) }
    override fun subscribeSession(observer: (MediaEvent) -> Unit) =
        sessionEvents.subscribe { event -> event?.let(observer) }
    override val commandOffers = Publication<(Navigation) -> List<Offer>>({ emptyList() })
    override val settingActions = setOf(Action.PIP_ENABLED, Action.AUTOPLAY)

    override fun connect(registry: ModuleRegistry) {
        control = registry.require(Address.CONTROL)
        feed = registry.require(Address.FEED)
        storage = registry.require(Address.PERSISTENT_STORAGE)
        supervisor = registry.require(Address.SUPERVISOR)
        subscriptions += control.subscribeNavigation(Address.MEDIA, ::navigate)
        subscriptions += feed.subscribeQueueAvailability { next -> queue = next; publish() }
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
        // Keep the last confirmed frame for rollback. The surface may already belong to the next item.
        val busy = pending != null || restoreJob != null
        val session = active
        val shown = if (restoreJob != null || pending?.generation != null)
            session?.copy(state = PlaybackState.BUFFERING) else session
        view.value = MediaView(shown, saved, pending?.contentId, error, config)
        val b = Binding(session = session?.sessionId, content = session?.contentId)
        val offers = buildList {
            fun playerAction(action: Action, binding: Binding = b) =
                add(Offer.to(Address.MEDIA, Group.PLAYER, action, binding))
            if (session != null) {
                playerAction(Action.STOP)
                if (saved != null) playerAction(Action.RESTORE)
                if (busy) return@buildList
                when (session.state) {
                    PlaybackState.PLAYING -> playerAction(Action.PAUSE)
                    PlaybackState.BUFFERING -> Unit
                    else -> if (canPlay()) playerAction(Action.RESUME)
                }
                if (currentGeneration != null && session.duration > 0 &&
                    session.state != PlaybackState.BUFFERING && session.state != PlaybackState.ERROR) playerAction(Action.SEEK)
                val playlist = session.playlist
                if (playlist != null && currentGeneration != null) {
                    if (playlist.index + 1 < playlist.length) playerAction(Action.NEXT)
                    if (playlist.index > 0) playerAction(Action.PREVIOUS)
                } else if (playlist == null && queue.sessionId == session.sessionId) {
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
        if (updated.state == PlaybackState.ERROR) error = "Плеер YouTube сообщил об ошибке"
        if (session.state == PlaybackState.ERROR && updated.state == PlaybackState.PLAYING) error = null
        time.value = Position(updated.sessionId, updated.contentId, updated.position)
        if (itemChanged || updated.state != session.state || updated.duration != session.duration || updated.playlist != session.playlist) {
            control.batch {
                active = updated
                if (itemChanged && updated.playlist != null) {
                    val item = updated.playlist.item(updated.contentId).watchItem()
                    sessionEvents.publish(MediaEvent.PlaylistItem(updated.ref(), saved?.ref(), item))
                }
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
        if (!canPlay() || !supportsVideo || launch.playlist != null && !supportsPlaylist) {
            return fail(op, launch, "Воспроизведение сейчас недоступно", prior, retryable = false)
        }
        if (!feed.isCurrent(dispatch)) return Rejected("Выбор уже заменён")
        if (launch.sessionId != null && prior?.sessionId != launch.sessionId) return Rejected("Сессия уже заменена")
        val generation = ++serial
        // load() releases the old surface. Persist its clock before it can be cancelled.
        active = prior
        op.generation = generation
        op.contentId = launch.contentId
        currentGeneration = null
        publish()
        try {
            val request = PlayerRequest(generation, launch.contentId, 0, false, launch.playlist)
            val frame = player.load(request)
            if (pending !== op || !feed.isCurrent(dispatch)) return Rejected("Выбор уже заменён")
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
            val committed = Session(launch.contentId, sessionId, launch.containerId, launch.kind, launch.scope,
                if (launch.sessionId != null) prior?.viewScope ?: launch.scope else launch.scope,
                frame.duration, frame.position, frame.state, frame.playlist)
            control.batch {
                active = committed
                time.value = Position(sessionId, committed.contentId, committed.position)
                autoplayAttempt = null
                pending = null
                sessionEvents.publish(MediaEvent.Settled(dispatch, Accepted(), committed.ref(), saved?.ref()))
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
        sessionEvents.publish(MediaEvent.Settled(op.dispatch, result, active?.ref(), saved?.ref()))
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
        val paused = !canPlay() || (!resume && session.state != PlaybackState.PLAYING)
        active = session
        time.value = Position(session.sessionId, session.contentId, session.position)
        if (resume) error = null
        lateinit var task: Deferred<Outcome>
        task = scope.async(start = CoroutineStart.LAZY) {
            try {
                val playlist = session.playlist?.item(session.contentId)
                val request = PlayerRequest(generation, session.contentId, session.position, paused, playlist)
                val frame = player.load(request)
                if (restoreJob !== task) return@async Rejected("Восстановление отменено")
                check(frame.confirms(request))
                currentGeneration = generation
                active = fromFrame(session, frame)
                time.value = Position(session.sessionId, session.contentId, frame.position)
                // Visibility may have changed since load() started.
                if (!canPlay() && frame.state == PlaybackState.PLAYING) player.pause()
                Accepted()
            } catch (failure: CancellationException) {
                player.cancelLoad(generation)
                throw failure
            } catch (_: Exception) {
                if (restoreJob !== task) return@async Rejected("Восстановление отменено")
                currentGeneration = null
                player.cancelLoad(generation)
                active = session.copy(state = PlaybackState.ERROR)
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
            cancelRestore()
            player.stop()
            time.value = Position()
        }
        if (saved?.viewScope != nav.scope) saved = null
        if (activeVideo != null || cancelled != null) sessionEvents.publish(MediaEvent.Lifetime(
            LifetimeCause.SCOPE_ENDED, active?.ref(), saved?.ref(), cancelled,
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
        sessionEvents.publish(MediaEvent.Lifetime(LifetimeCause.SHORT_CLOSED, active?.ref(), saved?.ref(),
            cancelled ?: retryDispatch, explicit))
        publish()
    }

    private fun stop() {
        val cancelled = cancelPending()
        cancelRestore()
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
            session.kind == PlayKind.VIDEO && session.playlist == null && pending == null && restoreJob == null && retry == null &&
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
        if (!canPlay() && currentGeneration != null) player.pause()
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
                if (session.state == PlaybackState.ERROR || currentGeneration == null) {
                    val task = restore(snapshotPosition(session) ?: session, resume = true)
                    return try {
                        task.await()
                    } catch (failure: CancellationException) {
                        if (task.isCancelled) Rejected("Восстановление отменено") else throw failure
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
                player.seek(position)
            }
            Action.STOP, Action.RESTORE -> if (session.kind == PlayKind.SHORT) closeShorts(true) else stop()
            Action.NEXT, Action.PREVIOUS -> {
                if (session.playlist == null) return adjacent(action, session, dispatch)
                return try {
                    val generation = currentGeneration
                    val target = session.playlist.index + if (action == Action.NEXT) 1 else -1
                    val frame = player.advance(action)
                    if (generation != currentGeneration || frame.generation != generation ||
                        frame.state != PlaybackState.PLAYING || frame.playlist?.id != session.playlist.id ||
                        frame.playlist.index != target) return Rejected("Переход потерял актуальность")
                    // The adapter can resume advance() before notifying its observer.
                    if (active?.sessionId == session.sessionId) onPlayer(frame)
                    if (active?.contentId == frame.contentId && active?.playlist?.index == target) Accepted()
                    else Rejected("Переход потерял актуальность")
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
