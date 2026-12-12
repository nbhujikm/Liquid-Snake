package liquidsnake

/** MEDIA can request items and observe availability, but cannot edit the collection. */
interface PlaybackSource {
    fun readLaunch(dispatch: Dispatch): Launch?
    fun isCurrent(dispatch: Dispatch): Boolean
    suspend fun requestAdjacent(action: Action, sessionId: Long, dispatch: Dispatch): Launch?
    fun subscribeQueueAvailability(observer: (QueueAvailability) -> Unit): () -> Unit
}

/** FEED only needs identities for retention and the confirmed item for a native playlist. */
interface MediaSessions {
    val supportsVideo: Boolean
    val supportsPlaylist: Boolean
    fun subscribeSession(observer: (MediaEvent) -> Unit): () -> Unit
}

data class SessionRef(val sessionId: Long, val containerId: Long, val contentId: String, val kind: PlayKind)

enum class PlayKind { VIDEO, SHORT }
data class Launch(
    val contentId: String, val kind: PlayKind, val containerId: Long, val scope: Long,
    val playlist: PlaylistLaunch? = null, val sessionId: Long? = null,
)
data class PlayContext(
    val containerId: Long, val sourceId: Long?, val sessionId: Long, val contentId: String, val kind: PlayKind,
)
data class QueueAvailability(
    val sessionId: Long? = null, val next: Boolean = false, val previous: Boolean = false,
    val autoplay: Boolean = false, val delaySeconds: Int? = null,
)

enum class LifetimeCause { STOPPED, SHORT_CLOSED, SCOPE_ENDED }
sealed interface MediaEvent {
    val active: SessionRef?
    val suspended: SessionRef?

    data class Settled(val dispatch: Dispatch, val result: Outcome, override val active: SessionRef?,
                       override val suspended: SessionRef?) : MediaEvent
    data class PlaylistItem(override val active: SessionRef, override val suspended: SessionRef?,
                            val item: ContentRow) : MediaEvent
    data class Lifetime(val cause: LifetimeCause, override val active: SessionRef?, override val suspended: SessionRef?,
                        val cancelledDispatch: Dispatch? = null, val explicit: Boolean = false) : MediaEvent
}
