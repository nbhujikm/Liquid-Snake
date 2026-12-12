package liquidsnake

/**
 * Per-WATCH back/forward history. Only confirmed visits are added. When there is
 * no visit to replay, the next item comes from YouTube, never from card order.
 * Playlists and Shorts do not allocate this history.
 */
internal class RecommendationHistory {
    private val back = ArrayDeque<ContentRow>()
    private val forward = ArrayDeque<ContentRow>()
    var links: PlaybackLinks? = null

    fun branchFrom(history: RecommendationHistory, current: ContentRow) {
        back.addAll(history.back)
        back.record(current)
    }

    fun destination(action: Action): ContentRow? = when (action) {
        Action.NEXT -> forward.lastOrNull() ?: links?.next
        Action.PREVIOUS -> back.lastOrNull() ?: links?.previous
        else -> null
    }

    fun availability(sessionId: Long, contentId: String): QueueAvailability {
        val next = destination(Action.NEXT)?.takeUnless { it.id == contentId }
        val previous = destination(Action.PREVIOUS)?.takeUnless { it.id == contentId }
        return QueueAvailability(sessionId, next != null, previous != null,
            next != null && links?.next != null, links?.delaySeconds)
    }

    fun confirm(action: Action, previous: ContentRow, item: ContentRow) {
        val advancing = action == Action.NEXT
        val from = if (advancing) forward else back
        val to = if (advancing) back else forward
        if (from.lastOrNull()?.id == item.id) from.removeLast() else from.clear()
        to.record(previous)
        links = null
    }

    fun forEachVisit(retain: (ContentRow) -> Unit) {
        back.forEach(retain)
        forward.forEach(retain)
    }

    private fun ArrayDeque<ContentRow>.record(row: ContentRow) {
        addLast(row)
        if (size > 50) removeFirst()
    }
}
