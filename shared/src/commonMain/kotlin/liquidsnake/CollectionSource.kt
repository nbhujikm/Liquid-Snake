package liquidsnake

import kotlinx.coroutines.flow.StateFlow

/** Access to normalized collections. No player state, sessions or callbacks into a player. */
internal interface CollectionSource {
    val snapshots: StateFlow<FeedView>
    fun subscribeCollections(owner: Address, observer: () -> Unit): () -> Unit
    fun collection(id: Long): CollectionView?
    fun links(id: Long): PlaybackLinks?
    fun focused(id: Long): ContentRow?
    fun loading(id: Long): (suspend () -> Outcome)?
    fun isShorts(id: Long): Boolean
    fun temporary(request: RequestContext, source: Long, row: ContentRow): Long
    fun retain(ids: Set<Long>, focus: Pair<Long, String>?)
    suspend fun neighbor(id: Long, contentId: String, forward: Boolean): ContentRow?
    fun replaceItem(id: Long, row: ContentRow)
}
