package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

private const val CHANNEL_CACHE_SIZE = 12

enum class Retention { CACHE, SOURCE, SESSION, CHILD }
enum class LoadState { IDLE, LOADING, READY, ERROR }

data class SectionMenu(val sections: List<Section>, val selected: String?)
data class CollectionView(
    val id: Long, val request: RequestContext, val retention: Retention, val parent: Long?,
    val rows: List<ContentRow>, val menus: List<SectionMenu>, val continuation: Cursor?,
    val state: LoadState, val error: String?, val channel: Channel?,
)
data class FeedView(
    val collection: CollectionView? = null, val current: ContentRow? = null,
    val comments: CollectionView? = null, val commentsCount: Int? = null,
    val shortsIndex: Int? = null, val shortsCount: Int = 0,
)

class Feed(private val scope: CoroutineScope) : Block, PlaybackSource, Executor, CommandProvider, Recoverable {
    private class Collection(
        val id: Long, var request: RequestContext, val retention: Retention,
        var parent: Long? = null, val owner: Long? = null, var shorts: Boolean = false,
    ) {
        var rows = emptyList<ContentRow>()
        var snapshotRevision = -1L
        var snapshotRows = emptyList<ContentRow>()
        var cursor: Cursor? = null
        val cursors = mutableSetOf<Cursor>()
        var state = LoadState.IDLE
        var error: String? = null
        var load: Deferred<Outcome>? = null
        var retryAppend = false
        var revision = 0L
        var sections = emptyList<Section>()
        var selected: String? = null
        val children = mutableMapOf<String, Long>()
        var channel: Channel? = null
        var current: ContentRow? = null
        var recommendations: RecommendationHistory? = null
        var commentInfo: Comments? = null
        var commentsOpen = false
        var commentsId: Long? = null
        var count: Int? = null
        var seed: ContentRow? = null
    }

    private sealed interface Operation {
        val dispatch: Dispatch
        val queue: Collection

        data class Selection(
            override val dispatch: Dispatch, override val queue: Collection, val sourceId: Long,
            val fromWatch: Boolean, var launch: Launch? = null,
        ) : Operation

        data class Adjacent(
            override val dispatch: Dispatch, override val queue: Collection, val play: PlayContext,
            val action: Action, var row: ContentRow? = null,
        ) : Operation
    }

    private data class Receipt(val dispatch: Dispatch, val source: Long, val content: String, val queue: Long)

    private val collections = linkedMapOf<Long, Collection>()
    private val roots = linkedMapOf<String, Long>()
    private val channels = linkedMapOf<String, Long>()
    private var metadataRevision = 0L
    private var pruneNeeded = false
    private val catalog = mutableMapOf<Pair<ContentKind, String>, ContentRow>()
    private val routes = mutableMapOf<String, Long>()
    private var search: Long? = null
    private var shortModal: Long? = null
    private var active: PlayContext? = null
    private var suspended: PlayContext? = null
    private var operation: Operation? = null
    private var receipt: Receipt? = null
    private var serial = 0L
    private var intent = 0L
    private var lastLoadFailure: Long? = null
    private lateinit var net: Net
    private lateinit var control: Control
    private lateinit var supervisor: Supervisor
    private lateinit var media: MediaSessions
    private val subscriptions = mutableListOf<() -> Unit>()
    private val view = MutableStateFlow(FeedView())
    val snapshots = view.asStateFlow()
    private val queueAvailability = Publication(QueueAvailability()) { supervisor.report(Address.MEDIA) }
    override fun subscribeQueueAvailability(observer: (QueueAvailability) -> Unit) = queueAvailability.subscribe(observer)
    override val commandOffers = Publication<(Navigation) -> List<Offer>>({ emptyList() })

    override fun connect(registry: ModuleRegistry) {
        net = registry.require(Address.NET)
        control = registry.require(Address.CONTROL)
        supervisor = registry.require(Address.SUPERVISOR)
        subscriptions += control.subscribeNavigation(Address.FEED, ::onNavigation)
        media = registry.require(Address.MEDIA)
        subscriptions += media.subscribeSession(::onMedia)
    }

