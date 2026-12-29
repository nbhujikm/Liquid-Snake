package liquidsnake

internal val homeSection = Address.CONTROL.action("HOME_SECTION")

/** CONTROL keeps only view identities and return conditions. Pages stay in FEED. */
internal class BrowseNavigation(private val control: Control) {
    private var visit = 0L
    private val channels = mutableMapOf<String, String>()
    // Keep a nested Short's collection while its author is on the navigation stack.
    // The video itself is stopped, never transferred into the mini player.
    private val shortParents = mutableMapOf<String, Pair<Long, Long>>()
    fun retainsShort(id: Long) = shortParents.values.any { it.second == id }
    private val selections = mutableMapOf<Long, String>()
    var comments: Long? = null
        private set
    var watch: Long? = null
        private set
    var shortView: Long? = null
        private set

    private var requestedDiscussion: Long? = null

    fun requestDiscussion(owner: Long) { requestedDiscussion = owner }

    fun resolveDiscussion(owner: Long, available: Boolean) {
        if (requestedDiscussion != owner || watch != owner) return
        requestedDiscussion = null
        if (available && control.navigationSnapshot().context == Modal.WATCH.name) comments = owner
    }

    fun channel(route: String) = channels[route]
    fun selected(id: Long) = selections[id]
    fun forget(id: Long) {
        if (requestedDiscussion == id) requestedDiscussion = null
        selections.remove(id)
        closeComments(id)
    }

    fun closeComments(id: Long) { if (comments == id) comments = null }

    fun show(watchId: Long?, shortId: Long?) {
        if (comments != watchId && comments != shortId) comments = null
        watch = watchId
        shortView = shortId
    }

    fun moved(next: Navigation) {
        if (next.context != Modal.WATCH.name) requestedDiscussion = null
        if (next.context == Modal.SHORT_VIEW.name) {
            shortParents.values.firstOrNull { it.first == next.scope }?.let { shortView = it.second }
        }
        channels.keys.retainAll(next.path.map { it.context }.toSet())
        shortParents.keys.retainAll(channels.keys)
        if (comments != when (next.context) {
            Modal.WATCH.name -> watch
            Modal.SHORT_VIEW.name, "SHORTS" -> shortView
            else -> null
        }) comments = null
    }

    suspend fun activate(action: Action, offer: Offer): Outcome {
        val nav = control.navigationSnapshot()
        val owner = offer.binding?.collection ?: return Rejected("Нет коллекции")
        if (offer.binding.scope != nav.scope) return Rejected("Представление изменилось")
        when (action) {
            Action.OPEN_CHANNEL -> {
                val id = offer.contentId ?: return Rejected("Нет канала")
                val route = "CHANNEL:${++visit}"
                channels[route] = id
                val nested = nav.context == Modal.SHORT_VIEW.name
                if (nested) shortParents[route] = nav.scope to owner
                // WATCH returns to the original feed with the mini player. Only Shorts restore a modal.
                val restore = if (nav.modal == null) null else ({ nested })
                if (!control.push(route, route, restore)) {
                    shortParents.remove(route)
                    channels.remove(route)
                    return Rejected("Канал недоступен")
                }
            }
            homeSection -> {
                if (nav.context != "SUBSCRIPTIONS") return Rejected("Раздел недоступен")
                val section = offer.contentId ?: return Rejected("Нет вкладки")
                val previous = selections.put(owner,section)
                if (!control.selectRoot("HOME")) {
                    if (previous == null) selections.remove(owner) else selections[owner] = previous
                    return Rejected("Главная недоступна")
                }
            }
            Action.SELECT_SECTION -> {
                val section = offer.contentId ?: return Rejected("Нет вкладки")
                selections[owner] = section
                if (!control.setViewKey("$owner/$section")) return Rejected("Вкладка уже открыта")
            }
            Action.OPEN_COMMENTS, Action.CLOSE_COMMENTS -> {
                val viewing = when (nav.context) {
                    Modal.WATCH.name -> watch
                    Modal.SHORT_VIEW.name, "SHORTS" -> shortView
                    else -> null
                }
                if (owner != viewing) return Rejected("Просмотр завершён")
                comments = owner.takeIf { action == Action.OPEN_COMMENTS }
                control.updateView()
            }
            else -> return Rejected("Неизвестная команда")
        }
        return control.navigationSettled()
    }
}
