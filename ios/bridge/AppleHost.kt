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

/** Optional read-only retry. False means that no signed-in request was started. */
interface ApplePlayerServices {
    fun fetchPlayerIfSignedIn(ticket:Int, url:String, headers:Map<String,String>, body:String):Boolean
}

/** Reply once through AppleHost.videoIdsReply. No OAuth data crosses this API. */
interface AppleVideoIdProvider {
    fun requestVideoIds(ticket:Int, shorts:Boolean, pageToken:String)
    fun cancelVideoIds(ticket:Int)
}
interface AppleWebFeedServices {
    fun requestWebProfile(ticket:Int)
    fun cancelWebProfile(ticket:Int)
    fun fetchWebFeed(ticket:Int,url:String,headers:Map<String,String>,body:String?)
}
interface AppleSourceSettings {
    val sharedWebSession: Boolean
    fun sourceConfiguration(shorts:Boolean):String
    fun editSource(ticket:Int, shorts:Boolean, operation:String, draft:String)
}

// Device-only history is independent of the Google account library.
interface AppleHistoryServices {
    fun eraseHistory(ticket:Int,videoId:String?)
}

private class DeviceHistory(private val service:AppleHistoryServices): LocalHistory {
    override val entries = MutableStateFlow<List<HistoryRow>>(emptyList())
    private class Delete(val id:String?, val result:CompletableDeferred<Boolean> = CompletableDeferred())
    private val pending = mutableMapOf<Int,Delete>()
    private var next = 0
    override suspend fun remove(videoId:String?):Boolean {
        val ticket = ++next
        val deletion = Delete(videoId)
        pending[ticket] = deletion
        try {
            service.eraseHistory(ticket,videoId)
            return withTimeoutOrNull(10000) { deletion.result.await() } ?: false
        } finally { pending.remove(ticket) }
    }
    fun erased(ticket:Int,success:Boolean) {
        val deletion = pending.remove(ticket) ?: return
        if (success) entries.value = if (deletion.id == null) emptyList()
            else entries.value.filterNot { it.videoId == deletion.id }.snapshotList()
        deletion.result.complete(success)
    }
    fun close() {
        pending.values.toList().forEach { it.result.cancel() }
        pending.clear()
    }
}

interface AppleLibraryServices {
    fun libraryRequest(ticket: Int, operation: String, ids: String, token: String)
    fun cancelLibrary(ticket: Int)
}

interface AppleWriteServices {
    fun accountWrite(ticket: Int, operation: String, video: String, channel: String, value: String)
}

interface AppleAccountServices {
    val configured: Boolean
    fun accountRequest(ticket: Int, operation: String)
    fun cancelAccount(ticket: Int)
}

interface AppleLogServices {
    val diagnosticDisk: DiagnosticDisk
    val traceEnvironment: TraceEnvironment
}
interface AppleLogDisplay { fun diagnostics(state: TraceState) }

internal class AppleTransportFailure(val stage: Stage, val details: Measurement) :
    Exception(when (stage) {
        Stage.POLICY -> "Запрос отклонён локальной политикой"
        Stage.UTF8 -> "Ответ не удалось прочитать как UTF-8"
        else -> "Ошибка соединения"
    })

interface AppleSeekDisplay {
    fun seekResult(seconds: Double, actual: Double, accepted: Boolean)
    fun frameShown(video: String)
}
interface AppleDisplay {
    fun display(page: ApplePage)
    fun progress(seconds: Double)
    fun report(message: String)
}

class AppleItem internal constructor(internal val command: Command, settings: SettingsSnapshot) {
    fun sameCommand(other: AppleItem) = command === other.command
    val action = command.offer.action.name
    val group = command.offer.group.name
    val target = command.offer.contentId.orEmpty()
    val sourceValue = if (command.offer.action in sourceActions) (settings[command] as? Input.Text)?.value.orEmpty() else ""
    val checked = (settings[command] as? Input.Toggle)?.enabled == true
}