    override suspend fun init() {
        roots["HOME"] = create(RequestContext(ContextKind.HOME), Retention.CACHE).id
        roots["SUBSCRIPTIONS"] = create(RequestContext(ContextKind.SUBSCRIPTIONS), Retention.CACHE).id
        roots["SHORTS"] = create(RequestContext(ContextKind.SHORTS), Retention.CACHE, shorts = true).id
        publish()
        current()?.let { load(it) }
    }

    override fun disconnect() {
        subscriptions.forEach { it() }
        subscriptions.clear()
    }

    override suspend fun dispose() {
        val tasks = collections.values.mapNotNull { it.load }
        tasks.forEach { it.cancel() }
        tasks.forEach { it.join() }
        collections.clear()
        routes.clear()
        roots.clear()
        channels.clear()
        catalog.clear()
        receipt = null
        operation = null
        active = null
        suspended = null
    }

    override suspend fun recover() {
        val collection = collections[lastLoadFailure]
        if (collection?.state == LoadState.ERROR) load(collection, collection.retryAppend).await()
    }

    private fun create(request: RequestContext, retention: Retention, parent: Long? = null,
                       owner: Long? = null, shorts: Boolean = false): Collection =
        Collection(++serial, request, retention, parent, owner, shorts).also { collections[it.id] = it }

    private fun ordinary(): PlayContext? = active?.takeIf { it.kind == PlayKind.VIDEO } ?: suspended
    private fun watch(): Long? = (operation as? Operation.Selection)?.takeIf { !it.queue.shorts }?.queue?.id ?: ordinary()?.containerId

    private fun base(context: String): Collection? = collections[when (context) {
        Modal.WATCH.name -> watch()
        Modal.SHORT_VIEW.name -> shortModal
        "SEARCH" -> search
        else -> roots[context] ?: routes[context]
    }]

    private fun current(context: String = control.navigationSnapshot().context): Collection? {
        val root = base(context) ?: return null
        return collections[root.children[root.selected]] ?: root
    }

    fun collection(id: Long): CollectionView? = collections[id]?.let { toView(it, it) }
    fun items(id: Long): List<ContentRow> {
        val c = collections[id] ?: return emptyList()
        if (c.snapshotRevision != metadataRevision) {
            c.snapshotRows = c.rows.map(::decorate).snapshotList()
            c.snapshotRevision = metadataRevision
        }
        return c.snapshotRows
    }

    fun metadata(id: String): ContentRow? = catalog.entries.firstOrNull { it.key.second == id }?.value
    fun channelInfo(id: String): Channel? = collections[channels[id]]?.channel

    private fun toView(c: Collection, base: Collection) = CollectionView(c.id, c.request, c.retention, c.parent,
        items(c.id), if (base.sections.isEmpty()) emptyList() else
            listOf(SectionMenu(base.sections.snapshotList(), base.selected)), c.cursor, c.state, c.error, base.channel)

    private fun rememberMetadata(row: ContentRow) {
        val key = row.kind to row.id
        val metadata = row.copy(occurrence = null, playlist = null, images = row.images.snapshotList())
        catalog[key] = merge(metadata, catalog[key])
    }

    private fun decorate(row: ContentRow): ContentRow {
        val metadata = catalog[row.kind to row.id] ?: return row
        return if (row == metadata) row else merge(row, metadata)
    }

