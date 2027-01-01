package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow

enum class ContextKind {
    HOME, HOME_TAB, SUBSCRIPTIONS, SHORTS, CHANNEL, CHANNEL_TAB, WATCH, COMMENTS, SEARCH, SHORT_LIBRARY, LIBRARY,
}
enum class ContentKind { VIDEO, SHORT, PLAYLIST, POST, COMMENT, CHANNEL }

data class Occurrence(
    val params: String? = null,
    val playerParams: String? = null,
    val sequenceParams: String? = null,
    val playlistId: String? = null,
    val index: Int? = null,
)

data class RequestContext(
    val kind: ContextKind,
    val query: String? = null,
    val contentId: String? = null,
    val channelId: String? = null,
    val section: String? = null,
    val params: String? = null,
    val initialToken: String? = null,
    val endpoint: Endpoint? = null,
    val occurrence: Occurrence? = null,
    val webProfile: Long? = null,
)

enum class Endpoint { SEARCH, BROWSE, NEXT, RESOLVE, REEL_ITEM, REEL_SEQUENCE }

data class Cursor(val context: RequestContext, val value: String, val endpoint: Endpoint, val webProfile: Long? = null)
data class PlaylistLaunch(val id: String, val videoId: String, val index: Int, val params:String? = null) {
    fun watchItem() = ContentRow(videoId, ContentKind.VIDEO, occurrence = Occurrence(params = params, playlistId = id, index = index))
}
data class ContentRow(
    val id: String,
    val kind: ContentKind,
    val title: String = "",
    val channelId: String? = null,
    val channelName: String = "",
    val thumbnail: String? = null,
    val channelAvatar: String? = null,
    val occurrence: Occurrence? = null,
    val playlist: PlaylistLaunch? = null,
    val text: String = "",
    val author: String = "",
    val published: String = "",
    val countText: String = "",
    val images: List<String> = emptyList(),
    val likes: Long? = null,
    val durationText: String = "",
    val live:Boolean = false, val podcast:Boolean = false, val originalTitle:String = "",
)

data class Section(val id: String, val label: String, val request: RequestContext, val shorts: Boolean = false)
data class Channel(val id: String, val name: String, val avatar: String?, val description: String?,
                   val banner: String? = null, val handle: String = "", val stats: String = "")
data class Comments(val request: RequestContext, val count: Int?)
data class PlaybackLinks(val next: ContentRow?, val previous: ContentRow?, val delaySeconds: Int?)
data class Page(
    val rows: List<ContentRow>,
    val continuation: Cursor? = null,
    val sections: List<Section> = emptyList(),
    val defaultSection: String? = null,
    val channel: Channel? = null,
    val current: ContentRow? = null,
    val playback: PlaybackLinks? = null,
    val comments: Comments? = null,
    val count: Int? = null,
    val suggestSearch: Boolean = false,
)

data class NetworkSession(val id: Long, val authenticated: Boolean = false)
data class HttpsReply(val status: Int, val body: String)
interface NetworkTransport {
    suspend fun request(url: String, headers: Map<String, String>, body: String? = null): HttpsReply
    fun release() {}
}

data class PageRequest(val context: RequestContext, val cursor: Cursor? = null, val refresh: Boolean = false,
                       val previous:Set<String> = emptySet())