class AppleCard internal constructor(row: ContentRow, account: AccountView? = null, val progress:Double = 0.0) {
    val live = row.live
    val durationText = row.durationText
    val rating = account?.ratings?.get(row.id).orEmpty()
    val saved = row.id in account?.saved.orEmpty()
    val key = row.id
    val kind = row.kind.name
    val title = row.title
    val author = row.channelName.ifBlank { row.author }
    val channelKey = row.channelId.orEmpty()
    val imageURL = row.thumbnail ?: row.images.firstOrNull().orEmpty()
    val likeCount = row.likes?.toString().orEmpty()
    val avatarURL = row.channelAvatar.orEmpty()
    val published = row.published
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
                                     search: SearchView, settings: SettingsSnapshot, account: AccountView) {
    val accountEpoch = account.epoch
    val replayKey = feed.replay?.id.orEmpty()
    val commentPreview = feed.commentPreview?.text.orEmpty()
    val commentAvatar = feed.commentPreview?.thumbnail.orEmpty()
    val commentAuthor = feed.commentPreview?.author.orEmpty()
    val publicShelf = feed.publicShelf
    val accountState = if (account.busy) "BUSY" else account.result.name
    val signedIn = account.connected
    val homeExpired = VideoFeed.HOME in account.expiredFeeds
    val shortsExpired = VideoFeed.SHORTS in account.expiredFeeds
    val usingSubscriptions = account.deferredSource && account.expiredFeeds.isNotEmpty()
    val items = nav.commands.map { AppleItem(it, settings) }
    private val firstCommand = items.asReversed().associateBy { it.action }
    private val targeted = items.asReversed().associateBy { it.action to it.target }
    fun lookup(name: String, target: String?): AppleItem? =
        if (target == null) firstCommand[name] else targeted[name to target]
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
    val suggestSearch = feed.collection?.suggestSearch == true
    val notices = feed.notices
    val playlistPage = media.playlistPage
    val rows = feed.collection?.rows.orEmpty().map {
        AppleCard(it,account,feed.progress[it.id] ?: 0.0)
    }
    val sections = feed.collection?.menus.orEmpty().flatMap { menu ->
        menu.sections.map { AppleSection(it, menu.selected) }
    }
    val channelKey = feed.collection?.channel?.id.orEmpty()
    val channelBanner = feed.collection?.channel?.banner.orEmpty()
    val channelHandle = feed.collection?.channel?.handle.orEmpty()
    val channelStats = feed.collection?.channel?.stats.orEmpty()
    val channelName = feed.collection?.channel?.name.orEmpty()
    val channelImage = feed.collection?.channel?.avatar.orEmpty()
    val channelText = feed.collection?.channel?.description.orEmpty()
    // A cached feed may still belong to the outgoing route. Only CONTROL opens the viewer.
    val shorts = context == "SHORT_VIEW" || context == "SHORTS"
    val current = feed.current?.let { AppleCard(it) } ?: feed.shortsIndex?.let { rows.getOrNull(it) }
    val viewedKey = if (context == "WATCH" || shorts) current?.key.orEmpty() else ""
    val likeCount = current?.likeCount?.toLongOrNull()?.let {
        (it + (account.likesDelta[viewedKey] ?: 0)).coerceAtLeast(0).toString()
    }.orEmpty()
    val rating = account.ratings[viewedKey].orEmpty()
    val subscribed = (current?.channelKey ?: channelKey) in account.subscriptions
    val savedVideo = viewedKey in account.saved
    val posted = account.posted
    val chatSent = account.chatSent
    val chatOpen = feed.chatOpen
    val chatLines = feed.chatLines
    val chatError = feed.chatError
    val blocked = feed.blocked
    val live = current?.live == true || (media.active?.contentId == viewedKey && media.menu.live)
    val detailsLoading = if (shorts) feed.shortDetailsLoading else feed.collection?.state == LoadState.LOADING
    val commentsOpen = commentOwner.isNotEmpty() && commentOwner == viewedKey
    val comments = if (commentsOpen) feed.comments?.rows.orEmpty().map { AppleCard(it) } else emptyList()
    val commentsLoading = feed.comments?.state == LoadState.LOADING
    val commentsError = feed.comments?.error.orEmpty()
    val canMinimize = media.config.pip && (media.pendingVideo || media.active?.kind == PlayKind.VIDEO)
    val shortDescription = feed.shortDescription
    val commentCount = feed.commentsCount?.let {
        (it + (account.newComments[viewedKey] ?: 0)).toString()
    }.orEmpty()
    val loading = notices.loading || feed.collection?.state == LoadState.LOADING ||
        (context == "HOME" && (feed.collection == null || feed.collection.state == LoadState.IDLE)) ||
        (context == "SEARCH" && search.pending != null)
    val message = media.error ?: search.error?.takeIf { context == "SEARCH" } ?: feed.collection?.error.orEmpty()
    val duration = (media.active?.duration ?: 0L) / 1000.0
    val playerMenu = media.menu
    val backgroundMode = media.config.backgroundMode.name
    val canPip = media.supportsPip
    val repeatItem = media.repeat
    val sleepMinutes = media.sleep
    val countdown = media.countdown
    val ended = media.active?.state == PlaybackState.ENDED
    val playingShort = media.active?.kind == PlayKind.SHORT
    val activeKey = media.active?.contentId.orEmpty()
    val playing = media.active?.state == PlaybackState.PLAYING
    val paused = media.active?.state == PlaybackState.PAUSED
    val sessionKey = media.active?.sessionId?.toString().orEmpty()
    val elapsed = (media.active?.position ?: 0L) / 1000.0
    val pendingKey = media.pendingId.orEmpty()
    val shareURL = viewedKey.takeIf { it.matches(Regex("[a-zA-Z0-9_-]{11}")) }
        ?.let { if (shorts) "$YOUTUBE/shorts/$it" else "$YOUTUBE/watch?v=$it" }.orEmpty()
    internal val upNext = when {
        shorts && viewedKey.isNotEmpty() && viewedKey == pendingKey.ifEmpty { activeKey } ->
            feed.shortsIndex?.let { rows.getOrNull(it + 1) }?.takeIf { it.kind == "SHORT" && it.key != viewedKey }
        context != "LIBRARY" && !shorts && activeKey.isEmpty() && pendingKey.isEmpty() -> feed.shortPreview?.let { AppleCard(it) }
        else -> null
    }
    val buffering = media.active?.state == PlaybackState.BUFFERING || media.pendingId != null
}

