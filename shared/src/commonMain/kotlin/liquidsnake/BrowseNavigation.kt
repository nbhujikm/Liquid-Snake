package liquidsnake

/** CONTROL keeps only view identities and return conditions. Pages stay in FEED. */
internal class BrowseNavigation(private val control: Control) {
    private var visit = 0L
    private val channels = mutableMapOf<String, String>()
    private val selections = mutableMapOf<Long, String>()
    var comments: Long? = null
        private set
    var watch: Long? = null
        private set
    var shortView: Long? = null
        private set

    fun channel(route: String) = channels[route]
    fun selected(id: Long) = selections[id]
    fun forget(id: Long) {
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
        channels.keys.retainAll(next.path.map { it.context }.toSet())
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
                val previous = watch.takeIf { nav.context == Modal.WATCH.name }
                val restore = if (nav.modal == null) null else ({ previous != null && watch == previous })
                if (!control.push(route, route, restore)) {
                    channels.remove(route)
                    return Rejected("Канал недоступен")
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