    private fun publish() {
        if (pruneNeeded) {
            pruneCatalog()
            pruneNeeded = false
        }
        val nav = control.navigationSnapshot()
        val c = current(nav.context)
        val root = base(nav.context)
        val comments = c?.takeIf { it.commentsOpen }?.commentsId?.let(collections::get)
        val shortIndex = if (c?.shorts == true) c.rows.indexOfFirst { it.id == active?.contentId }.coerceAtLeast(0) else null
        view.value = FeedView(c?.let { toView(it, root ?: it) }, c?.current?.let(::decorate),
            comments?.let { toView(it, it) }, comments?.count ?: c?.commentInfo?.count, shortIndex,
            c?.takeIf { shortIndex != null }?.rows?.size ?: 0)
        // Navigation is observed directly. A player state change must not enumerate every card again.
        val actions = offers(nav)
        control.batch {
            commandOffers.publish { actions }
            publishAvailability()
        }
    }

    private fun publishAvailability() {
        val play = active
        val queue = collections[play?.containerId]
        val next = if (queue == null || play == null || operation != null) {
            QueueAvailability(play?.sessionId)
        } else if (queue.shorts) {
            val index = queue.rows.indexOfFirst { it.id == play.contentId }
            QueueAvailability(play.sessionId, index >= 0 && (index < queue.rows.lastIndex || queue.cursor != null), index > 0)
        } else {
            queue.recommendations?.availability(play.sessionId, play.contentId) ?: QueueAvailability(play.sessionId)
        }
        if (next != queueAvailability.value) queueAvailability.publish(next)
    }

    private fun offers(nav: Navigation): List<Offer> = buildList {
        roots.keys.forEach { add(Offer.root(it)) }
        val play = active
        if (nav.modal == null && play?.kind == PlayKind.VIDEO && operation == null && current(nav.context)?.shorts != true) {
            add(Offer.to(Address.FEED, Group.PLAYER, Action.EXPAND, Binding(session = play.sessionId)))
        }
        val c = current(nav.context) ?: return@buildList
        val owner = base(nav.context) ?: c
        val binding = Binding(scope = nav.scope, collection = c.id)
        fun action(action: Action, id: String? = null, b: Binding = binding) =
            add(Offer.to(Address.FEED, Group.FEED, action, b, id))
        for (section in owner.sections) {
            if (section.id != owner.selected) action(Action.SELECT_SECTION, section.id, binding.copy(collection = owner.id))
        }
        val playingHere = active?.containerId == c.id || operation?.queue === c
        if (c.state != LoadState.LOADING) {
            if (c.state == LoadState.ERROR) action(Action.RETRY)
            else if (c.request.kind != ContextKind.SEARCH && !(c.shorts && playingHere)) action(Action.REFRESH)
            if (c.state == LoadState.READY && c.cursor != null && !(c.shorts && playingHere)) action(Action.LOAD_MORE)
        }
        if (media.supportsVideo && c.shorts && c.rows.isNotEmpty() && !playingHere && nav.context != Modal.SHORT_VIEW.name) action(Action.START_SHORTS)
        if (c.commentInfo != null && play?.containerId == c.id && nav.context == Modal.WATCH.name && operation == null) {
            if (c.commentsOpen) {
                action(Action.CLOSE_COMMENTS)
                val child = collections[c.commentsId]
                if (child?.state == LoadState.READY && child.cursor != null) action(Action.MORE_COMMENTS)
                if (child?.state == LoadState.ERROR) action(Action.RETRY_COMMENTS)
            } else action(Action.OPEN_COMMENTS)
        }
        val rows = items(c.id)
        val visibleRows = if (c.shorts) listOfNotNull(rows.find { it.id == play?.contentId } ?: rows.firstOrNull())
            else rows
        val authorIds = visibleRows.mapNotNullTo(linkedSetOf()) { it.channelId }
        c.current?.let(::decorate)?.channelId?.let(authorIds::add)
        authorIds.forEach { action(Action.OPEN_CHANNEL, it) }
        for (row in visibleRows) {
            if (!media.supportsVideo) break
            val action = when {
                row.kind == ContentKind.PLAYLIST && row.playlist != null && media.supportsPlaylist -> Action.PLAY_PLAYLIST
                row.kind in setOf(ContentKind.VIDEO, ContentKind.SHORT) -> Action.PLAY
                else -> continue
            }
            if (c.shorts && playingHere) continue
            val recipient = Delivery.Fixed(Input.Text(row.id))
            add(Offer(Group.FEED, action, row.id, binding,
                listOf(Recipient(Address.FEED, recipient), Recipient(Address.MEDIA, recipient)), Address.MEDIA))
        }
    }