interface AppleWarmSurface {
    fun keepClips(keys:List<String>)
    fun prepareClip(streams:AppleStreams)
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

class AppleHost(private val services: AppleServices, private val surface: NativeSurface,
                mount: Mount, private val display: AppleDisplay) {
    val screen = AppleScreen(PlayerSurface(mount::attach, mount::detach), ::activate)
    private val history = (services as? AppleHistoryServices)?.let(::DeviceHistory)
    fun loadHistory(rows:List<HistoryRow>) { history?.entries?.value = rows.take(1000).snapshotList() }
    fun recordedHistory(row:HistoryRow) {
        val state = history?.entries ?: return
        state.value = (listOf(row) + state.value.filterNot { it.videoId == row.videoId }.take(999)).snapshotList()
    }
    fun erasedHistory(ticket:Int,success:Boolean) { history?.erased(ticket,success) }
    fun historyStarted(token:Int,video:String):Boolean =
        player.generation(token) != null && player.snapshot()?.let {
            it.contentId == video && it.state == PlaybackState.PLAYING
        } == true
    fun historyCard(video:String):AppleCard? {
        val ui = app?.ui ?: return null
        val feed = ui.collections.value
        val card = feed.current?.takeIf { it.id == video }
            ?: feed.collection?.rows?.firstOrNull { it.id == video }
        val page = ui.playback.value.playlistPage
        val entry = page?.entries?.firstOrNull { it.index == page.position.index && it.video == video }
        if (entry != null && card?.title.isNullOrBlank())
            return AppleCard(ContentRow(video,ContentKind.VIDEO,entry.title,thumbnail=entry.thumbnail))
        return card?.let { AppleCard(it) }
    }

    private val playlistSource by lazy {
        val owner = NetworkSession(1)
        YouTubeSource(network,Dispatchers.Default) { owner }
    }
    private val errors = CoroutineExceptionHandler { _, _ ->
        // Never cancel sibling subscriptions or create a second application.
        scope.launch { if (!closing) app?.observerFailed() }
    }
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + errors)
    private val player = NativePlayerAdapter(surface,scope) { playlistSource }
    private var sessionRequest: Job? = null
    fun cancelSession() {
        sessionRequest?.cancel()
        sessionRequest = null
    }
    private val clips = mutableMapOf<String,AppleStreams>()
    private val preparing = mutableMapOf<String,Job>()
    private var neighbours = emptySet<String>()
    private fun warm(page:ApplePage?) {
        val output = surface as? AppleWarmSurface ?: return
        val focus = page?.takeIf { visible && it.shorts }?.viewedKey.orEmpty()
        val rows = page?.rows.orEmpty()
        val index = rows.indexOfFirst { it.key == focus }
        val keys = if (index < 0) emptySet() else listOfNotNull(rows.getOrNull(index-1),rows[index],rows.getOrNull(index+1))
            .filter { it.kind == "SHORT" && videoId.matches(it.key) }.map { it.key }.toSet()
        if (keys == neighbours) return
        neighbours = keys
        output.keepClips(keys.toList())
        clips.keys.retainAll(keys)
        preparing.keys.toList().filter { it !in keys || it == focus }.forEach { preparing.remove(it)?.cancel() }
        for (id in keys) if (id != focus && id !in clips && id !in preparing) {
            val owner = previewEpoch
            val task = scope.launch(start=CoroutineStart.LAZY) {
                try {
                    val stream = scope.playbackStep(20000,"Превышено время подготовки видео") {
                        PilotStreams.resolve(network,id,allowAccount=false)
                    }
                    if (isActive && owner == previewEpoch && id in neighbours) {
                        clips[id] = stream
                        output.prepareClip(stream)
                    }
                } catch (e:CancellationException) { throw e }
                  catch (_:Exception) { /* Activation performs one ordinary request. */ }
                finally { if (preparing[id] === coroutineContext[Job]) preparing.remove(id) }
            }
            preparing[id] = task
            task.start()
        }
    }

