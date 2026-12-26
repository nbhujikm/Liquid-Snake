package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async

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
)

data class Section(val id: String, val label: String, val request: RequestContext, val shorts: Boolean = false)
data class Channel(val id: String, val name: String, val avatar: String?, val description: String?)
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

data class PageRequest(val context: RequestContext, val cursor: Cursor? = null)

class Net(
    private val scope: CoroutineScope,
    private val transport: NetworkTransport,
    parsingDispatcher: CoroutineDispatcher = Dispatchers.Default,
) : Block {
    override val address = Address.NET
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
        val pending = operations.toList()
        resetSession()
        pending.forEach { it.join() }
        transport.release()
    }

    suspend fun page(message: Message<PageRequest>): Page {
        val (context, cursor) = message.body
        return fetch(context, cursor, message.dispatch.link)
    }

    suspend fun query(query: String): Page = fetch(RequestContext(ContextKind.SEARCH, query = query))
    suspend fun collection(context: RequestContext, cursor: Cursor? = null): Page = fetch(context, cursor)

    private suspend fun fetch(context: RequestContext, cursor: Cursor? = null, trace: TraceLink? = null): Page {
        val operationSession = session
        val job = scope.async(trace ?: kotlin.coroutines.EmptyCoroutineContext) { source.page(context, cursor, operationSession) }
        operations += job
        try {
            val result = job.await()
            if (operationSession != session) throw CancellationException("Network session changed")
            return result
        } finally {
            job.cancel()
            operations.remove(job)
        }
    }
}
