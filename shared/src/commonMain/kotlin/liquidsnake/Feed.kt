package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.collections.immutable.toPersistentHashMap

// Optional local source. History never has a continuation, account or network request.
interface LocalHistory {
    val entries: StateFlow<List<HistoryRow>>
    suspend fun remove(videoId:String?): Boolean
}

data class HistoryRow(val videoId:String, val title:String, val channel:String,
                      val thumbnail:String?, val shortClip:Boolean, val progress:Double)

private val removeHistory = Address.FEED.action("REMOVE_HISTORY")
private val clearHistory = Address.FEED.action("CLEAR_HISTORY")

private const val CHANNEL_CACHE_SIZE = 12

enum class Retention { CACHE, SOURCE, SESSION, CHILD }
enum class LoadState { IDLE, LOADING, READY, ERROR }

data class SectionMenu(val sections: List<Section>, val selected: String?)
data class CollectionView(
    val id: Long, val request: RequestContext, val retention: Retention, val parent: Long?,
    val rows: List<ContentRow>, val menus: List<SectionMenu>, val continuation: Cursor?,
    val state: LoadState, val error: String?, val channel: Channel?,
    val fromLastVideo: Boolean = false,
    val suggestSearch: Boolean = false,
)
data class NoticeInbox(val rows:List<PersonalNotice> = emptyList(), val available:Boolean = false,
                       val loading:Boolean = false, val failed:Boolean = false)
data class FeedView(
    val collection: CollectionView? = null, val current: ContentRow? = null,
    val comments: CollectionView? = null, val commentsCount: Int? = null,
    val shortsIndex: Int? = null, val shortsCount: Int = 0,
    val shortDetailsLoading: Boolean = false, val shortDescription: String = "",
    val shortChannel: Channel? = null, val channelInfoState: LoadState = LoadState.IDLE,
    val channelInfoError: String? = null,
    val shortPreview: ContentRow? = null,
    val accountEpoch: Long = 1, val publicShelf: Boolean = false,
    val replay: ContentRow? = null, val commentPreview: ContentRow? = null,
    val chatOpen:Boolean = false,val chatLines:List<LiveLine> = emptyList(),val chatError:String = "",
    val blocked:Boolean = false,
    val notices:NoticeInbox = NoticeInbox(),
    val progress:Map<String,Double> = emptyMap(),
)