    fun requestSession(token: Int, video: String) {
        val generation = player.generation(token) ?: return
        if (!player.presenting(video)) return
        cancelSession()
        val short = app?.ui?.navigation?.value?.navigation?.context in listOf("SHORTS", "SHORT_VIEW")
        if (!videoId.matches(video)) {
            player.nativeFailure(token, "Player: invalid contentId")
            return
        }
        sessionRequest = scope.launch(player.trace(token) ?: kotlin.coroutines.EmptyCoroutineContext) {
            val streams = try {
                (if (short) clips[video] else null) ?: scope.playbackStep(20000,"Нет ответа при выборе формата") {
                    PilotStreams.resolve(network,video)
                }.also {
                    if (!it.reusableAsGuest && it.accountEpoch != activeAccountEpoch())
                        throw StreamUnavailable("Player · сеанс изменился",FailureDomain.LOGIN_REQUIRED)
                }
            } catch (e: CancellationException) { throw e }
            catch (failure: Exception) {
                if (isActive && player.generation(token) == generation)
                    player.nativeFailure(token,when (failure) {
                        is AppleTransportFailure, is StreamUnavailable, is PlaybackTimeout -> failure.message ?: "Поток недоступен"
                        else -> "Ошибка получения потоков"
                    },when (failure) {
                        is PlaybackTimeout -> FailureDomain.TIMEOUT
                        is StreamUnavailable -> failure.domain
                        is AppleTransportFailure -> failure.details.domain ?: FailureDomain.OTHER
                        else -> FailureDomain.KOTLIN
                    })
                return@launch
            }
            if (isActive && player.generation(token) == generation) {
                if (short && video in neighbours && streams.reusableAsGuest) clips[video] = streams
                try {
                    surface.sessionReady(token, generation, short, streams)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) {
                    player.nativeFailure(token,"Не удалось передать поток плееру",FailureDomain.KOTLIN)
                }
            }
        }
    }
    fun playbackFailure(token: Int, reason: String) {
        player.nativeFailure(token, reason)
    }
    private var app: Application? = null
    private var visibility: ((Boolean) -> Unit)? = null
    private var visible = true
    private var visiblePage: ApplePage? = null
    private var previewEpoch = 1L
    private var counter = 0
    private class Response(val reply: HttpsReply?, val metrics: Measurement, val cleared: Boolean)
    private val requests = mutableMapOf<Int, CompletableDeferred<Response>>()
    private val playlistNext = PlaylistNext()
    private var webSignedIn = false
    private val network = transport(null)
    private fun activeAccountEpoch() = app?.ui?.account?.value?.takeIf {
        it.connected && it.result != AccountResult.EXPIRED
    }?.epoch
    private fun transport(web: AppleWebFeedServices?) = object : NetworkTransport, PlayerAuthorization {
        override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply {
            if (web != null || body == null || "playlistId" !in body ||
                url.substringBefore('?') != "$YOUTUBE/youtubei/v1/${Endpoint.NEXT.path}")
                return checkNotNull(exchange(url,headers,body,null))
            return withContext(Dispatchers.Main.immediate) {
                val profile = (services as? AppleWebFeedServices)?.takeIf { webSignedIn }
                val account = (services as? ApplePlayerServices)?.takeIf { activeAccountEpoch() != null }
                playlistNext.request(url,body,profile != null || account != null) { payload,signed ->
                    if (!signed) checkNotNull(exchange(url,headers,payload,null))
                    else if (profile != null) checkNotNull(exchange(url,headers,payload,null,profile))
                    else exchange(url,headers,payload,requireNotNull(account))
                        ?: throw ProviderFailure("Сеанс плейлиста завершён")
                }
            }
        }

        override suspend fun requestPlayer(url:String, headers:Map<String,String>, body:String):AccountPlayerReply? {
            if (web != null || !url.startsWith(PilotStreams.PLAYER + "&")) return null
            val account = services as? ApplePlayerServices ?: return null
            val epoch = activeAccountEpoch() ?: return null
            val reply = exchange(url,headers,body,account) ?: return null
            return if (activeAccountEpoch() == epoch) AccountPlayerReply(reply,epoch) else null
        }

        private suspend fun exchange(url:String, headers:Map<String,String>, body:String?,
                                     account:ApplePlayerServices?, profile:AppleWebFeedServices? = web):HttpsReply? =
            withContext(Dispatchers.Main.immediate) {
                val id = ++counter
                val wait = CompletableDeferred<Response>()
                val trace = currentCoroutineContext()[TraceLink]
                val step = when {
                    url.startsWith(PilotStreams.PLAYER) -> Stage.FORMATS
                    body == null -> Stage.GET
                    else -> Stage.POST
                }
                requests[id] = wait
                trace?.emit(Address.NET,step,ResultKind.STARTED,Measurement(request=id))
                try {
                    if (account != null) {
                        if (!account.fetchPlayerIfSignedIn(id,url,headers,requireNotNull(body))) {
                            trace?.emit(Address.NET,step,ResultKind.SKIPPED,Measurement(request=id))
                            return@withContext null
                        }
                    } else if (profile == null) services.fetch(id, url, headers, body)
                    else profile.fetchWebFeed(id, url, headers, body)
                    val response = if (trace?.generation != null || body?.contains("playlistId") == true) {
                        withTimeoutOrNull(12000) { wait.await() } ?: throw AppleTransportFailure(
                            Stage.TRANSPORT,Measurement(request=id,domain=FailureDomain.TIMEOUT))
                    } else wait.await()
                    if (account == null && response.metrics.status == 403) {
                        trace?.emit(Address.NET,Stage.CLEAR,if (response.cleared) ResultKind.OK else ResultKind.SKIPPED,
                            response.metrics)
                    }
                    val reply = response.reply ?: throw AppleTransportFailure(Stage.UTF8,
                        response.metrics.copy(domain=FailureDomain.UTF8))
                    trace?.emit(Address.NET,step,if (reply.status in 200..299) ResultKind.OK else ResultKind.FAILED,
                        response.metrics)
                    reply
                } catch (e: CancellationException) {
                    trace?.emit(Address.NET,step,ResultKind.CANCELLED,Measurement(request=id))
                    throw e
                } catch (e: AppleTransportFailure) {
                    trace?.emit(Address.NET,e.stage,ResultKind.FAILED,e.details)
                    throw e
                } catch (e: Exception) {
                    trace?.emit(Address.NET,Stage.TRANSPORT,ResultKind.FAILED,Measurement(request=id,domain=FailureDomain.KOTLIN))
                    throw e
                } finally {
                    requests.remove(id)
                    services.cancel(id)
                }
            }
    }
    private val writeChecks = mutableMapOf<Int,() -> Boolean>()
    fun currentWrite(ticket: Int) = writeChecks[ticket]?.invoke() == true
    private val pendingLibrary = mutableMapOf<Int,CompletableDeferred<HttpsReply>>()
    fun libraryReply(ticket: Int, status: Int, json: String) {
        pendingLibrary[ticket]?.complete(HttpsReply(status,json))
    }