    private fun load(c: Collection, append: Boolean = false): Deferred<Outcome> {
        c.load?.let { if (c.state == LoadState.LOADING && c.retryAppend == append) return it }
        val cursor = if (append) c.cursor else null
        c.load?.cancel()
        val revision = ++c.revision
        val request = c.request
        c.state = LoadState.LOADING
        c.retryAppend = append
        c.error = null
        val task = scope.async(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            try {
                val page = net.collection(request, cursor)
                if (collections[c.id] !== c || c.revision != revision) return@async Rejected("Загрузка заменена")
                applyPage(c, page, append, cursor)
                Accepted()
            } catch (_: CancellationException) {
                Rejected("Загрузка отменена")
            } catch (error: Exception) {
                if (collections[c.id] !== c || c.revision != revision) return@async Rejected("Загрузка заменена")
                val message = if (error is ProviderFailure) error.message.orEmpty() else "Ошибка соединения с YouTube"
                c.state = LoadState.ERROR
                c.error = message
                lastLoadFailure = c.id
                supervisor.record(Address.FEED, message, request.contentId)
                Rejected(message, retryable = true)
            } finally {
                if (collections[c.id] === c && c.revision == revision) {
                    c.load = null
                    if (c.state == LoadState.LOADING) c.state = if (c.rows.isEmpty()) LoadState.IDLE else LoadState.READY
                    publish()
                }
            }
        }
        c.load = task
        publish()
        task.start()
        return task
    }

    private fun applyPage(c: Collection, page: Page, append: Boolean, cursor: Cursor?) {
        require(page.continuation == null || page.continuation.context == c.request)
        metadataRevision++
        if (!append) {
            if (c.rows.isNotEmpty() || c.current != null) pruneNeeded = true
            c.cursors.clear()
        }
        if (cursor != null) c.cursors.add(cursor)
        val previous = if (append) emptyMap() else c.rows.associateBy { it.id }
        val result = linkedMapOf<String, ContentRow>()
        if (append) c.rows.forEach { result[it.id] = it }
        c.seed?.let { result[it.id] = it }
        for (incoming in page.rows) {
            val row = incoming.copy(images = incoming.images.snapshotList())
            rememberMetadata(row)
            result[row.id] = merge(row, result[row.id] ?: previous[row.id])
        }
        c.rows = result.values.toList()
        c.cursor = page.continuation?.takeUnless(c.cursors::contains)
        if (page.continuation != null && c.cursor == null) {
            supervisor.record(Address.FEED, "Источник повторил курсор, подгрузка остановлена", c.request.contentId)
        }
        c.state = LoadState.READY
        c.count = page.count ?: c.count
        c.channel = page.channel ?: c.channel
        c.current = page.current?.let { current ->
            rememberMetadata(current)
            merge(current, c.current)
        } ?: c.current
        if (!append) {
            c.recommendations?.links = page.playback
            c.commentInfo = page.comments
            if (page.sections.isNotEmpty() || c.request.kind == ContextKind.CHANNEL) {
                val allowed = page.sections.associateBy { it.id }
                val removed = c.children.filter { (key, child) -> allowed[key]?.request != collections[child]?.request }.keys
                removed.forEach { key -> c.children.remove(key)?.let(::drop) }
                c.sections = page.sections.toList()
                c.selected = c.selected?.takeIf(allowed::containsKey) ?: page.defaultSection
            }
        }
    }