class Net(
    private val scope: CoroutineScope,
    private val transport: NetworkTransport,
    parsingDispatcher: CoroutineDispatcher = Dispatchers.Default,
    accountAdapter: AccountAdapter? = null,
    private val videoIdProvider: VideoIdProvider? = null,
) : Executor, CommandProvider, SettingsOwner {
    override val address = Address.NET
    // Account responses never enter guest collections or the media transport.
    internal var accountSession = NetworkSession(1)
        private set
    private var subscriptions: AccountFeed? = null
    private val sourceSettings = videoIdProvider as? SourceSettings
    internal val sharedWebSession = sourceSettings?.sharedWebSession == true
    internal val youtubeFeeds = sourceSettings?.webFeeds != null
    private var webSource: YouTubeSource? = null
    override val settingActions = when {
        sourceSettings == null -> emptySet()
        sharedWebSession -> setOf(homeSourceAction)
        else -> sourceActions
    }
    private fun values() = SourceValues(sourceSettings?.configuration(VideoFeed.HOME).orEmpty(),
        sourceSettings?.configuration(VideoFeed.SHORTS).orEmpty())
    private val config = Publication<SettingValues>(values())
    override val settingValues = config.updates
    internal val hasSourceSettings get() = sourceSettings != null
    private val changed = Publication<SourceChange>()
    internal val sourceChanges = changed.updates
    private var editing = false
    private var webRevision = 0L
    private fun webChanged(targets: Collection<VideoFeed>, cleared: Boolean = false, noGuestCookies: Boolean = false) {
        if (sharedWebSession) {
            webRevision++
            webSource = null
        }
        val feeds = if (sharedWebSession || cleared) VideoFeed.entries else targets
        feeds.forEach { account?.sourceStatus(it,false) }
        feeds.forEach { changed.publish(SourceChange(it,cleared,noGuestCookies)) }
    }
    internal val subscriptionFallback get() = accountView.value.let {
        it.connected && it.deferredSource && it.expiredFeeds.isNotEmpty()
    }

    override suspend fun updateSetting(message:Message<SettingChange>):Outcome {
        val settings = sourceSettings ?: return Rejected("Источник недоступен")
        if (message.from != Settings.ID || editing) return Rejected("Настройки заняты")
        val target = when (message.body.action) {
            homeSourceAction -> VideoFeed.HOME
            shortSourceAction -> VideoFeed.SHORTS
            else -> return Rejected("Неизвестный источник")
        }
        val payload = (message.body.value as? Input.Text)?.value ?: return Rejected("Нет настроек")
        val operation = payload.substringBefore('\n')
        if (operation !in setOf("save","test","login","clear") || payload.length > 160000 ||
            sharedWebSession && (target != VideoFeed.HOME || operation !in setOf("login","clear")))
            return Rejected("Проверьте параметры источника")
        editing = true
        try {
            val (outcome, noGuestCookies) = settings.configure(target,operation,payload.substringAfter('\n',""))
            config.publish(values())
            if (outcome is Accepted && operation != "test") webChanged(listOf(target), operation == "clear", noGuestCookies)
            return outcome
        } finally { editing = false }
    }
    private val reader = accountAdapter as? AccountReader
    private val parser = parsingDispatcher
    private fun newLibrary(): AccountFeed? {
        val owner = accountSession
        return reader?.let { backend ->
            AccountFeed(object : AccountReader {
                override suspend fun library(operation:String,ids:String,token:String):HttpsReply {
                    val response = backend.library(operation,ids,token)
                    if (owner != accountSession) throw CancellationException("Account changed")
                    if (response.status == 401) account?.readExpired()
                    return response
                }
            },parser)
        }
    }
    private val account = accountAdapter?.let { adapter ->
        Account(adapter) { signedIn ->
            webSource = null
            accountSession = NetworkSession(accountSession.id + 1, signedIn)
            subscriptions = if (signedIn) newLibrary() else null
        }
    }
    private var control: Control? = null
    private var journal: DiagnosticJournal? = null
    private var restore: kotlinx.coroutines.Job? = null
    internal val hasMoreCreators get() = subscriptions?.hasMoreCreators == true
    internal val subscriptionChannels get() = subscriptions?.completeFollows
    internal val writeSession get() = accountSession.id.takeIf { account?.writable == true }
    internal val accountView = account?.snapshots ?: MutableStateFlow(AccountView())
    override val commandOffers = account?.commands ?: Publication<OfferSelector>({ emptyList() }).updates

    override fun connect(links: Links) {
        if (account != null) {
            control = links.require(Address.CONTROL)
            journal = links.require<Supervisor>(Address.SUPERVISOR).trace
        }
    }

    override suspend fun init() {
        val user = account ?: return
        restore = scope.launch { user.run(AccountAction.RESTORE,journal?.link(Dispatch())) }
    }

    override suspend fun execute(message: Message<Execution>): Outcome {
        if (control?.accepts(message,address) != true || account == null)
            return Rejected("Операция аккаунта недоступна")
        val body = message.body
        if (body.action == sourceLater || body.action == sourceLogin) {
            val target = accountView.value.expiredFeeds.firstOrNull() ?: return Rejected("Сессия изменилась")
            if (body.command.offer.contentId != target.name) return Rejected("Источник изменился")
            if (body.action == sourceLater) {
                account.sourcePrompt(later=true,presenting=false)
                return Accepted()
            }
            val settings = sourceSettings ?: return Rejected("Источник недоступен")
            if (editing) return Rejected("Настройки заняты")
            val owner = accountSession
            editing = true
            account.sourcePrompt(later=false,presenting=true)
            try {
                val answer = settings.configure(target,"login",settings.configuration(target)).outcome
                if (owner != accountSession) return Rejected("Аккаунт изменился",cancelled=true)
                if (answer is Accepted) webChanged(accountView.value.expiredFeeds)
                return answer
            } finally {
                editing = false
                account.sourcePrompt(later=false,presenting=false)
            }
        }
        if (body.action in writes) {
            val binding = body.command.offer.binding
            val video = binding?.content ?: return Rejected("Нет ролика")
            val channel = if (body.action == subscribe || body.action == unsubscribe || body.action == chatMessage)
                body.command.offer.contentId.orEmpty() else ""
            val input = (body.input as? Input.Text)?.value.orEmpty().trim()
            return account.write(AccountWrite(body.action,video,channel,input)) {
                binding.session == writeSession && control?.accepts(message,address) == true
            }
        }
        val action = when (message.body.action) {
            signIn -> AccountAction.SIGN_IN
            signOut -> AccountAction.SIGN_OUT
            else -> return Rejected("Неизвестное действие")
        }
        return account.run(action,message.dispatch.link)
    }

    override fun disconnect() {
        control = null
        account?.close()
        restore?.cancel()
        journal = null
    }

    var session = NetworkSession(1)
        private set
    private val source = YouTubeSource(transport, parsingDispatcher) { session }
    private val operations = mutableSetOf<Deferred<Page>>()

    fun resetSession(): NetworkSession {
        session = NetworkSession(session.id + 1)
        source.reset()
        webSource = null
        operations.forEach { it.cancel() }
        operations.clear()
        return session
    }

    override suspend fun dispose() {
        restore?.join()
        val pending = operations.toList()
        resetSession()
        pending.forEach { it.join() }
        sourceSettings?.webFeeds?.transport?.release()
        transport.release()
    }

    internal suspend fun live(message:Message<ChatQuery>): ChatBatch {
        val q = message.body
        val owner = accountSession
        if (message.from != Address.FEED || !owner.authenticated || q.epoch != owner.id || !videoId.matches(q.video))
            throw ProviderFailure("Войдите в Google для чтения чата.")
        val result = reader?.chat(q,parser) ?: throw ProviderFailure("Чат недоступен.")
        if (owner != accountSession) throw CancellationException("Account changed")
        return result
    }

    internal suspend fun titles(message:Message<List<String>>): Map<String,String> {
        val owner = accountSession
        if (message.from != Address.FEED || !owner.authenticated || reader == null) return emptyMap()
        val ids = message.body.filter(videoId::matches).distinct().take(50)
        if (ids.isEmpty()) return emptyMap()
        val response = reader.library("videos",ids.joinToString(","),"")
        if (owner != accountSession || response.status != 200) return emptyMap()
        return kotlinx.coroutines.withContext(parser) {
            kotlinx.serialization.json.Json.parseToJsonElement(response.body).at("items").array().mapNotNull { item ->
                val id = item.at("id").string()?.takeIf { it in ids } ?: return@mapNotNull null
                item.at("snippet","title").string()?.takeIf(String::isNotBlank)?.let { id to it }
            }.toMap()
        }
    }

    private fun signedSource(web:WebFeeds) = webSource ?: YouTubeSource(web.transport,parser) { session }
        .also { webSource = it }

    internal suspend fun notifications(message:Message<Unit>):List<PersonalNotice>? {
        require(message.from == Address.FEED)
        val web = sourceSettings?.webFeeds ?: return null
        val owner = session
        val accountOwner = accountSession
        val revision = webRevision
        fun validate() {
            if (owner != session || accountOwner != accountSession || revision != webRevision)
                throw CancellationException("Notification session changed")
        }
        val profile = web.profile()
        validate()
        if (!profile.signedIn) return null
        return signedSource(web).notifications(owner).also { validate() }
    }

    suspend fun page(message: Message<PageRequest>): Page {
        val (context, cursor) = message.body
        val query = message.body
        val first = fetch(context,cursor,message.dispatch.link,query.refresh)
        val next = first.continuation
        if (query.refresh && cursor == null && next != null && next.context == context &&
            (context.kind in setOf(ContextKind.HOME,ContextKind.HOME_TAB,ContextKind.SHORTS) ||
                youtubeFeeds && context.kind == ContextKind.WATCH) &&
            query.previous.isNotEmpty() && first.rows.isNotEmpty() && first.rows.all { it.id in query.previous }) {
            val more = fetch(context,next,message.dispatch.link)
            if (more.rows.isNotEmpty()) return first.copy(rows=more.rows,
                continuation=more.continuation?.takeUnless { it == next })
        }
        return first
    }

    suspend fun query(query: String): Page = fetch(RequestContext(ContextKind.SEARCH, query = query))
    suspend fun collection(context: RequestContext, cursor: Cursor? = null): Page = fetch(context, cursor)

    private suspend fun fetch(context: RequestContext, cursor: Cursor? = null, trace: TraceLink? = null,
                              refresh:Boolean = false): Page {
        val owner = accountSession
        if (owner.authenticated && context.kind == ContextKind.SUBSCRIPTIONS) {
            if (accountView.value.result == AccountResult.NO_CHANNEL)
                throw ProviderFailure("У аккаунта нет канала YouTube. Выберите другой аккаунт в настройках.")
            val library = (if (refresh) newLibrary() else subscriptions)
                ?: throw ProviderFailure("Нет доступа к подборке аккаунта")
            trace?.emit(address,Stage.SUBSCRIPTIONS,ResultKind.STARTED)
            try {
                val page = library.page(context,cursor,requireNotNull(account),limit=10) { owner == accountSession }
                if (owner != accountSession) throw CancellationException("Account changed")
                if (refresh) subscriptions = library
                trace?.emit(address,Stage.SUBSCRIPTIONS,ResultKind.OK,Measurement(processed=page.rows.size.toLong()))
                return page
            } catch (e:Exception) {
                trace?.emit(address,Stage.SUBSCRIPTIONS,if (e is CancellationException) ResultKind.CANCELLED else ResultKind.FAILED)
                throw e
            }
        }
        val operationSession = session
        val guestFeed = sharedWebSession && !owner.authenticated && cursor == null &&
            context.kind in setOf(ContextKind.HOME, ContextKind.SHORTS)
        val revision = webRevision
        val web = sourceSettings?.webFeeds?.takeIf {
            context.kind in setOf(ContextKind.HOME, ContextKind.HOME_TAB, ContextKind.SHORTS, ContextKind.SHORT_LIBRARY)
        }
        val external = web != null || guestFeed || owner.authenticated && context.kind in setOf(
            ContextKind.HOME, ContextKind.HOME_TAB, ContextKind.SHORTS, ContextKind.SHORT_LIBRARY)
        val job = scope.async(trace ?: kotlin.coroutines.EmptyCoroutineContext) {
            if (!external) return@async source.page(context,cursor,operationSession)
            require(cursor == null || cursor.context == context)
            val target = if (context.kind == ContextKind.SHORTS || context.kind == ContextKind.SHORT_LIBRARY)
                VideoFeed.SHORTS else VideoFeed.HOME
            if (web != null) {
                val profile = web.profile()
                if (owner != accountSession || operationSession != session || revision != webRevision)
                    throw CancellationException("Feed session changed")
                if (owner.authenticated && target == VideoFeed.HOME) {
                    account?.sourceStatus(target,!profile.signedIn)
                    if (!profile.signedIn) return@async Page(emptyList())
                }
                // Never replay a signed-in continuation or topic in the guest jar, or vice versa.
                val binding = revision.takeIf { profile.signedIn }
                if (cursor != null && cursor.webProfile != binding ||
                    context.kind == ContextKind.HOME_TAB && context.webProfile != binding)
                    throw ProviderFailure("Сессия YouTube изменилась. Обновите ленту.")
                if (!profile.signedIn && target == VideoFeed.HOME && !profile.hasHistory)
                    return@async Page(emptyList(),suggestSearch=true)
                val client = if (profile.signedIn) signedSource(web) else source
                val page = try {
                    client.page(context,cursor,operationSession)
                } catch (error:ProviderFailure) {
                    // YouTube's guest history prompt is an empty HOME, not a failed request.
                    if (error.homeNudge && !profile.signedIn && context.kind == ContextKind.HOME)
                        Page(emptyList())
                    else throw error
                }
                return@async page.copy(
                    continuation = page.continuation?.copy(webProfile=binding),
                    sections = page.sections.map {
                        if (it.request.kind == ContextKind.HOME_TAB)
                            it.copy(request=it.request.copy(webProfile=binding))
                        else it
                    })
            }
            if (subscriptionFallback && (target == VideoFeed.HOME || target in accountView.value.expiredFeeds)) return@async Page(emptyList())
            val response = videoIdProvider?.load(target,cursor?.value) ?: VideoIdPage(emptyList())
            fun valid() = owner == accountSession && operationSession == session && revision == webRevision
            if (!valid()) throw CancellationException("Account changed")
            if (guestFeed && response.videoIds.isEmpty()) {
                if (response.noGuestCookies) return@async Page(emptyList(),suggestSearch=target == VideoFeed.HOME)
                // A guest with an existing cookie can still receive YouTube's ordinary browse page.
                return@async source.page(context,null,operationSession)
            }
            if (!guestFeed && sourceSettings != null) account?.sourceStatus(target,!response.loggedIn)
            if (!guestFeed && !response.loggedIn) return@async Page(emptyList())
            val kind = if (target == VideoFeed.HOME) ContentKind.VIDEO else ContentKind.SHORT
            val rows = response.videoIds.asSequence().filter(videoId::matches).distinct()
                .map { ContentRow(it,kind) }.toList()
            if (rows.isEmpty()) return@async Page(emptyList())
            if (guestFeed) return@async Page(transport.guestCards(rows,parser,::valid))
            val next = response.nextPageToken?.takeIf { it.isNotBlank() && it != cursor?.value }
            val page = Page(rows,next?.let { Cursor(context,it,
                if (target == VideoFeed.HOME) Endpoint.BROWSE else Endpoint.REEL_SEQUENCE) })
            val library = subscriptions ?: throw ProviderFailure("Нет доступа к YouTube")
            library.metadata(page,requireNotNull(account),requireDetails=true,valid=::valid)
        }
        operations += job
        try {
            val result = job.await()
            if (operationSession != session || owner != accountSession || external && revision != webRevision)
                throw CancellationException("Network session changed")
            return result
        } finally {
            job.cancel()
            operations.remove(job)
        }
    }
}