    private data class IdReply(val value: VideoIdPage, val failure:String, val profile:WebProfile? = null)
    private val pendingIds = mutableMapOf<Int,CompletableDeferred<IdReply>>()
    fun webProfileReply(ticket:Int,signedIn:Boolean,hasHistory:Boolean,failure:String) {
        val wait = pendingIds[ticket]?.takeIf { it.isActive } ?: return
        val active = signedIn && failure.isEmpty()
        if (active != webSignedIn) playlistNext.reset()
        webSignedIn = active
        wait.complete(IdReply(VideoIdPage(emptyList()),failure,WebProfile(signedIn,hasHistory)))
    }
    fun sourceLoggedOut(ticket:Int, noGuestCookies:Boolean = false) {
        webSignedIn = false
        playlistNext.reset()
        pendingIds[ticket]?.complete(IdReply(VideoIdPage(emptyList(),loggedIn=false,noGuestCookies=noGuestCookies),""))
    }
    fun videoIdsReply(ticket:Int,videoIds:List<String>,nextPageToken:String,failure:String) {
        val waiter = pendingIds[ticket] ?: return
        waiter.complete(IdReply(VideoIdPage(videoIds.toList(),nextPageToken.takeIf { it.isNotBlank() }),failure))
    }
    private fun idProvider():VideoIdProvider? {
        val web = services as? AppleWebFeedServices
        val provider = services as? AppleVideoIdProvider
        if (web == null && provider == null) return null
        suspend fun request(timeout:Long, start:(Int)->Unit):IdReply {
            val ticket = ++counter
            val wait = CompletableDeferred<IdReply>()
            pendingIds[ticket] = wait
            try {
                start(ticket)
                return withTimeoutOrNull(timeout) { wait.await() }
                    ?: IdReply(VideoIdPage(emptyList()),"Источник не ответил вовремя")
            } finally {
                pendingIds.remove(ticket)
                if (web != null) web.cancelWebProfile(ticket) else provider?.cancelVideoIds(ticket)
            }
        }
        val ids = VideoIdProvider { feed, token ->
            val reply = request(35000) {
                requireNotNull(provider).requestVideoIds(it,feed == VideoFeed.SHORTS,token.orEmpty())
            }
            if (reply.failure.isNotEmpty()) throw ProviderFailure(reply.failure)
            reply.value
        }
        val settings = services as? AppleSourceSettings ?: return ids
        return object : VideoIdProvider by ids, SourceSettings {
            override val sharedWebSession = settings.sharedWebSession
            override val webFeeds = web?.let { service ->
                object : WebFeeds {
                    override val transport = this@AppleHost.transport(service)
                    override suspend fun profile(): WebProfile {
                        val reply = request(35000,service::requestWebProfile)
                        if (reply.failure.isNotEmpty()) throw ProviderFailure(reply.failure)
                        return requireNotNull(reply.profile)
                    }
                }
            }
            override fun configuration(feed:VideoFeed) = settings.sourceConfiguration(feed == VideoFeed.SHORTS)
            override suspend fun configure(feed:VideoFeed,operation:String,draft:String):SourceEdit {
                val reply = request(if (operation == "login") 300000 else 35000) {
                    settings.editSource(it,feed == VideoFeed.SHORTS,operation,draft)
                }
                return SourceEdit(if (reply.failure.isEmpty()) Accepted() else Rejected(reply.failure),
                    noGuestCookies=reply.value.noGuestCookies)
            }
        }
    }
    private val pendingAccounts = mutableMapOf<Int,CompletableDeferred<AccountReply>>()
    private fun accountAdapter(): AccountAdapter? {
        val backend = services as? AppleAccountServices ?: return null
        if (!backend.configured) return null
        return object : AccountAdapter, AccountWriter, AccountReader {
            override suspend fun library(operation: String, ids: String, token: String): HttpsReply {
                val api = backend as? AppleLibraryServices ?: return HttpsReply(403,"")
                val ticket = ++counter
                val value = CompletableDeferred<HttpsReply>()
                pendingLibrary[ticket] = value
                try {
                    api.libraryRequest(ticket,operation,ids,token)
                    return withTimeoutOrNull(32000) { value.await() } ?: HttpsReply(0,"")
                } finally {
                    pendingLibrary.remove(ticket)
                    api.cancelLibrary(ticket)
                }
            }
            override val supportsWrites = backend is AppleWriteServices
            override suspend fun write(request: AccountWrite, valid: () -> Boolean): AccountReply {
                val writer = backend as? AppleWriteServices ?: return AccountReply(AccountResult.DENIED)
                val ticket = ++counter
                val result = CompletableDeferred<AccountReply>()
                pendingAccounts[ticket] = result
                writeChecks[ticket] = valid
                try {
                    writer.accountWrite(ticket,request.action.name,request.video,request.channel,request.value)
                    return withTimeoutOrNull(180000) { result.await() } ?: AccountReply(AccountResult.NETWORK)
                } finally {
                    pendingAccounts.remove(ticket)
                    writeChecks.remove(ticket)
                    backend.cancelAccount(ticket)
                }
            }
            override suspend fun perform(action: AccountAction): AccountReply {
                val ticket = ++counter
                val result = CompletableDeferred<AccountReply>()
                pendingAccounts[ticket] = result
                try {
                    backend.accountRequest(ticket,action.name)
                    return withTimeoutOrNull(180000) { result.await() } ?: AccountReply(AccountResult.NETWORK)
                } finally {
                    pendingAccounts.remove(ticket)
                    backend.cancelAccount(ticket)
                }
            }
        }
    }
    fun accountReply(ticket: Int, outcome: String, status: Int, tokenEndpoint: Boolean) {
        val result = AccountResult.entries.firstOrNull { it.name == outcome } ?: AccountResult.FAILED
        pendingAccounts[ticket]?.complete(AccountReply(result,status.takeIf { it in 100..599 },tokenEndpoint))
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
    internal fun reply(ticket: Int, status: Int, text: String) =
        response(ticket,status,text,-1,text.encodeToByteArray().size.toLong())

    fun response(ticket: Int, status: Int, text: String?, declared: Long, received: Long) =
        sessionResponse(ticket,status,text,declared,received,cleared=false)

    fun sessionResponse(ticket: Int, status: Int, text: String?, declared: Long, received: Long, cleared: Boolean) {
        val metrics = Measurement(request=ticket,status=status,declared=declared.takeIf { it >= 0 },
            received=received,read=BodyRead.COMPLETE)
        requests[ticket]?.complete(Response(text?.let { HttpsReply(status,it) },metrics,cleared))
    }

    fun blocked(ticket: Int) {
        requests[ticket]?.completeExceptionally(AppleTransportFailure(Stage.POLICY,
            Measurement(request=ticket,domain=FailureDomain.POLICY)))
    }

    fun failed(ticket: Int, domain: String, code: Int, cause: Int?) {
        requests[ticket]?.completeExceptionally(AppleTransportFailure(Stage.TRANSPORT,
            Measurement(request=ticket,domain=safeDomain(domain),code=code,cause=cause)))
    }

    private fun safeDomain(domain: String) = when (domain) {
        "NSURLErrorDomain" -> FailureDomain.URL
        "AVFoundationErrorDomain" -> FailureDomain.AVFOUNDATION
        "NSPOSIXErrorDomain" -> FailureDomain.POSIX
        else -> FailureDomain.OTHER
    }

    fun playbackEvent(token: Int, stage: String, result: String, request: Int, http: Int, declared: Long,
                      received: Long, body: String, chunks: Int, position: Long, processed: Long,
                      domain: String?, code: Int?, cause: Int?) {
        val link = player.trace(token) ?: return
        val point = Stage.entries.find { it.name == stage } ?: return
        val outcome = ResultKind.entries.find { it.name == result } ?: return
        link.emit(Address.MEDIA,point,outcome,Measurement(
            request.takeIf { it > 0 },http.takeIf { it in 100..599 },declared.takeIf { it >= 0 },
            received.takeIf { it >= 0 },BodyRead.entries.find { it.name == body },chunks.takeIf { it >= 0 },
            domain?.let(::safeDomain),code,cause,position.takeIf { it >= 0 },processed.takeIf { it >= 0 }))
    }
    fun active() {
        if (closing) return
        app?.let {
            it.resumeDiagnostics()
            observe(it)
        }
    }
    fun foreground(active: Boolean) {
        player.foreground = active
        visible = active
        warm(if (active) visiblePage else null)
        if (active) this.active()
        visibility?.invoke(active)
    }
    fun seekResult(token: Int, seconds: Double, actual: Double, accepted: Boolean) {
        if (player.generation(token) != null) (display as? AppleSeekDisplay)?.seekResult(seconds,actual,accepted)
    }
    fun frameShown(token: Int, video: String) {
        if (player.generation(token) != null && player.presenting(video)) (display as? AppleSeekDisplay)?.frameShown(video)
    }

    fun window(token:Int, live:Boolean, start:Double, end:Double, fps:Double, buffered:Double) {
        if (!listOf(start,end,fps,buffered).all { it.isFinite() && it >= 0 }) return
        player.options(token,player.menu.copy(live=live,windowStart=start,windowEnd=end,fps=fps,bufferedMs=(buffered*1000).toLong()))
    }
    fun playbackOptions(token: Int, rate: Double, muted: Boolean, quality: String, audio: String, captions: String,
                        format: String, qualities: List<String>, tracks: List<String>, subtitles: List<String>) {
        player.options(token, player.menu.copy(rate=rate, muted=muted, quality=quality, audio=audio, subtitles=captions, format=format,
            qualities=qualities.snapshotList(), audioTracks=tracks.snapshotList(), captionTracks=subtitles.snapshotList()))
    }

    fun receive(token: Int, video: String, code: Int, time: Double, duration: Double, index: Int) {
        player.update(token, video, code, time, duration, index)

    }
    private var closing = false
    private var starting = false
    private enum class Subscription { LOGS, PROGRESS, SCREEN }
    private val observers = mutableMapOf<Subscription, Job>()

    private fun observe(instance: Application) {
        val ui = instance.ui
        fun watch(key: Subscription, collect: suspend () -> Unit) {
            if (observers[key]?.isCompleted == false) return
            val job = scope.launch(start=CoroutineStart.LAZY) {
                var backoff = 100L
                while (isActive && app === instance && !closing) {
                    try {
                        collect()
                        return@launch
                    } catch (_: Exception) {
                        ensureActive()
                        if (closing) return@launch
                        if (backoff == 100L) instance.observerFailed()
                        delay(backoff)
                        backoff = (backoff * 2).coerceAtMost(5000L)
                    }
                }
            }
            observers[key] = job
            job.start()
        }
        if (display is AppleLogDisplay) watch(Subscription.LOGS) {
            ui.traces?.collect(display::diagnostics)
        }
        watch(Subscription.PROGRESS) {
            ui.positions.collect { display.progress(it.milliseconds / 1000.0) }
        }
        watch(Subscription.SCREEN) {
            combine(ui.navigation,ui.collections,ui.playback,ui.query,combine(ui.settings,ui.account,::Pair)) {
                nav,feed,media,query,values ->
                    if (ui.sameAccount(feed,values.second)) ApplePage(nav,feed,media,query,values.first,values.second) else null
            }.filterNotNull().collect { page ->
                if (previewEpoch != page.accountEpoch) {
                    playlistNext.reset()
                    warm(null)
                    previewEpoch = page.accountEpoch
                }
                visiblePage = page
                warm(page)
                display.display(page)
            }
        }
    }
    fun start() {
        if (closing || starting || app != null) return
        starting = true
        scope.launch {
            try {
                val instance = Application.create(Dispatchers.Main.immediate, storage, network, player, lifecycle,
                    rememberLastVideo = true, preloadShorts = true,
                    diagnosticDisk = (services as? AppleLogServices)?.diagnosticDisk,
                    traceEnvironment = (services as? AppleLogServices)?.traceEnvironment,
                    accountAdapter = accountAdapter(),videoIdProvider = idProvider(),localHistory = history)
                if (closing) { instance.close(); return@launch }
                app = instance
                observe(instance)
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { display.report("Не удалось запустить ядро") }
            finally { starting = false }
        }
    }
    private fun activate(item: AppleItem, text: String, seconds: Double) {
        val ui = app?.ui ?: return
        val input = when (item.command.offer.action) {
            exportTrace -> text.takeIf { it.isNotEmpty() }?.let(Input::Text)
            detailedTrace,originalTitles,clearBlocked -> Input.Toggle(!item.checked)
            Action.QUERY, in sourceActions, in writes, backgroundModeAction, sleepAction, in playbackActions -> Input.Text(text)
            originalAudioAction -> Input.Toggle(!ui.playback.value.config.originalAudio)
            autoShortAction -> Input.Toggle(!ui.playback.value.config.autoShort)
            Action.SEEK -> Input.Position((seconds * 1000).toLong())
            Action.AUTOPLAY -> Input.Toggle(!ui.playback.value.config.autoplay)
            Action.PIP_ENABLED -> Input.Toggle(!ui.playback.value.config.pip)
            else -> null
        }
        scope.launch {
            try {
                val result = ui.activate(item.command, input)
                if (result is Rejected && item.command.offer.action in setOf(Action.SEEK,frameSeek))
                    (display as? AppleSeekDisplay)?.seekResult(seconds,0.0,false)
                if (result is Rejected && !result.cancelled && item.action != "CHANNEL_INFO") display.report(result.reason)
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { display.report("Не удалось выполнить команду") }
        }
    }
    internal suspend fun awaitClosed() = scope.coroutineContext.job.join()

    fun close() {
        if (closing) return
        closing = true
        observers.values.forEach { it.cancel() }
        observers.clear()
        history?.close()
        playlistNext.reset()
        webSignedIn = false
        visiblePage = null
        warm(null)
        cancelSession()
        scope.launch {
            try { app?.close() } finally {
                app = null
                scope.cancel()
            }
        }
    }
}