    private fun merge(new: ContentRow, previous: ContentRow?): ContentRow =
        if (previous == null || new.id != previous.id) new else new.copy(
            title = new.title.ifEmpty { previous.title }, channelId = new.channelId ?: previous.channelId,
            channelName = new.channelName.ifEmpty { previous.channelName }, thumbnail = new.thumbnail ?: previous.thumbnail,
            channelAvatar = new.channelAvatar ?: previous.channelAvatar,
        )

    fun replace(query: String, page: Page) {
        val request = RequestContext(ContextKind.SEARCH, query = query)
        require(page.rows.all { it.id.isNotBlank() && it.kind in setOf(ContentKind.VIDEO, ContentKind.SHORT) })
        require(page.continuation == null || page.continuation.context == request)
        val new = create(request, Retention.SOURCE)
        applyPage(new, page, false, null)
        val old = search
        search = new.id
        old?.let(::drop)
        publish()
    }

    private fun drop(id: Long) {
        val c = collections.remove(id) ?: return
        pruneNeeded = true
        c.load?.cancel()
        collections.values.filter { it.owner == id }.map { it.id }.forEach(::drop)
    }

    private fun prune() {
        val retained = setOf(active?.containerId, suspended?.containerId, operation?.queue?.id)
        collections.values.filter { it.retention == Retention.SESSION && it.id !in retained }.map { it.id }.forEach(::drop)
    }

    private fun pruneCatalog() {
        val retained = buildSet {
            for (collection in collections.values) {
                fun retain(row: ContentRow) { add(row.kind to row.id) }
                collection.rows.forEach(::retain)
                collection.current?.let(::retain)
                collection.recommendations?.forEachVisit(::retain)
            }
        }
        catalog.keys.retainAll(retained)
    }

    private fun onNavigation(next: Navigation, previous: Navigation) {
        val path = next.path.map { it.context }.toSet()
        routes.keys.retainAll(path)
        trimChannels()
        if (next.context != Modal.SHORT_VIEW.name) shortModal = null
        if (next.context != Modal.WATCH.name) collections[watch()]?.commentsOpen = false
        val current = current(next.context)
        val playIntent = intent
        publish()
        if (next.modal != null || current == null) return
        val loading = if (current.state in setOf(LoadState.IDLE, LoadState.LOADING)) load(current, current.retryAppend) else null
        val startsShorts = media.supportsVideo && current.shorts && previous.modal == null
        if (loading != null || startsShorts) {
            val task = scope.async {
                val result = loading?.await() ?: Accepted()
                if (result is Accepted && startsShorts && intent == playIntent &&
                    next.revision == control.navigationSnapshot().revision) startShorts() else result
            }
            control.trackNavigation(next.revision, task)
        }
    }

    suspend fun startShorts(): Outcome {
        val c = current()?.takeIf { it.shorts } ?: return Rejected("Shorts недоступны")
        val command = control.snapshot().commands.firstOrNull {
            it.offer.action == Action.PLAY && it.offer.binding?.collection == c.id
        } ?: return Rejected("Shorts недоступны")
        return control.activate(command)
    }