internal class Feed(private val scope: CoroutineScope, private val rememberLastVideo: Boolean,
                    private val preloadShorts: Boolean = false,
                    private val localHistory:LocalHistory? = null) : CollectionSource, Executor, CommandProvider, Recoverable, SettingsOwner {
    override val address = Address.FEED
    private class Collection(
        val id: Long, var request: RequestContext, val retention: Retention,
        val parent: Long? = null, val owner: Long? = null, val shorts: Boolean = false,
    ) {
        var rows = emptyList<ContentRow>()
        var snapshotRevision = -1L
        var snapshotRows = emptyList<ContentRow>()
        var cursor: Cursor? = null
        val cursors = mutableSetOf<Cursor>()
        val recommendationSeeds = mutableSetOf<String>()
        var relatedCursor: Cursor? = null
        var state = LoadState.IDLE
        var suggestSearch = false
        var pendingSource: SourceChange? = null
        var error: String? = null
        var load: Deferred<Outcome>? = null
        var retryAppend = false
        var retryRefresh = false
        var prepared: Page? = null
        var preparing: Job? = null
        var revision = 0L
        var sections = emptyList<Section>()
        var defaultSection: String? = null
        val children = mutableMapOf<String, Long>()
        var channel: Channel? = null
        var current: ContentRow? = null
        var links: PlaybackLinks? = null
        var focused: String? = null
        var lastShort: String? = null
        var shortDescription = ""
        var authorJob: Job? = null
        var detailsLoading = false
        var ahead: Job? = null
        var warm: Job? = null
        var titles:Job? = null
        var commentInfo: Comments? = null
        var commentsId: Long? = null
        var count: Int? = null
        var seed: ContentRow? = null
    }

    private val collections = linkedMapOf<Long, Collection>()
    private val roots = linkedMapOf<String, Long>()
    private val channels = linkedMapOf<String, Long>()
    private var metadataRevision = 0L
    private var pruneNeeded = false
    private val catalog = mutableMapOf<Pair<ContentKind, String>, ContentRow>()
    private var search: Long? = null
    private var replay: ContentRow? = null
    private var epoch = 1L
    private var confirmedWatch: Long? = null
    private var suggestions: Collection? = null
    private var homeNudge = false
    private lateinit var readLast: Port<Unit, String?>
    private lateinit var writeLast: Port<String, Unit>
    private var restoring: Job? = null
    private var initialHome: Long? = null
    private var warming: Job? = null
    private var saving: Job? = null
    private val browse get() = control.browse
    private var pinned = emptySet<Long>()
    private var serial = 0L
    private var lastLoadFailure: Long? = null
    private lateinit var pageRequest: Port<PageRequest, Page>
    private lateinit var noticeRequest: Port<Unit,List<PersonalNotice>?>
    private lateinit var control: Control
    private lateinit var net: Net
    private lateinit var supervisor: Supervisor
    private val view = MutableStateFlow(FeedView())
    private var historyUpdates:Job? = null
    private var historyProgress:Map<String,Double> = emptyMap()

    private fun updateHistory(list:Collection, records:List<HistoryRow>) {
        val entries = records.asSequence().filter { videoId.matches(it.videoId) && it.progress.isFinite() }
            .distinctBy { it.videoId }.take(1000).toList()
        list.rows = entries.map {
            ContentRow(it.videoId,if (it.shortClip) ContentKind.SHORT else ContentKind.VIDEO,
                title=it.title,channelName=it.channel,thumbnail=it.thumbnail)
        }.snapshotList()
        list.state = LoadState.READY
        historyProgress = entries.associate { it.videoId to it.progress.coerceIn(0.0,1.0) }.toPersistentHashMap()
        publish()
    }
    override val snapshots = view.asStateFlow()
    private val collectionPublisher = Publication(Unit)
    override val changes = collectionPublisher.updates
    private val offerPublisher = Publication<OfferSelector>({ emptyList() })
    override val commandOffers = offerPublisher.updates

    private lateinit var readOptions: Port<Unit,String?>
    private lateinit var writeOptions: Port<String,Unit>
    private lateinit var titleRequest: Port<List<String>,Map<String,String>>
    private lateinit var chatRequest: Port<ChatQuery,ChatBatch>
    private var options = FeedOptions()
    private val optionChanges = Publication<SettingValues>(options)
    override val settingValues = optionChanges.updates
    override val settingActions = setOf(originalTitles,clearBlocked)
    private val titles = linkedMapOf<String,String>()
    private var optionsBusy = false
    private class Chat(val id:Long, val video:String, val epoch:Long) {
        var room = ""
        var lines = emptyList<LiveLine>()
        var error = ""
        var job:Job? = null
    }
    private var chat:Chat? = null

    private fun closeChat() {
        chat?.job?.cancel()
        chat = null
    }

    private fun openChat(c:Collection, video:String) {
        closeChat()
        val session = Chat(c.id,video,epoch)
        chat = session
        publish()
        session.job = scope.launch {
            var next = ""
            try {
                while (session === chat && current() === c && epoch == session.epoch) {
                    val result = chatRequest(ChatQuery(video,session.epoch,session.room,next),Dispatch())
                    if (session !== chat || epoch != session.epoch || c.current?.id != video) break
                    session.room = result.room
                    session.lines = (session.lines + result.lines).distinctBy { it.key }.takeLast(150)
                    next = result.next
                    if (next.isBlank()) {
                        session.room = ""
                        session.error = "Трансляция завершена."
                    }
                    publish()
                    if (next.isBlank()) break
                    kotlinx.coroutines.delay(result.wait)
                }
            } catch (e:CancellationException) { throw e }
              catch (e:Exception) {
                if (session === chat) {
                    session.room = ""
                    session.error = (e as? ProviderFailure)?.message ?: "Не удалось обновить чат."
                    publish()
                }
            }
        }
    }

    override suspend fun updateSetting(message: Message<SettingChange>): Outcome {
        if (message.from != Settings.ID) return Rejected("Настройка недоступна")
        val enabled = (message.body.value as? Input.Toggle)?.enabled ?: return Rejected("Нет значения")
        return when(message.body.action) {
            originalTitles -> storeOptions(options.copy(original=enabled),message.dispatch)
            clearBlocked -> if (!enabled) storeOptions(options.copy(blocked=emptySet()),message.dispatch)
                else Rejected("Неверное действие")
            else -> Rejected("Настройка недоступна")
        }
    }

    private suspend fun storeOptions(next:FeedOptions,dispatch:Dispatch):Outcome {
        if (optionsBusy) return Rejected("Настройки сохраняются")
        optionsBusy = true
        try {
            writeOptions(next.encoded(),dispatch)
            options = next
            optionChanges.publish(options)
            publish()
            return Accepted()
        } finally { optionsBusy = false }
    }

    private fun resolveTitles(c:Collection) {
        if (!options.original || !net.accountSession.authenticated || c.titles?.isActive == true) return
        val ids = (listOfNotNull(c.current)+c.rows.asReversed()).filter {
            it.kind in setOf(ContentKind.VIDEO,ContentKind.SHORT) && it.originalTitle.isBlank() && it.id !in titles
        }.map { it.id }.distinct().take(50)
        if (ids.isEmpty()) return
        val owner = epoch
        c.titles = scope.launch {
            try {
                val response = titleRequest(ids,Dispatch())
                if (owner != epoch || collections[c.id] !== c) return@launch
                titles.putAll(response)
                while (titles.size > 500) titles.remove(titles.keys.first())
                publish()
            } catch(e:CancellationException) { throw e }
              catch(_:Exception) { supervisor.record(address,"Оригинальные названия недоступны") }
        }
    }

    private fun displayed(row:ContentRow):ContentRow {
        if (!options.original) return row
        val name = row.originalTitle.ifBlank { titles[row.id].orEmpty() }
        return if (name.isEmpty() || name == row.title) row else row.copy(title=name)
    }

    private fun warmSections(c:Collection) {
        if (!preloadShorts || c.request.kind != ContextKind.CHANNEL || c.state != LoadState.READY ||
            c.warm?.isActive == true || base(control.navigationSnapshot().context) !== c) return
        c.warm = scope.launch {
            for (section in c.sections) {
                if (collections[c.id] !== c || base(control.navigationSnapshot().context) !== c) break
                if (section.request == c.request) continue
                val id = c.children.getOrPut(section.id) {
                    create(section.request,Retention.CHILD,c.id,c.id,section.shorts).id
                }
                val child = collections[id] ?: continue
                if (child.state == LoadState.IDLE) load(child,speculative=true).join()
            }
        }
    }

    override fun connect(links: Links) {
        net = links.require(Address.NET)
        pageRequest = links.port(net, Net::page)
        noticeRequest = links.port(net,Net::notifications)
        val storage = links.require<PersistentStorage>(Address.PERSISTENT_STORAGE)
        readOptions = links.port(storage,PersistentStorage::readOptions)
        writeOptions = links.port(storage,PersistentStorage::writeOptions)
        titleRequest = links.port(net,Net::titles)
        chatRequest = links.port(net,Net::live)
        readLast = links.port(storage, PersistentStorage::read)
        writeLast = links.port(storage, PersistentStorage::write)
        control = links.require(Address.CONTROL)
        supervisor = links.require(Address.SUPERVISOR)
        links.observe(control.navigationChanges) { onNavigation(it.next) }
        links.observe(net.sourceChanges) { change -> sourceChanged(change) }
        links.observe(net.commandOffers) {
            if (roots.isNotEmpty()) {
                if (epoch != net.accountSession.id) switchAccount() else publish()
            }
        }
    }

    private fun sourceChanged(change: SourceChange) {
        if (!net.sharedWebSession && !net.accountSession.authenticated) return
        if (net.youtubeFeeds && change.feed == VideoFeed.HOME) {
            clearNotices()
            if (!change.cleared) updateNotices(control.navigationSnapshot())
            publish()
        }
        val root = collections[roots[change.feed.name]] ?: return
        if (root.id in pinned) {
            // Keep the active sequence intact until its owner releases it.
            if (net.sharedWebSession) root.pendingSource = change
            return
        }
        root.pendingSource = null
        root.prepared = null
        if (net.sharedWebSession || change.cleared) {
            if (net.sharedWebSession && change.feed == VideoFeed.HOME) {
                restoring?.cancel()
                warming?.cancel()
                replaceSuggestions(null, emptyList(), null)
            }
            root.revision++
            root.load?.cancel()
            root.load = null
            root.preparing?.cancel()
            root.preparing = null
            root.error = null
            val suggest = change.cleared && change.noGuestCookies && !net.accountSession.authenticated &&
                change.feed == VideoFeed.HOME
            applyPage(root,Page(emptyList(),suggestSearch=suggest),false,null)
        }
        // Clearing a session must not immediately contact the site again.
        if (change.cleared) publish() else load(root,refresh=true,replaceSource=true)
    }

    private fun switchAccount() {
        clearNotices()
        closeChat()
        titles.clear()
        collections.values.forEach { it.titles?.cancel() }
        inboxPoll?.cancel()
        inboxScope = null
        epoch = net.accountSession.id
        restoring?.cancel()
        saving?.cancel()
        replay = null
        initialHome = null
        homeNudge = false
        confirmedWatch = null
        replaceSuggestions(null, emptyList(), null)
        warming?.cancel()
        collections.values.filter { it.request.kind == ContextKind.SHORT_LIBRARY }.map { it.id }.forEach(::drop)
        val fresh = listOf(ContextKind.HOME,ContextKind.SUBSCRIPTIONS,ContextKind.SHORTS).map { kind ->
            roots[kind.name]?.let(::drop)
            create(RequestContext(kind),Retention.CACHE,shorts = kind == ContextKind.SHORTS)
                .also { roots[kind.name] = it.id }
        }
        control.batch {
            publish()
            val home = load(fresh[0])
            load(fresh[1])
            val clips = fresh[2]
            if (current() === clips) load(clips)
            else if (preloadShorts) warming = scope.launch {
                home.join()
                if (collections[clips.id] === clips && clips.state == LoadState.IDLE)
                    load(clips,speculative=true).join()
            }
        }
        updateInbox(control.navigationSnapshot())
    }

    override suspend fun init() {
        if (preloadShorts) {
            options = try { FeedOptions.parse(readOptions(Unit)) }
                catch (e:CancellationException) { throw e }
                catch (_:Exception) { FeedOptions() }
            optionChanges.publish(options)
        }
        epoch = net.accountSession.id
        roots["HOME"] = create(RequestContext(ContextKind.HOME), Retention.CACHE).id
        roots["SUBSCRIPTIONS"] = create(RequestContext(ContextKind.SUBSCRIPTIONS), Retention.CACHE).id
        roots["SHORTS"] = create(RequestContext(ContextKind.SHORTS), Retention.CACHE, shorts = true).id
        localHistory?.let { source ->
            val list = create(RequestContext(ContextKind.LIBRARY),Retention.CACHE)
            list.state = LoadState.READY
            roots["LIBRARY"] = list.id
            historyUpdates = scope.launch {
                source.entries.collect { updateHistory(list,it) }
            }
        }
        publish()
        val home = current() ?: return
        val restoreGuest = rememberLastVideo && !net.accountSession.authenticated
        if (net.accountSession.authenticated) load(collections.getValue(roots.getValue("SUBSCRIPTIONS")))
        if (restoreGuest) initialHome = home.revision + 1
        val initial = load(home)
        val initialRevision = home.revision
        if (preloadShorts) warming = scope.launch {
            initial.join()
            val clips = collections[roots["SHORTS"]] ?: return@launch
            if (clips.state == LoadState.IDLE && (home.state == LoadState.READY || homeNudge)) {
                load(clips, speculative = true).join()
            }
        }
        if (restoreGuest) restoring = scope.launch {
            try {
                restoreHome(home, initial, initialRevision)
            } finally {
                initialHome = null
                publish()
            }
        }
    }

    private suspend fun restoreHome(home: Collection, initial: Deferred<Outcome>, initialRevision: Long) {
        initial.join()
        if (home.suggestSearch) return
        // The real HOME always wins. Do not open WATCH or create a playback session.
        fun eligible() = collections[home.id] === home && home.revision == initialRevision &&
            confirmedWatch == null && home.rows.isEmpty() && (homeNudge || home.state == LoadState.READY)
        try {
            val id = readLast(Unit)?.takeIf(videoId::matches) ?: return
            if (collections[home.id] !== home || confirmedWatch != null || net.accountSession.authenticated) return
            replay = ContentRow(id,ContentKind.VIDEO)
            publish()
            if (!eligible()) return
            val request = RequestContext(ContextKind.WATCH, contentId = id)
            val page = pageRequest(PageRequest(request), Dispatch())
            if (!eligible()) return
            page.current?.takeIf { it.id == id }?.let { replay = it }
            if (page.rows.isEmpty()) return
            replaceSuggestions(request, page.rows, page.continuation)
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { supervisor.record(Address.FEED, "Не удалось восстановить рекомендации") }
    }

    private var foreground = true
    private var inboxPoll:Job? = null
    private var inboxScope:Long? = null
    private var notices = NoticeInbox()
    private var noticeScope:Long? = null
    private var noticeJob:Deferred<Outcome>? = null

    private fun clearNotices() {
        noticeJob?.cancel()
        noticeJob = null
        noticeScope = null
        notices = NoticeInbox()
    }

    // Personal messages belong only to the visible inbox and its web profile.
    // Subscription uploads keep their own Google account, cursor and polling job.
    private fun updateNotices(nav:Navigation, refresh:Dispatch? = null):Deferred<Outcome>? {
        if (!net.youtubeFeeds || !foreground || nav.context != "NOTIFICATIONS") {
            if (noticeScope != null) {
                clearNotices()
                publish()
            }
            return null
        }
        if (noticeScope == nav.scope && refresh == null) return noticeJob
        if (noticeScope != nav.scope) clearNotices() else noticeJob?.cancel()
        noticeScope = nav.scope
        notices = notices.copy(loading=true,failed=false)
        val job = scope.async(start=kotlinx.coroutines.CoroutineStart.LAZY) {
            val next = try {
                val rows = noticeRequest(Unit,refresh ?: Dispatch())
                NoticeInbox(rows.orEmpty(),available=rows != null)
            } catch (e:CancellationException) { throw e }
            catch (_:Exception) { NoticeInbox(failed=true) }
            if (noticeJob !== coroutineContext[Job] || control.navigationSnapshot().scope != nav.scope)
                return@async Rejected("Экран закрыт", cancelled=true)
            notices = next
            publish()
            if (next.failed) Rejected("Не удалось получить уведомления YouTube",retryable=true) else Accepted()
        }
        noticeJob = job
        publish()
        job.start()
        return job
    }

    private fun updateInbox(nav:Navigation) {
        updateNotices(nav)
        val box = current()?.takeIf { foreground && preloadShorts && nav.context == "NOTIFICATIONS" }
        if (box != null && inboxScope == nav.scope && inboxPoll?.isActive == true) return
        inboxPoll?.cancel()
        inboxScope = null
        if (box == null) return
        inboxScope = nav.scope
        inboxPoll = scope.launch {
            fun visible() = foreground && current() === box && control.navigationSnapshot().scope == nav.scope
            var continuing = false
            while (visible()) {
                if (!continuing) {
                    val initial = box.load ?: load(box,refresh=true)
                    initial.join()
                }
                // Publish each batch. Do not poll older uploads after the last
                // creator or continue walking the list once the inbox is hidden.
                for (batch in 1..6) {
                    if (!visible() || box.state != LoadState.READY || box.cursor == null || !net.hasMoreCreators) break
                    val revision = box.revision
                    load(box,append=true).join()
                    if (box.revision != revision + 1) break
                }
                continuing = box.state == LoadState.READY && box.cursor != null && net.hasMoreCreators
                kotlinx.coroutines.delay(300_000)
            }
        }
    }

    private var backgroundSince:kotlin.time.TimeMark? = null

    private fun resumeFeeds() {
        val home = collections[roots["HOME"]] ?: return
        val targets = listOfNotNull(home,collections[roots["SHORTS"]],collections[roots["SUBSCRIPTIONS"]]) +
            home.children.values.mapNotNull { collections[it] }
        for (target in targets.distinctBy { it.id }) {
            // A foreground transition alone must not create a web source run.
            if (net.hasSourceSettings && (net.accountSession.authenticated || net.sharedWebSession) &&
                target.request.kind != ContextKind.SUBSCRIPTIONS) continue
            if (target.id in pinned || target.state == LoadState.LOADING || collections[target.id] !== target ||
                (inboxScope != null && target === current())) continue
            target.prepared = null
            val chain = suggestions?.takeIf { useSuggestions(target) }
            load(chain ?: target,append=chain != null,speculative=true,refresh=true)
        }
    }

    override fun lifecycle(visible:Boolean) {
        if (visible == foreground) return
        foreground = visible
        updateInbox(control.navigationSnapshot())
        if (visible) {
            val minutes = backgroundSince?.elapsedNow()?.inWholeMinutes ?: 0
            backgroundSince = null
            if (preloadShorts && minutes >= 15) resumeFeeds()
            current()?.let(::prepareNext)
        } else {
            backgroundSince = kotlin.time.TimeSource.Monotonic.markNow()
            collections.values.forEach { it.preparing?.cancel() }
        }
    }

    private fun prepareNext(c:Collection) {
        val cursor = c.cursor ?: return
        if (!preloadShorts || !foreground || c.state != LoadState.READY || current() !== c ||
            c.request.kind !in setOf(ContextKind.HOME,ContextKind.HOME_TAB) ||
            c.prepared != null || c.preparing?.isActive == true) return
        val revision = c.revision
        c.preparing = scope.launch {
            try {
                val page = pageRequest(PageRequest(c.request,cursor),Dispatch())
                if (foreground && (c.revision == revision || c.preparing === coroutineContext[Job]) &&
                    collections[c.id] === c && c.cursor == cursor &&
                    page.rows.isNotEmpty()) c.prepared = page
            } catch (e:CancellationException) { throw e }
              catch (_:Exception) { /* The next explicit request retries this cursor. */ }
        }
    }

    override suspend fun dispose() {
        historyUpdates?.cancelAndJoin()
        historyProgress = emptyMap()
        noticeJob?.cancelAndJoin()
        clearNotices()
        inboxPoll?.cancelAndJoin()
        closeChat()
        restoring?.cancel()
        restoring?.join()
        warming?.cancelAndJoin()
        saving?.join()
        val tasks = collections.values.flatMap { listOfNotNull(it.preparing,it.load, it.authorJob, it.ahead,it.warm,it.titles) }
        tasks.forEach { it.cancel() }
        tasks.forEach { it.join() }
        collections.clear()
        roots.clear()
        channels.clear()
        catalog.clear()
        suggestions = null
        confirmedWatch = null
        homeNudge = false
        pinned = emptySet()
    }

    override suspend fun recover() {
        val collection = collections[lastLoadFailure]
        if (collection?.state == LoadState.ERROR) load(collection, collection.retryAppend,refresh=collection.retryRefresh).await()
    }

    private fun create(request: RequestContext, retention: Retention, parent: Long? = null,
                       owner: Long? = null, shorts: Boolean = false): Collection =
        Collection(++serial, request, retention, parent, owner, shorts).also { collections[it.id] = it }

    private fun base(context: String): Collection? = collections[when (context) {
        Modal.WATCH.name -> browse.watch
        Modal.SHORT_VIEW.name -> browse.shortView
        "NOTIFICATIONS" -> roots["SUBSCRIPTIONS"]?.takeIf { net.accountSession.authenticated }
        "SEARCH" -> search
        else -> roots[context] ?: channels[browse.channel(context)]
    }]

    private fun homeForSubscriptions(root:Collection) = collections[roots["HOME"]]
        ?.takeIf { preloadShorts && root.request.kind == ContextKind.SUBSCRIPTIONS }

    private fun menu(root: Collection): List<Section> {
        if (net.youtubeFeeds && root.request.kind == ContextKind.HOME)
            return listOf(Section("all","Главная",root.request)) + root.sections.filter { it.request != root.request }
        if (preloadShorts && root.request.kind == ContextKind.HOME) return homeMenu(root.request,root.sections)
        if (root.request.kind != ContextKind.HOME || root.sections.isNotEmpty()) return root.sections
        return listOf(Section("all","Все",root.request),Section("videos","Видео",root.request),
            Section("clips","Shorts",root.request,true))
    }

    private fun selected(root: Collection): String? =
        browse.selected(root.id)?.takeIf { key -> menu(root).any { it.id == key } } ?: root.defaultSection ?: menu(root).firstOrNull()?.id

    private fun current(context: String = control.navigationSnapshot().context): Collection? {
        val root = base(context) ?: return null
        if (context == "HOME" && net.subscriptionFallback && selected(root) == "all")
            return collections[roots["SUBSCRIPTIONS"]]
        return collections[root.children[selected(root)]] ?: root
    }

    override fun collection(id: Long): CollectionView? = collections[id]?.let { toView(it, it) }
    // An independent WATCH page chain, never a BROWSE cursor or a playback queue.
    private fun replaceSuggestions(request: RequestContext?, rows: List<ContentRow>, cursor: Cursor?,
                                   seen: Set<Cursor> = emptySet()) {
        suggestions?.let { drop(it.id) }
        suggestions = null
        if (request == null || rows.isEmpty() || net.accountSession.authenticated) return
        val source = create(request, Retention.CACHE)
        applyPage(source, Page(rows, cursor?.takeIf { it.endpoint == Endpoint.NEXT }), false, null)
        source.cursors.addAll(seen)
        suggestions = source
    }

    private fun Collection.nextSeed() = rows.lastOrNull {
        it.kind == ContentKind.VIDEO && videoId.matches(it.id) &&
            it.id != request.contentId && it.id !in recommendationSeeds
    }?.id

    private fun homeSource(c: Collection) = !net.youtubeFeeds && !net.accountSession.authenticated && (c === suggestions || c.request.kind == ContextKind.HOME)

    private fun useSuggestions(c: Collection) = c.request.kind == ContextKind.HOME &&
        !c.suggestSearch && c.rows.isEmpty() && suggestions != null &&
        (homeNudge || c.state == LoadState.READY || net.youtubeFeeds && c.retryRefresh)

    fun items(id:Long):List<ContentRow> {
        val c = collections[id] ?: return emptyList()
        if (c.request.kind == ContextKind.LIBRARY) return c.rows
        val base = rawItems(id)
        val list = if (!net.youtubeFeeds && c.state == LoadState.LOADING && c.retryRefresh && c.prepared != null &&
            (c.request.kind != ContextKind.HOME || selected(c) == "all"))
            c.prepared!!.rows.snapshotList() else base
        val visible = if (options.blocked.isEmpty() || c.request.kind in setOf(ContextKind.CHANNEL,ContextKind.CHANNEL_TAB))
            list else list.filter { it.channelId !in options.blocked || it.id == c.focused }
        return if (options.original) visible.map(::displayed) else visible
    }

    private fun rawItems(id: Long): List<ContentRow> {
        val c = collections[id] ?: return emptyList()
        if (c.request.kind == ContextKind.HOME) {
            val rows = if (useSuggestions(c)) requireNotNull(suggestions).rows else c.rows
            val filter = selected(c)
            if (filter?.startsWith("ls-") == true) {
                return rows.topic(filter)
            }
            return when (selected(c).takeIf { c.sections.isEmpty() }) {
                "videos" -> rows.filter { it.kind == ContentKind.VIDEO }
                "clips" -> rows.filter { it.kind == ContentKind.SHORT }
                else -> rows
            }.snapshotList()
        }
        // Recommendations belong to the Watch response, even when Browse
        // returns the same video with different or more complete metadata.
        if (c.request.kind == ContextKind.WATCH) return c.rows
        if (c.snapshotRevision != metadataRevision) {
            c.snapshotRows = c.rows.map(::decorate).snapshotList()
            c.snapshotRevision = metadataRevision
        }
        return c.snapshotRows
    }

    fun metadata(id: String): ContentRow? = catalog.entries.firstOrNull { it.key.second == id }?.value
    fun channelInfo(id: String): Channel? = collections[channels[id]]?.channel

    // A HOME nudge is provisional until its saved recommendations have been resolved.
    private fun initializing(c: Collection) = c.request.kind == ContextKind.HOME &&
        c.revision == initialHome && c.rows.isEmpty() && (homeNudge || c.state == LoadState.READY)

    private fun toView(c: Collection, base: Collection) = CollectionView(c.id, c.request, c.retention, c.parent,
        items(c.id), homeForSubscriptions(base)?.let { listOf(SectionMenu(menu(it).snapshotList(),null)) }
            ?: if (menu(base).isEmpty()) emptyList() else
                listOf(SectionMenu(menu(base).snapshotList(), selected(base))), c.cursor,
        when {
            initializing(c) -> LoadState.LOADING
            net.youtubeFeeds && c.state != LoadState.READY -> c.state
            useSuggestions(c) -> requireNotNull(suggestions).state
            else -> c.state
        },
        if (useSuggestions(c) && !(net.youtubeFeeds && c.state == LoadState.ERROR)) suggestions?.error
        else c.error.takeUnless { initializing(c) },
        base.channel, fromLastVideo = useSuggestions(c), suggestSearch = c.suggestSearch && c.state == LoadState.READY)

    private fun rememberMetadata(row: ContentRow) {
        val key = row.kind to row.id
        val metadata = row.copy(occurrence = null, playlist = null, images = row.images.snapshotList())
        catalog[key] = merge(metadata, catalog[key])
    }

    private fun decorate(row: ContentRow): ContentRow {
        val metadata = catalog[row.kind to row.id] ?: return row
        return if (row == metadata) row else merge(row, metadata)
    }

    private fun focusedAuthor(c: Collection): String? {
        val id = c.focused ?: return null
        return items(c.id).firstOrNull { it.id == id }?.channelId
    }

    private fun publish() {
        if (pruneNeeded) {
            pruneCatalog()
            pruneNeeded = false
        }
        val nav = control.navigationSnapshot()
        val c = current(nav.context)
        val root = base(nav.context)
        val comments = c?.takeIf { browse.comments == it.id }?.commentsId?.let(collections::get)
        val author = c?.let(::focusedAuthor)
        val info = author?.let { collections[channels[it]] }
        val shortIndex = if (c?.shorts == true) items(c.id).indexOfFirst { it.id == (c.focused ?: c.lastShort) }.coerceAtLeast(0) else null
        val preview = if (preloadShorts && nav.atRoot && nav.root != "SHORTS") {
            collections[roots["SHORTS"]]?.let { clips ->
                items(clips.id).let { rows -> rows.firstOrNull { it.id == clips.lastShort } ?: rows.firstOrNull() }
            }
        } else null
        view.value = FeedView(c?.let { toView(it, root ?: it) }, c?.current?.let(::decorate)?.let(::displayed),
            comments?.let { toView(it, it) }, comments?.count ?: c?.commentInfo?.count, shortIndex,
            c?.takeIf { shortIndex != null }?.let { items(it.id).size } ?: 0, c?.detailsLoading == true, c?.shortDescription.orEmpty(),
            info?.channel?.takeIf { it.id == author }, info?.state ?: LoadState.IDLE, info?.error, preview, epoch, false,
            replay?.takeIf { nav.context == "HOME" && root != null && selected(root) == "all" },
            collections[c?.commentsId]?.rows?.firstOrNull(),
            chat != null,chat?.lines.orEmpty(),chat?.error.orEmpty(),root?.channel?.id in options.blocked,
            if (nav.context == "NOTIFICATIONS" && nav.scope == noticeScope) notices else NoticeInbox(),historyProgress)
        val actions = offers(nav)
        control.batch {
            offerPublisher.publish { actions }
            collectionPublisher.publish(Unit)
        }
    }

    private fun offers(nav: Navigation): List<Offer> = buildList {
        roots.keys.forEach { add(Offer.root(it)) }
        val c = current(nav.context)
        if (c == null) {
            if (nav.context == "NOTIFICATIONS" && nav.scope == noticeScope && !notices.loading &&
                (notices.available || notices.failed))
                add(Offer.to(address,Group.FEED,Action.REFRESH,Binding(scope=nav.scope)))
            return@buildList
        }
        val owner = base(nav.context) ?: c
        val binding = Binding(scope = nav.scope, collection = c.id, content = c.focused ?: c.current?.id)
        fun data(action: Action) = add(Offer.to(Address.FEED, Group.FEED, action, binding))
        if (c.request.kind == ContextKind.LIBRARY) {
            if (c.rows.isNotEmpty()) data(clearHistory)
            for (row in c.rows) add(Offer.to(address,Group.FEED,removeHistory,binding,row.id))
            return@buildList
        }
        fun route(action: Action, id: String? = null, b: Binding = binding) =
            add(Offer.to(Address.CONTROL, Group.FEED, action, b, id))
        if (nav.context == "SUBSCRIPTIONS") homeForSubscriptions(owner)?.let { home ->
            for (section in menu(home)) route(homeSection,section.id,binding.copy(collection=home.id))
        }
        for (section in menu(owner)) {
            if (section.id != selected(owner)) route(Action.SELECT_SECTION, section.id, binding.copy(collection = owner.id))
        }
        if (preloadShorts && c.state == LoadState.LOADING && c.retryAppend && !c.retryRefresh &&
            c.request.kind in setOf(ContextKind.HOME,ContextKind.HOME_TAB,ContextKind.SUBSCRIPTIONS))
            data(Action.REFRESH)
        if (c.state != LoadState.LOADING && !initializing(c)) {
            val source = suggestions?.takeIf { useSuggestions(c) }
            if (preloadShorts && source?.state == LoadState.LOADING && source.retryAppend && !source.retryRefresh)
                data(Action.REFRESH)
            else if (source?.state == LoadState.ERROR) {
                add(Offer.to(address, Group.FEED, Action.RETRY, binding.copy(collection = source.id)))
            } else if (source?.state != LoadState.LOADING && c.state == LoadState.ERROR) {
                data(Action.RETRY)
                if (nav.context == "NOTIFICATIONS" && !notices.loading && (notices.available || notices.failed))
                    add(Offer.to(address,Group.FEED,Action.REFRESH,Binding(scope=nav.scope)))
            }
            else if (source?.state != LoadState.LOADING && c.request.kind != ContextKind.SEARCH && !(c.shorts && c.id in pinned)) data(Action.REFRESH)
            val more = source ?: c
            val canExtend = more.cursor != null || homeSource(more) && (more.relatedCursor != null || more.nextSeed() != null)
            if (more.state == LoadState.READY && canExtend && !(c.shorts && c.id in pinned))
                add(Offer.to(address, Group.FEED, Action.LOAD_MORE, binding.copy(collection = more.id)))
        }
        if (c.commentInfo != null && (nav.context == Modal.WATCH.name || c.shorts && c.focused != null) && c.id in pinned) {
            if (browse.comments == c.id) {
                route(Action.CLOSE_COMMENTS)
                val child = collections[c.commentsId]
                if (child?.state == LoadState.READY && child.cursor != null) data(Action.MORE_COMMENTS)
                if (child?.state == LoadState.ERROR) data(Action.RETRY_COMMENTS)
            } else route(Action.OPEN_COMMENTS)
        }
        val rows = items(c.id)
        val visibleRows = if (c.shorts) listOfNotNull(rows.find { it.id == c.focused } ?: rows.firstOrNull()) else rows
        val video = if (c.shorts) visibleRows.firstOrNull() else c.current?.let(::decorate)
        val user = net.writeSession
        if (user != null && nav.context in setOf("HOME","SUBSCRIPTIONS")) {
            for (row in visibleRows) {
                if (row.kind != ContentKind.VIDEO || !videoId.matches(row.id)) continue
                val card = binding.copy(content = row.id,session = user)
                add(Offer.to(Address.NET,Group.FEED,rateVideo,card,row.id))
                add(Offer.to(Address.NET,Group.FEED,saveVideo,card,row.id))
            }
        }
        if (user != null && video != null && c.id in pinned && videoId.matches(video.id) &&
            nav.context in setOf("SHORTS","SHORT_VIEW","WATCH")) {
            val target = binding.copy(content = video.id, session = user)
            fun write(action: Action) = add(Offer.to(Address.NET, Group.FEED, action, target, video.channelId))
            write(rateVideo)
            write(saveVideo)
            if (video.channelId != null)
                write(if (video.channelId in net.accountView.value.subscriptions) unsubscribe else subscribe)
            if (browse.comments == c.id && c.commentInfo != null) write(postComment)
        }
        if (nav.context == "WATCH" && video != null && c.id in pinned) {
            if (chat != null) data(stopChat)
            else data(startChat)
            chat?.takeIf { it.id == c.id && it.video == video.id && it.room.isNotBlank() && user != null }?.let {
                add(Offer.to(Address.NET,Group.FEED,chatMessage,binding.copy(session=user,content=video.id),it.room))
            }
        }
        if (nav.context.startsWith("CHANNEL:")) owner.channel?.id?.takeIf { it.matches(Regex("UC[a-zA-Z0-9_-]{22}")) }?.let {
            data(if (it in options.blocked) unblockChannel else blockChannel)
        }
        if (user != null && nav.context.startsWith("CHANNEL:")) {
            val id = owner.channel?.id
            if (id != null) {
                val action = if (id in net.accountView.value.subscriptions) unsubscribe else subscribe
                add(Offer.to(Address.NET,Group.FEED,action,binding.copy(session=user,content=id),id))
            }
        }
        val authorIds = visibleRows.mapNotNullTo(linkedSetOf()) { it.channelId }
        c.current?.let(::decorate)?.channelId?.let(authorIds::add)
        if (browse.comments == c.id) {
            collections[c.commentsId]?.rows?.mapNotNullTo(authorIds) { it.channelId }
        }
        authorIds.forEach { route(Action.OPEN_CHANNEL, it) }
        focusedAuthor(c)?.let { id ->
            val info = collections[channels[id]]
            if (info == null || info.state == LoadState.IDLE || info.state == LoadState.ERROR)
                add(Offer.to(Address.FEED, Group.FEED, Action.CHANNEL_INFO, binding, id))
        }
    }

    private fun load(c: Collection, append: Boolean = false, dispatch: Dispatch = Dispatch(), speculative: Boolean = false, refresh: Boolean = false,
                     replaceSource:Boolean = false): Deferred<Outcome> {
        if (!replaceSource) c.load?.let { if (c.state == LoadState.LOADING && c.retryAppend == append && (!refresh || c.retryRefresh)) return it }
        val pending = c.preparing.takeIf { append && !refresh }
        if (pending == null) {
            c.preparing?.cancel()
            c.preparing = null
        }
        if (!append && (!refresh || net.youtubeFeeds)) c.prepared = null
        val cursor = if (append) c.cursor else null
        c.load?.cancel()
        val revision = ++c.revision
        val request = c.request
        c.state = LoadState.LOADING
        c.retryAppend = append
        c.retryRefresh = refresh
        c.error = null
        val task = scope.async(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            try {
                pending?.join()
                if (collections[c.id] !== c || c.revision != revision)
                    return@async Rejected("Загрузка заменена", cancelled = true)
                val cached = c.prepared
                if (append && cached != null && !refresh) {
                    applyPage(c,cached,true,cursor)
                    resolveTitles(c)
                } else if (append && homeSource(c)) {
                    appendHome(c, revision, dispatch)
                } else {
                    val previous = if (refresh && !replaceSource) c.rows.mapTo(mutableSetOf()) { it.id } else emptySet()
                    val page = pageRequest(PageRequest(request,cursor,refresh,previous), dispatch)
                    if (refresh && previous.isNotEmpty() && page.rows.isEmpty() && net.accountSession.authenticated &&
                        request.kind in setOf(ContextKind.HOME,ContextKind.HOME_TAB,ContextKind.SHORTS)) {
                        c.prepared = null
                        c.state = LoadState.READY
                        return@async Accepted()
                    }
                    if (refresh && previous.isNotEmpty() && page.rows.isEmpty() && !page.suggestSearch &&
                        request.kind in setOf(ContextKind.HOME,ContextKind.HOME_TAB,ContextKind.SHORTS,ContextKind.CHANNEL_TAB))
                        throw ProviderFailure("Нет свежих данных. Сохранена предыдущая лента.")
                    if (collections[c.id] !== c || c.revision != revision) return@async Rejected("Загрузка заменена", cancelled = true)
                    applyPage(c, page, append, cursor)
                    if (!append) {
                        previewDiscussion(c)
                        warmSections(c)
                    }
                    resolveTitles(c)
                }
                Accepted()
            } catch (_: CancellationException) {
                Rejected("Загрузка отменена", cancelled = true)
            } catch (error: Exception) {
                if (collections[c.id] !== c || c.revision != revision) return@async Rejected("Загрузка заменена", cancelled = true)
                val message = if (error is ProviderFailure) error.message.orEmpty() else "Ошибка соединения с YouTube"
                if (speculative && current() !== c) {
                    c.state = if (c.rows.isEmpty()) LoadState.IDLE else LoadState.READY
                    return@async Rejected(message, retryable = true)
                }
                c.state = LoadState.ERROR
                if (!append && request.kind == ContextKind.HOME && !useSuggestions(c)) homeNudge = (error as? ProviderFailure)?.homeNudge == true
                c.error = message
                lastLoadFailure = c.id
                supervisor.record(Address.FEED, message, request.contentId)
                // An in-flight HOME can be joined by SELECT_ROOT. A nudge must not
                // reject that navigation while real WATCH rows are available or restoring.
                if (request.kind == ContextKind.HOME && homeNudge && (useSuggestions(c) || initializing(c))) Accepted()
                else Rejected(message, retryable = true)
            } finally {
                if (collections[c.id] === c && c.revision == revision) {
                    c.load = null
                    prepareNext(c)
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

    // Once a provider chain ends, ask for a new recommendation page for a
    // distinct video. Never activate PLAY, update history or fabricate a cursor.
    private suspend fun appendHome(c: Collection, revision: Long, dispatch: Dispatch) {
        val before = c.rows.size
        // Limit work per scroll even if several consecutive responses contain only duplicates.
        repeat(3) {
            val cursor = c.cursor ?: c.relatedCursor
            val seed = if (cursor == null) c.nextSeed() ?: return else null
            val context = cursor?.context ?: RequestContext(ContextKind.WATCH, contentId = seed)
            val page = pageRequest(PageRequest(context, cursor), dispatch)
            if (collections[c.id] !== c || c.revision != revision) throw CancellationException("Загрузка заменена")
            require(page.continuation == null || page.continuation.context == context)
            if (seed != null) c.recommendationSeeds.add(seed)
            if (context == c.request) {
                applyPage(c, Page(page.rows, page.continuation), true, cursor)
            } else {
                // Only the rows enter the displayed feed. Keep NEXT separate from BROWSE.
                applyPage(c, Page(page.rows), true, cursor)
                c.relatedCursor = page.continuation?.takeIf { it.endpoint == Endpoint.NEXT && it !in c.cursors }
            }
            if (c.rows.size > before) return
            c.state = LoadState.LOADING
        }
    }

    private fun applyPage(c: Collection, page: Page, append: Boolean, cursor: Cursor?) {
        c.prepared = null
        require(page.continuation == null || page.continuation.context == c.request)
        metadataRevision++
        if (!append) {
            c.suggestSearch = page.suggestSearch
            if (c.rows.isNotEmpty() || c.current != null) pruneNeeded = true
            c.cursors.clear()
            c.recommendationSeeds.clear()
            c.relatedCursor = null
        }
        if (cursor != null) c.cursors.add(cursor)
        val creator = if (c.request.kind == ContextKind.CHANNEL_TAB && c.request.section == "shorts")
            collections[c.owner]?.channel else null
        val previous = if (append) emptyMap() else c.rows.associateBy { it.id }
        val result = linkedMapOf<String, ContentRow>()
        if (append) c.rows.forEach { result[it.id] = it }
        c.seed?.let { result[it.id] = it }
        for (incoming in page.rows) {
            val owner = creator?.takeIf { incoming.kind == ContentKind.SHORT &&
                (incoming.channelId == null || incoming.channelId == it.id) }
            val row = incoming.copy(images = incoming.images.snapshotList(),
                channelId = incoming.channelId ?: owner?.id,
                channelName = incoming.channelName.ifBlank { owner?.name.orEmpty() },
                channelAvatar = incoming.channelAvatar ?: owner?.avatar)
            if (!net.accountSession.authenticated || c.request.kind !in setOf(ContextKind.HOME,ContextKind.SUBSCRIPTIONS,
                    ContextKind.SHORTS,ContextKind.SHORT_LIBRARY))
                rememberMetadata(row)
            result[row.id] = merge(row, result[row.id] ?: previous[row.id])
        }
        if (c.request.kind == ContextKind.SUBSCRIPTIONS && net.accountSession.authenticated) {
            // A refresh scans a window of creators. Absence from that window
            // is not a deletion. Discard former subscriptions only on a full scan.
            val follows = net.subscriptionChannels
            if (!append) previous.values.asSequence().filter {
                (follows == null || it.channelId in follows) && it.id !in result
            }.take(200).forEach { result[it.id] = it }
            c.rows = result.values.filter { follows == null || it.channelId in follows }
                .sortedByDescending { it.published }.snapshotList()
        } else c.rows = result.values.snapshotList()
        if (c.request.kind == ContextKind.HOME) {
            homeNudge = false
            if (c.rows.isNotEmpty()) replaceSuggestions(null, emptyList(), null)
        }
        c.cursor = page.continuation?.takeUnless(c.cursors::contains)
        if (page.continuation != null && c.cursor == null) {
            supervisor.record(Address.FEED, "Источник повторил курсор, подгрузка остановлена", c.request.contentId)
        }
        if (c.id == confirmedWatch) replaceSuggestions(c.request, c.rows, c.cursor, c.cursors)
        c.state = LoadState.READY
        c.count = page.count ?: c.count
        c.channel = page.channel ?: c.channel
        c.current = page.current?.let { current ->
            rememberMetadata(current)
            merge(current, c.current)
        } ?: c.current
        if (!append && !c.shorts) {
            if (page.comments?.request != c.commentInfo?.request) {
                c.commentsId?.let(::drop)
                c.commentsId = null
                browse.closeComments(c.id)
            }
            c.links = page.playback
            c.commentInfo = page.comments
            if (page.sections.isNotEmpty() || c.request.kind == ContextKind.CHANNEL || c.request.kind == ContextKind.HOME) {
                val allowed = page.sections.associateBy { it.id }
                val removed = c.children.filter { (key, child) -> allowed[key]?.request != collections[child]?.request }.keys
                removed.forEach { key -> c.children.remove(key)?.let(::drop) }
                c.sections = page.sections.toList()
                c.defaultSection = page.defaultSection
            }
        }
    }

    private fun merge(new: ContentRow, previous: ContentRow?): ContentRow =
        if (previous == null || new.id != previous.id) new else new.copy(
            title = new.title.ifEmpty { previous.title }, channelId = new.channelId ?: previous.channelId,
            channelName = new.channelName.ifEmpty { previous.channelName }, thumbnail = new.thumbnail ?: previous.thumbnail,
            channelAvatar = new.channelAvatar ?: previous.channelAvatar, likes = new.likes ?: previous.likes,
            live = new.live || previous.live,podcast = new.podcast || previous.podcast,
            originalTitle = new.originalTitle.ifBlank { previous.originalTitle },
            durationText = new.durationText.ifBlank { previous.durationText },
            countText = new.countText.ifBlank { previous.countText }, published = new.published.ifBlank { previous.published },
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

    override fun confirmSelection(watchId: Long?) {
        if (watchId == null) {
            collections[browse.shortView]?.let { it.lastShort = it.focused }
        }
        if (watchId != null) {
            val watch = collections[watchId]?.takeIf { it.request.kind == ContextKind.WATCH }
            confirmedWatch = watch?.id
            replay = null
            replaceSuggestions(watch?.request, watch?.rows.orEmpty(), watch?.cursor, watch?.cursors.orEmpty())
            initialHome = null
            restoring?.cancel()
            val id = watch?.request?.contentId
            if (rememberLastVideo && !net.accountSession.authenticated && id != null && videoId.matches(id)) {
                val previous = saving
                saving = scope.launch {
                    previous?.join()
                    try { writeLast(id) }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { supervisor.record(Address.FEED, "Не удалось сохранить последний просмотр") }
                }
            }
        }
        if (net.accountSession.authenticated) return
        val home = collections.getValue(roots.getValue("HOME"))
        // A confirmed WATCH can supply YouTube recommendations even if BROWSE
        // still asks the guest to watch a first video.
        if (watchId != null && confirmedWatch == watchId) home.suggestSearch = false
        val revision = home.revision
        val pending = home.load
        if (pending == null) {
            load(home)
            return
        }
        // A request sent before the selection cannot reflect it. Finish it without
        // cancelling callers, then refresh once unless a newer request already won.
        scope.launch {
            pending.join()
            if (!pending.isCancelled && collections[home.id] === home && home.revision == revision) load(home)
        }
    }

    private fun drop(id: Long) {
        val c = collections.remove(id) ?: return
        c.preparing?.cancel()
        c.warm?.cancel()
        c.titles?.cancel()
        if (chat?.id == id) closeChat()
        c.authorJob?.cancel()
        c.ahead?.cancel()
        browse.forget(id)
        pruneNeeded = true
        c.load?.cancel()
        collections.values.filter { it.owner == id }.map { it.id }.forEach(::drop)
    }

    private fun pruneCatalog() {
        val retained = buildSet {
            for (collection in collections.values) {
                fun retain(row: ContentRow) { add(row.kind to row.id) }
                collection.rows.forEach(::retain)
                collection.current?.let(::retain)
            }
        }
        catalog.keys.retainAll(retained)
    }

    // The preview and the opened discussion share one child, one cursor and one load.
    private fun previewDiscussion(parent: Collection) {
        if (parent.request.kind != ContextKind.WATCH || parent.id !in pinned || parent.id != browse.watch ||
            parent.state != LoadState.READY || control.navigationSnapshot().context != Modal.WATCH.name) return
        val info = parent.commentInfo?.takeIf { it.request.contentId == parent.request.contentId }
        browse.resolveDiscussion(parent.id,info != null)
        if (info == null || parent.commentsId != null) return
        val child = create(info.request,Retention.CHILD,parent.id,parent.id)
        parent.commentsId = child.id
        load(child)
    }

    private fun onNavigation(next: Navigation) {
        if (next.context != "WATCH" || chat?.id != browse.watch) closeChat()
        collections.values.filter { it.retention == Retention.SESSION && it.shorts &&
            it.id !in pinned && it.id != browse.shortView && !browse.retainsShort(it.id) }
            .map { it.id }.forEach(::drop)
        browse.channel(next.context)?.let { id ->
            channels[id] = channels.remove(id) ?: create(RequestContext(ContextKind.CHANNEL, channelId = id), Retention.CACHE).id
        }
        trimChannels()
        base(next.context)?.let { root ->
            val section = root.sections.find { it.id == selected(root) }
            if (section != null && section.request != root.request) root.children.getOrPut(section.id) {
                create(section.request, Retention.CHILD, root.id, root.id, section.shorts).id
            }
        }
        val c = current(next.context)
        if (c != null && c.request.kind != ContextKind.LIBRARY) {
            previewDiscussion(c)
            if (c.state == LoadState.READY) resolveTitles(c)
        }
        collections[roots["HOME"]]?.warm?.cancel()
        base(next.context)?.let { warmSections(it) }
        val child = c?.takeIf { it.id == browse.comments }?.let { parent ->
            parent.commentInfo?.let { info ->
                collections[parent.commentsId] ?: create(info.request, Retention.CHILD, parent.id, parent.id)
                    .also { parent.commentsId = it.id }
            }
        }
        publish()
        updateInbox(next)
        c?.let(::prepareNext)
        val target = child ?: c?.takeIf { next.modal == null } ?: return
        if (target.state == LoadState.IDLE || target.state == LoadState.LOADING)
            control.trackNavigation(next.revision, load(target, target.retryAppend))
    }

    override fun links(id: Long) = collections[id]?.links
    override fun focused(id: Long) = collections[id]?.current
    override fun loading(id: Long): (suspend () -> Outcome)? {
        val task = collections[id]?.load ?: return null
        return { task.await() }
    }
    override fun isShorts(id: Long) = collections[id]?.shorts == true

    override fun temporary(request: RequestContext, source: Long, row: ContentRow, dispatch: Dispatch): Long {
        val shorts = request.kind == ContextKind.SHORT_LIBRARY
        val c = create(request, Retention.SESSION, source, shorts = shorts)
        if (shorts) {
            c.seed = row
            c.rows = listOf(row)
        } else c.current = row
        load(c, dispatch = dispatch)
        return c.id
    }

    /** Keep opaque collection references only. The caller owns the reason for retention. */
    override fun retain(ids: Set<Long>, focus: Pair<Long, String>?) {
        pinned = ids
        roots.values.mapNotNull { id -> collections[id]?.pendingSource?.takeIf { id !in ids } }
            .forEach(::sourceChanged)
        collections.values.filter { it.retention == Retention.SESSION && it.id !in ids && !browse.retainsShort(it.id) }.map { it.id }.forEach(::drop)
        for (c in collections.values.filter { it.shorts }) {
            val id = focus?.takeIf { it.first == c.id }?.second
            if (id == c.focused) continue
            browse.closeComments(c.id)
            c.commentsId?.let(::drop)
            c.commentsId = null
            c.commentInfo = null
            c.shortDescription = ""
            c.focused = id
            c.authorJob?.cancel()
            c.ahead?.cancel()
            c.detailsLoading = id != null
            c.authorJob = id?.let { loadShortDetails(c, it) }
            c.ahead = id?.let { prefetchShorts(c, it) }
        }
        collections[browse.watch]?.let(::previewDiscussion)
        publish()
    }

    // One page at the end of the active sequence. A concurrent NEXT awaits the same load.
    private fun prefetchShorts(c: Collection, id: String): Job = scope.launch {
        c.load?.join()
        if (collections[c.id] !== c || c.focused != id || c.cursor == null || c.state != LoadState.READY) return@launch
        val index = c.rows.indexOfFirst { it.id == id }
        if (index >= 0 && c.rows.lastIndex - index <= 2) load(c, append = true).await()
    }

    // Only the focused clip owns the comment cursor, never import a WATCH playback queue.
    private fun loadShortDetails(c: Collection, id: String): Job {
        return scope.launch {
            val details = try {
                pageRequest(PageRequest(RequestContext(ContextKind.WATCH, contentId = id), null), Dispatch())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                supervisor.record(Address.FEED, "Не удалось получить автора Shorts", id)
                null
            }
            if (collections[c.id] !== c || c.focused != id) return@launch
            c.detailsLoading = false
            val current = items(c.id).find { it.id == id }
            if (details == null || current == null) {
                publish()
                return@launch
            }
            val owner = details.current
            c.shortDescription = owner?.takeIf { it.id == id }?.text.orEmpty()
            if (owner != null && owner.id == id &&
                (current.channelId == null || owner.channelId == null || current.channelId == owner.channelId)) {
                rememberMetadata(current.copy(channelId = owner.channelId ?: current.channelId,
                    channelName = owner.channelName.ifBlank { current.channelName },
                    channelAvatar = owner.channelAvatar ?: current.channelAvatar, likes = owner.likes ?: current.likes))
                metadataRevision++
            }
            c.commentInfo = details.comments?.takeIf { it.request.contentId == id }
            publish()
        }
    }

    override suspend fun neighbor(message: Message<Neighbor>): ContentRow? {
        val (id, contentId, forward) = message.body
        val c = collections[id]?.takeIf { it.shorts } ?: return null
        for (page in 0..8) {
            val index = c.rows.indexOfFirst { it.id == contentId }
            if (index < 0) return null
            c.rows.getOrNull(index + if (forward) 1 else -1)?.let { return it }
            if (!forward || page == 8 || c.cursor == null) return null
            val task = load(c, true, message.dispatch)
            try {
                if (task.await() is Rejected || collections[id] !== c) return null
            } catch (cancelled: CancellationException) {
                if (c.load === task) task.cancel()
                throw cancelled
            }
        }
        return null
    }

    override fun replaceItem(id: Long, row: ContentRow, dispatch: Dispatch) {
        val c = collections[id] ?: return
        metadataRevision++
        pruneNeeded = true
        browse.closeComments(id)
        c.commentsId?.let(::drop)
        c.commentsId = null
        c.commentInfo = null
        c.links = null
        c.load?.cancel()
        c.load = null
        c.state = LoadState.IDLE
        if (chat?.id == id) closeChat()
        c.current = row
        rememberMetadata(row)
        c.request = RequestContext(ContextKind.WATCH, contentId = row.id, occurrence = row.occurrence)
        c.rows = emptyList()
        c.cursor = null
        c.count = null
        load(c, dispatch = dispatch)
    }

    override suspend fun execute(message: Message<Execution>): Outcome {
        val (action, _, command) = message.body
        if (!control.accepts(message, address)) return Rejected("Команда ленты устарела")
        val binding = command.offer.binding
        val nav = control.navigationSnapshot()
        if (action == Action.REFRESH && nav.context == "NOTIFICATIONS" && binding?.scope == nav.scope &&
            binding.collection == null)
            return updateNotices(nav,message.dispatch)?.let { job ->
                job.join()
                if (job.isCancelled) Rejected("Экран закрыт",cancelled=true) else job.await()
            } ?: Rejected("Экран закрыт",cancelled=true)
        val c = current() ?: return Rejected("Коллекция закрыта")
        val source = suggestions?.takeIf { useSuggestions(c) && binding?.collection == it.id &&
            (action == Action.LOAD_MORE || action == Action.RETRY) } ?: c
        if (binding?.scope != control.navigationSnapshot().scope || binding.collection != source.id)
            return Rejected("Представление изменилось")
        return when (action) {
            removeHistory,clearHistory -> {
                val sourceHistory = localHistory
                if (sourceHistory == null || c.request.kind != ContextKind.LIBRARY)
                    return Rejected("История недоступна")
                val id = command.offer.contentId
                if (action == removeHistory && (id == null || c.rows.none { it.id == id }))
                    return Rejected("Запись уже удалена")
                if (sourceHistory.remove(id)) Accepted() else Rejected("Не удалось изменить историю")
            }
            startChat -> {
                val video = c.current?.takeIf { binding.content == it.id } ?: return Rejected("Эфир недоступен")
                openChat(c,video.id)
                Accepted()
            }
            stopChat -> { closeChat(); publish(); Accepted() }
            blockChannel,unblockChannel -> {
                val id = base(control.navigationSnapshot().context)?.channel?.id ?: return Rejected("Канал недоступен")
                val next = if (action == blockChannel) options.blocked + id else options.blocked - id
                storeOptions(options.copy(blocked=next),message.dispatch)
            }
            Action.CHANNEL_INFO -> {
                val author = focusedAuthor(c)?.takeIf { it == command.offer.contentId && c.focused == binding.content }
                    ?: return Rejected("Автор изменился", cancelled = true)
                // Reuse the channel cache without pushing a route or touching the playback queue.
                val id = channels.remove(author) ?: create(RequestContext(ContextKind.CHANNEL, channelId = author), Retention.CACHE).id
                channels[author] = id
                trimChannels()
                val info = collections[id] ?: return Rejected("Канал недоступен")
                load(info, dispatch = message.dispatch).await()
            }
            Action.REFRESH -> {
                val home = collections[roots["HOME"]]
                val related = preloadShorts && c.request.kind in setOf(ContextKind.HOME,ContextKind.HOME_TAB,
                    ContextKind.SUBSCRIPTIONS,ContextKind.SHORTS)
                fun reload(target:Collection, background:Boolean):Deferred<Outcome> {
                    val chain = suggestions?.takeIf { useSuggestions(target) }
                    if (net.youtubeFeeds) {
                        val fresh = load(target,dispatch=message.dispatch,speculative=background,refresh=true)
                        if (chain == null || background) return fresh
                        return scope.async {
                            val result = fresh.await()
                            if (result is Accepted && chain === suggestions && useSuggestions(target) &&
                                target.load == null && current() === target) {
                                load(chain,dispatch=message.dispatch,refresh=true).await()
                            } else result
                        }
                    }
                    return load(chain ?: target,append=chain != null,dispatch=message.dispatch,
                        speculative=background,refresh=true)
                }
                val primary = reload(c,false)
                if (nav.context == "NOTIFICATIONS") {
                    updateNotices(nav,message.dispatch)
                    inboxScope = null
                    updateInbox(nav)
                } else if (related && home != null && !net.youtubeFeeds) {
                    val siblings = (listOfNotNull(home,collections[roots["SHORTS"]]) +
                        home.children.values.mapNotNull { collections[it] }).distinctBy { it.id }
                    for (other in siblings) {
                        if (other === c || other.id in pinned || other.state == LoadState.LOADING ||
                            collections[other.id] !== other) continue
                        reload(other,true)
                    }
                }
                primary.await()
            }
            Action.LOAD_MORE -> load(source, append = true, dispatch = message.dispatch).await()
            Action.RETRY -> load(source, source.retryAppend, message.dispatch,refresh=source.retryRefresh).await()
            Action.MORE_COMMENTS, Action.RETRY_COMMENTS -> {
                val child = collections[c.commentsId] ?: return Rejected("Комментарии закрыты")
                load(child, action == Action.MORE_COMMENTS || child.retryAppend, message.dispatch).await()
            }
            else -> Rejected("Неизвестная команда ленты")
        }
    }

    private fun trimChannels() {
        if (channels.size <= CHANNEL_CACHE_SIZE) return
        val keep = control.navigationSnapshot().path.mapNotNull { channels[browse.channel(it.context)] }.toMutableSet()
        fun pin(id: Long?) {
            val c = collections[id] ?: return
            keep.add(c.owner ?: c.id)
        }
        for (id in pinned) {
            pin(id)
            pin(collections[id]?.parent)
        }
        val iterator = channels.values.iterator()
        while (channels.size > CHANNEL_CACHE_SIZE && iterator.hasNext()) {
            val id = iterator.next()
            if (id in keep) continue
            iterator.remove()
            drop(id)
        }
    }
}
