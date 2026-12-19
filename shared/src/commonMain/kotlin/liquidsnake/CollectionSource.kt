package liquidsnake

import kotlinx.coroutines.flow.StateFlow

internal data class Neighbor(val collection: Long, val contentId: String, val forward: Boolean)

/** Access to normalized collections without player state or session ownership. */
interface CollectionReader : Block {
    val snapshots: StateFlow<FeedView>
    val changes: Updates<Unit>
    fun collection(id: Long): CollectionView?
    fun links(id: Long): PlaybackLinks?
    fun focused(id: Long): ContentRow?
}

internal interface CollectionSource : CollectionReader {
    fun loading(id: Long): (suspend () -> Outcome)?
    fun isShorts(id: Long): Boolean
    fun temporary(request: RequestContext, source: Long, row: ContentRow, dispatch: Dispatch): Long
    fun confirmSelection(watchId: Long? = null)
    fun retain(ids: Set<Long>, focus: Pair<Long, String>?)
    suspend fun neighbor(message: Message<Neighbor>): ContentRow?
    fun replaceItem(id: Long, row: ContentRow, dispatch: Dispatch = Dispatch())
}
