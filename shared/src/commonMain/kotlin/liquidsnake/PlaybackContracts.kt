package liquidsnake

enum class PlayKind { VIDEO, SHORT }

/** The predecessor is a validity check, never the identity of the new session. */
internal data class Launch(
    val item: ContentRow, val kind: PlayKind, val containerId: Long, val scope: Long,
    val playlist: PlaylistLaunch? = null, val sessionId: Long? = null,
    val direction: Action? = null, val fromWatch: Boolean = false,
) {
    val contentId get() = item.id
}

internal data class QueueAvailability(
    val sessionId: Long? = null, val next: Boolean = false, val previous: Boolean = false,
    val autoplay: Boolean = false, val delaySeconds: Int? = null,
)