    override fun prepare(command: Command, dispatch: Dispatch): Preparation {
        val offer = command.offer
        if (offer.action !in setOf(Action.PLAY, Action.PLAY_PLAYLIST)) return Preparation.Ready
        val source = current()?.takeIf { it.id == offer.binding?.collection }
        val selected = source?.rows?.find { it.id == offer.contentId }
        if (source == null || selected == null) return Preparation.Denied("Карточка больше недоступна")
        val playlist = selected.playlist.takeIf { offer.action == Action.PLAY_PLAYLIST }
        val row = playlist?.watchItem() ?: selected
        val short = row.kind == ContentKind.SHORT
        val fromWatch = control.navigationSnapshot().context == Modal.WATCH.name
        val queue = when {
            short && source.shorts -> source
            short -> create(RequestContext(ContextKind.SHORT_LIBRARY, contentId = row.id, occurrence = row.occurrence),
                Retention.SESSION, source.id, shorts = true).also { it.seed = row; it.rows = listOf(row) }
            else -> create(watchRequest(row), Retention.SESSION, if (fromWatch) source.parent else source.id).also {
                it.current = row
                if (playlist == null) {
                    val history = RecommendationHistory()
                    val previous = source.current
                    val visits = source.recommendations
                    if (fromWatch && active?.containerId == source.id && previous != null &&
                        visits != null && previous.id != row.id) history.branchFrom(visits, previous)
                    it.recommendations = history
                }
            }
        }
        intent++
        collections[watch()]?.commentsOpen = false
        val selection = Operation.Selection(dispatch, queue, source.id, fromWatch)
        operation = selection
        receipt = Receipt(dispatch, source.id, selected.id, queue.id)
        prune()
        control.batch {
            if (short && !source.shorts) {
                val returnWatch = ordinary()?.containerId
                shortModal = queue.id
                control.openModal(Modal.SHORT_VIEW, queue.id.toString(),
                    if (fromWatch) ({ ordinary()?.containerId == returnWatch }) else null)
            } else if (!short && control.navigationSnapshot().context != Modal.WATCH.name) {
                control.openModal(Modal.WATCH, "WATCH")
            }
            selection.launch = Launch(row.id, if (short) PlayKind.SHORT else PlayKind.VIDEO,
                queue.id, control.navigationSnapshot().scope, playlist)
            publish()
        }
        return Preparation.Ready
    }

    override fun readLaunch(dispatch: Dispatch): Launch? = (operation as? Operation.Selection)
        ?.takeIf { it.dispatch === dispatch }?.launch
        ?.takeIf { it.kind != PlayKind.SHORT || it.scope == control.navigationSnapshot().scope }

    override fun isCurrent(dispatch: Dispatch): Boolean = operation?.dispatch === dispatch

    private fun watchRequest(row: ContentRow) = RequestContext(ContextKind.WATCH, contentId = row.id, occurrence = row.occurrence)

    override suspend fun requestAdjacent(action: Action, sessionId: Long, dispatch: Dispatch): Launch? {
        val play = active?.takeIf { it.sessionId == sessionId } ?: return null
        val queue = collections[play.containerId]?.takeIf { it.shorts || it.recommendations != null } ?: return null
        val forward = action == Action.NEXT
        if (operation != null || action !in setOf(Action.NEXT, Action.PREVIOUS)) return null
        val step = Operation.Adjacent(dispatch, queue, play, action)
        operation = step
        publish()
        try {
            val row = if (queue.shorts) {
                var selected: ContentRow? = null
                for (page in 0..8) {
                    val index = queue.rows.indexOfFirst { it.id == play.contentId }
                    if (index < 0) break
                    selected = queue.rows.getOrNull(index + if (forward) 1 else -1)
                    if (selected != null || !forward || page == 8 || queue.cursor == null) break
                    if (load(queue, true).await() is Rejected || operation !== step) break
                }
                selected
            } else queue.recommendations?.destination(action)
            if (operation !== step || row == null || row.id == play.contentId) return null
            step.row = row
            return Launch(row.id, play.kind, queue.id, control.navigationSnapshot().scope, sessionId = sessionId)
        } finally {
            if (step.row == null && operation === step) {
                operation = null
                publish()
            }
        }
    }

