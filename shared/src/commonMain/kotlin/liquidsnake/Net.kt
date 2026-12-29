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
    HOME, HOME_TAB, SUBSCRIPTIONS, SHORTS, CHANNEL, CHANNEL_TAB, WATCH, COMMENTS, SEARCH, SHORT_LIBRARY,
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
)

enum class Endpoint { SEARCH, BROWSE, NEXT, RESOLVE, REEL_ITEM, REEL_SEQUENCE }

data class Cursor(val context: RequestContext, val value: String, val endpoint: Endpoint)
data class PlaylistLaunch(val id: String, val videoId: String, val index: Int) {
    fun watchItem() = ContentRow(videoId, ContentKind.VIDEO, occurrence = Occurrence(playlistId = id, index = index))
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
)

data class NetworkSession(val id: Long, val authenticated: Boolean = false)
data class HttpsReply(val status: Int, val body: String)
interface NetworkTransport {
    suspend fun request(url: String, headers: Map<String, String>, body: String? = null): HttpsReply
    fun release() {}
}

data class PageRequest(val context: RequestContext, val cursor: Cursor? = null, val refresh: Boolean = false,
                       val home:List<ContentRow> = emptyList(),
                       val previous:Set<String> = emptySet(), val resume:Cursor? = null)

class Net(
    private val scope: CoroutineScope,
    private val transport: NetworkTransport,
    parsingDispatcher: CoroutineDispatcher = Dispatchers.Default,
    accountAdapter: AccountAdapter? = null,
) : Executor, CommandProvider {
    override val address = Address.NET
    // Account responses never enter guest collections or the media transport.
    internal var accountSession = NetworkSession(1)
        private set
    private val libraries = mutableMapOf<ContextKind,AccountFeed>()
    private val reader = accountAdapter as? AccountReader
    private val parser = parsingDispatcher
    private val newLibrary = { (accountAdapter as? AccountReader)?.let { AccountFeed(it,parsingDispatcher) } }
    private val account = accountAdapter?.let { adapter ->
        Account(adapter) { signedIn ->
            accountSession = NetworkSession(accountSession.id + 1, signedIn)
            libraries.clear()
            if (signedIn) newLibrary()?.let { source ->
                libraries[ContextKind.HOME] = source
                libraries[ContextKind.SUBSCRIPTIONS] = source
            }
        }
    }
    private var control: Control? = null
    private var journal: DiagnosticJournal? = null
    private var restore: kotlinx.coroutines.Job? = null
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
        operations.forEach { it.cancel() }
        operations.clear()
        return session
    }

    override suspend fun dispose() {
        restore?.join()
        val pending = operations.toList()
        resetSession()
        pending.forEach { it.join() }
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

    suspend fun page(message: Message<PageRequest>): Page {
        val (context, cursor) = message.body
        val query = message.body
        val first = fetch(context,cursor,message.dispatch.link,query.refresh,query.home,query)
        if (!query.refresh || query.previous.isEmpty() ||
            context.kind !in setOf(ContextKind.HOME,ContextKind.HOME_TAB,ContextKind.SHORTS) ||
            (accountSession.authenticated && context.kind == ContextKind.HOME)) return first
        val next = first.continuation
        if (next != null && next.context == context && first.rows.none { it.id !in query.previous }) {
            val more = fetch(context,next,message.dispatch.link)
            return first.copy(rows=(more.rows+first.rows).distinctBy { it.id }
                .sortedBy { it.id in query.previous }, continuation=more.continuation?.takeUnless { it == next })
        }
        if (context.kind == ContextKind.HOME && next == null && first.rows.none { it.id !in query.previous }) {
            val seed = first.rows.lastOrNull { it.kind == ContentKind.VIDEO && videoId.matches(it.id) }
            if (seed != null) {
                val related = fetch(RequestContext(ContextKind.WATCH,contentId=seed.id),trace=message.dispatch.link)
                val extra = related.rows.filter { it.id !in query.previous && it.kind in setOf(ContentKind.VIDEO,ContentKind.SHORT) }
                return first.copy(rows=(extra+first.rows).distinctBy { it.id })
            }
        }
        return first.copy(rows=first.rows.sortedBy { it.id in query.previous })
    }

    suspend fun query(query: String): Page = fetch(RequestContext(ContextKind.SEARCH, query = query))
    suspend fun collection(context: RequestContext, cursor: Cursor? = null): Page = fetch(context, cursor)

    private suspend fun fetch(context: RequestContext, cursor: Cursor? = null, trace: TraceLink? = null, refresh: Boolean = false,
                              home:List<ContentRow> = emptyList(), query:PageRequest? = null): Page {
        if (accountSession.authenticated && context.kind in setOf(ContextKind.HOME,ContextKind.SUBSCRIPTIONS)) {
            val owner = accountSession
            if (accountView.value.result == AccountResult.NO_CHANNEL)
                throw ProviderFailure("У аккаунта нет канала YouTube. Выберите другой аккаунт в настройках.")
            val personalized = (if (refresh) newLibrary() else libraries[context.kind])
                ?: throw ProviderFailure("Нет доступа к подборке аккаунта")
            val stage = if (context.kind == ContextKind.HOME) Stage.PERSONAL_HOME else Stage.SUBSCRIPTIONS
            trace?.emit(address,stage,ResultKind.STARTED)
            try {
                val profile = requireNotNull(account)
                var source = personalized
                var page = source.page(context,cursor,profile) { owner == accountSession }
                if (refresh && query != null && query.previous.isNotEmpty()) {
                    if (context.kind == ContextKind.HOME && page.rows.none { it.id !in query.previous }) {
                        val old = libraries[context.kind]
                        val resume = query.resume?.takeIf { it.context == context && old != null }
                        val next = resume ?: page.continuation
                        if (next != null) {
                            if (resume != null) source = requireNotNull(old)
                            val more = source.page(context,next,profile) { owner == accountSession }
                            page = more.copy(rows=(more.rows+page.rows).distinctBy { it.id })
                        }
                    }
                    if (page.rows.isEmpty()) throw ProviderFailure("Нет свежих данных. Сохранена предыдущая лента.")
                    if (context.kind == ContextKind.HOME)
                        page = page.copy(rows=page.rows.sortedBy { it.id in query.previous })
                }
                if (owner != accountSession) throw CancellationException("Account changed")
                if (refresh) libraries[context.kind] = source
                trace?.emit(address,stage,ResultKind.OK,Measurement(processed=page.rows.size.toLong()))
                return page
            } catch (e: Exception) {
                trace?.emit(address,stage,if (e is CancellationException) ResultKind.CANCELLED else ResultKind.FAILED)
                throw e
            }
        }
        val operationSession = session
        val owner = accountSession
        val shorts = context.kind == ContextKind.SHORTS || context.kind == ContextKind.SHORT_LIBRARY
        val ranking = if (shorts && owner.authenticated) libraries[ContextKind.HOME] else null
        val job = scope.async(trace ?: kotlin.coroutines.EmptyCoroutineContext) {
            val rootClips = context.kind == ContextKind.SHORTS && cursor == null
            val fromHome = if (rootClips) home.filter { it.kind == ContentKind.SHORT } else emptyList()
            var missing:ProviderFailure? = null
            val first = try { source.page(context,cursor,operationSession) }
            catch (failure:ProviderFailure) {
                if (!rootClips || home.isEmpty()) throw failure
                missing = failure
                Page(emptyList(),null)
            }
            if (ranking == null && (!rootClips || home.isEmpty())) return@async first
            if (owner != accountSession) throw CancellationException("Account changed")
            // The root resolver normally yields one seed. Rank it with the first
            // continuation, leaving the original continuation usable on a transient error.
            val more = first.continuation
            val batch = if (ranking != null && rootClips && first.rows.size == 1 && more != null) {
                try {
                    val next = source.page(context,more,operationSession)
                    first.copy(rows=first.rows+next.rows,continuation=next.continuation?.takeUnless { it == more })
                } catch (e: CancellationException) { throw e }
                  catch (_: ProviderFailure) { first }
            } else first
            if (owner != accountSession) throw CancellationException("Account changed")
            fun valid() = owner == accountSession && operationSession == session
            val seed = if (!rootClips) null else
                ranking?.recommendationSeed(requireNotNull(account),::valid)
                    ?: home.firstOrNull { it.kind == ContentKind.VIDEO && videoId.matches(it.id) &&
                        (owner.authenticated || first.rows.isEmpty()) }?.id
            val related = if (seed == null) emptyList() else try {
                source.page(RequestContext(ContextKind.WATCH,contentId=seed),null,operationSession)
                    .rows.filter { it.kind == ContentKind.SHORT && it.id != seed }.take(12)
            } catch (_: ProviderFailure) { emptyList() }
            if (!valid()) throw CancellationException("Account changed")
            val mixed = batch.copy(rows=(fromHome+related+batch.rows).distinctBy { it.id })
            if (mixed.rows.isEmpty()) missing?.let { throw it }
            if (ranking == null) mixed else ranking.shorts(mixed,requireNotNull(account),::valid)
        }
        operations += job
        try {
            val result = job.await()
            if (operationSession != session || shorts && owner != accountSession)
                throw CancellationException("Network session changed")
            return result
        } finally {
            job.cancel()
            operations.remove(job)
        }
    }
}