    private fun onMedia(event: MediaEvent) {
        control.batch {
            val pending = operation
            val previous = active
            var confirmed: PlayContext? = null
            if (event is MediaEvent.Settled && pending?.dispatch === event.dispatch) {
                val session = event.active
                if (event.result is Accepted && session != null && session.containerId == pending.queue.id) {
                    val source = when (pending) {
                        is Operation.Selection -> pending.queue.parent ?: pending.sourceId
                        is Operation.Adjacent -> {
                            val row = pending.row
                            if (row != null && !pending.queue.shorts) commitAdjacent(pending, row)
                            pending.play.sourceId
                        }
                    }
                    confirmed = PlayContext(session.containerId, source, session.sessionId, session.contentId, session.kind)
                }
                if (event.result !is Rejected || !event.result.retryable || pending !is Operation.Adjacent) operation = null
                if (event.result is Rejected && pending is Operation.Selection) {
                    if (pending.queue.shorts && previous?.kind != PlayKind.SHORT) control.dismissModal(Modal.SHORT_VIEW)
                    if (!pending.queue.shorts && (!pending.fromWatch || ordinary() == null)) control.dismissModal(Modal.WATCH)
                }
            }
            if (event is MediaEvent.PlaylistItem) {
                val c = collections[event.active.containerId]
                if (pending != null || previous == null || previous.containerId != event.active.containerId ||
                    c == null || c.shorts || c.recommendations != null || event.item.id != event.active.contentId) return@batch
                updateWatch(c, event.item)
                confirmed = previous.copy(sessionId = event.active.sessionId, contentId = event.active.contentId)
            }
            if (event is MediaEvent.Lifetime) {
                if (pending is Operation.Adjacent && (event.cancelledDispatch === pending.dispatch ||
                    event.active?.sessionId != pending.play.sessionId) && pending.queue.shorts) {
                    pending.queue.load?.cancel()
                }
                if (event.cause == LifetimeCause.STOPPED || event.cancelledDispatch != null && operation?.dispatch === event.cancelledDispatch ||
                    pending is Operation.Adjacent && event.active?.sessionId != pending.play.sessionId) {
                    operation = null
                    receipt = null
                }
                if (event.cause == LifetimeCause.STOPPED) {
                    intent++
                    control.dismissModal(Modal.WATCH)
                    control.dismissModal(Modal.SHORT_VIEW)
                }
                if (event.cause == LifetimeCause.SHORT_CLOSED && event.explicit && control.navigationSnapshot().context == Modal.SHORT_VIEW.name) {
                    control.back()
                }
            }
            val known = listOfNotNull(confirmed, active, suspended)
            fun match(session: SessionRef?) = session?.let { s -> known.find {
                it.containerId == s.containerId && it.contentId == s.contentId && it.sessionId == s.sessionId
            } }
            active = match(event.active)
            suspended = match(event.suspended)
            prune()
            publish()
        }
    }

    private fun commitAdjacent(step: Operation.Adjacent, row: ContentRow) {
        val queue = step.queue
        queue.current?.let { queue.recommendations?.confirm(step.action, it, row) }
        updateWatch(queue, row)
    }

    private fun updateWatch(queue: Collection, row: ContentRow) {
        metadataRevision++
        pruneNeeded = true
        queue.commentsId?.let(::drop)
        queue.commentsId = null
        queue.commentsOpen = false
        queue.commentInfo = null
        queue.load?.cancel()
        queue.load = null
        queue.state = LoadState.IDLE
        queue.current = row
        rememberMetadata(row)
        queue.request = watchRequest(row)
        queue.rows = emptyList()
        queue.cursor = null
        queue.count = null
        load(queue)
    }

    override suspend fun execute(action: Action, value: Input?, command: Command, dispatch: Dispatch): Outcome {
        val id = (value as? Input.Text)?.value
        val binding = command.offer.binding
        if (action == Action.PLAY || action == Action.PLAY_PLAYLIST) {
            val ticket = receipt?.takeIf { it.dispatch === dispatch && it.source == binding?.collection && it.content == id }
                ?: return Rejected("PLAY не подготовлен")
            receipt = null
            val queue = collections[ticket.queue] ?: return Rejected("Коллекция уже закрыта")
            if (queue.state == LoadState.IDLE) load(queue)
            return Accepted()
        }
        if (!control.isAvailable(command)) return Rejected("Команда ленты устарела")
        if (action == Action.EXPAND) {
            val play = active?.takeIf { it.kind == PlayKind.VIDEO && it.sessionId == binding?.session }
                ?: return Rejected("Сессия завершена")
            collections[play.containerId]?.parent = current()?.id
            return if (control.openModal(Modal.WATCH, "WATCH")) Accepted() else Rejected("Окно уже открыто")
        }
        val nav = control.navigationSnapshot()
        val c = current() ?: return Rejected("Коллекция закрыта")
        if (binding?.scope != nav.scope) return Rejected("Представление изменилось")
        if (action == Action.SELECT_SECTION) return selectSection(base(nav.context), binding.collection, id)
        if (binding.collection != c.id) return Rejected("Коллекция изменена")
        return when (action) {
            Action.REFRESH -> load(c).await()
            Action.LOAD_MORE -> load(c, append = true).await()
            Action.RETRY -> load(c, c.retryAppend).await()
            Action.START_SHORTS -> startShorts()
            Action.OPEN_CHANNEL -> openChannel(requireNotNull(id))
            Action.OPEN_COMMENTS -> openComments(c)
            Action.CLOSE_COMMENTS -> { c.commentsOpen = false; publish(); Accepted() }
            Action.MORE_COMMENTS, Action.RETRY_COMMENTS -> {
                val child = collections[c.commentsId] ?: return Rejected("Комментарии закрыты")
                load(child, action == Action.MORE_COMMENTS || child.retryAppend).await()
            }
            else -> Rejected("Неизвестная команда ленты")
        }
    }

    // Evict only idle routes. A retained source can be a tab owned by the channel.
    private fun trimChannels() {
        if (channels.size <= CHANNEL_CACHE_SIZE) return
        val pinned = routes.values.toMutableSet()
        fun pin(id: Long?) {
            val c = collections[id] ?: return
            pinned.add(c.owner ?: c.id)
        }
        for (play in listOfNotNull(active, suspended)) {
            pin(play.containerId)
            pin(play.sourceId)
            pin(collections[play.containerId]?.parent)
        }
        pin(operation?.queue?.id)
        pin((operation as? Operation.Selection)?.sourceId)
        val iterator = channels.values.iterator()
        while (channels.size > CHANNEL_CACHE_SIZE && iterator.hasNext()) {
            val id = iterator.next()
            if (id in pinned) continue
            iterator.remove()
            drop(id)
        }
    }

    private suspend fun openChannel(id: String): Outcome {
        val parent = channels.remove(id) ?: create(RequestContext(ContextKind.CHANNEL, channelId = id), Retention.CACHE).id
        channels[id] = parent
        val route = "CHANNEL:${++serial}"
        routes[route] = parent
        val watch = ordinary()?.containerId?.takeIf { control.navigationSnapshot().context == Modal.WATCH.name }
        val moved = control.push(route, parent.toString(), if (control.navigationSnapshot().modal != null) ({
            watch != null && ordinary()?.containerId == watch && active?.kind == PlayKind.VIDEO && operation == null
        }) else null)
        if (!moved) {
            routes.remove(route)
            return Rejected("Канал недоступен")
        }
        return control.navigationSettled()
    }

    private suspend fun selectSection(owner: Collection?, expectedOwner: Long?, id: String?): Outcome {
        val section = owner?.takeIf { it.id == expectedOwner }?.sections?.find { it.id == id }
            ?: return Rejected("Вкладка недоступна")
        requireNotNull(owner)
        control.batch {
            owner.selected = section.id
            val target = if (section.request == owner.request) owner.id else owner.children.getOrPut(section.id) {
                create(section.request, Retention.CHILD, owner.id, owner.id, section.shorts).id
            }
            control.setViewKey(target.toString())
            publish()
        }
        return control.navigationSettled()
    }

    private suspend fun openComments(c: Collection): Outcome {
        val info = c.commentInfo ?: return Rejected("Комментарии недоступны")
        val child = collections[c.commentsId] ?: create(info.request, Retention.CHILD, c.id, c.id).also { c.commentsId = it.id }
        c.commentsOpen = true
        publish()
        return if (child.state == LoadState.IDLE) load(child).await() else Accepted()
    }
}
