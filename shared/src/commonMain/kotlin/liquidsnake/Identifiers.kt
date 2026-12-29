package liquidsnake

// The companion members are shortcuts for existing contracts. Modules can define
// their own keys locally without extending these lists or changing CONTROL.
data class Address(val name: String) {
    init { require(name.isNotBlank() && name == name.trim()) }
    override fun toString() = name

    fun action(localName: String) = Action(qualify(localName))
    fun group(localName: String) = Group(qualify(localName))
    private fun qualify(localName: String): String {
        require(localName.isNotBlank() && localName == localName.trim())
        return "$name.$localName"
    }

    companion object {
        val PERSISTENT_STORAGE = Address("PERSISTENT_STORAGE")
        val NET = Address("NET")
        val CONTROL = Address("CONTROL")
        val MEDIA = Address("MEDIA")
        val FEED = Address("FEED")
        val SEARCH = Address("SEARCH")
        val SUPERVISOR = Address("SUPERVISOR")
        val UI = Address("UI")
    }
}

data class Group(val name: String) {
    init { require(name.isNotBlank() && name == name.trim()) }
    override fun toString() = name

    companion object {
        val NAV_BAR = Group("NAV_BAR")
        val NAV = Group("NAV")
        val FEED = Group("FEED")
        val SEARCH = Group("SEARCH")
        val PLAYER = Group("PLAYER")
        val SETTINGS = Group("SETTINGS")
    }
}

data class Action(val name: String) {
    init { require(name.isNotBlank() && name == name.trim()) }
    override fun toString() = name

    companion object {
        val SELECT_ROOT = Action("SELECT_ROOT")
        val BACK = Action("BACK")
        val OPEN_NOTIFICATIONS = Action("OPEN_NOTIFICATIONS")
        val QUERY = Action("QUERY")
        val REFRESH = Action("REFRESH")
        val LOAD_MORE = Action("LOAD_MORE")
        val RETRY = Action("RETRY")
        val SELECT_SECTION = Action("SELECT_SECTION")
        val OPEN_CHANNEL = Action("OPEN_CHANNEL")
        val CHANNEL_INFO = Action("CHANNEL_INFO")
        val OPEN_COMMENTS = Action("OPEN_COMMENTS")
        val CLOSE_COMMENTS = Action("CLOSE_COMMENTS")
        val MORE_COMMENTS = Action("MORE_COMMENTS")
        val RETRY_COMMENTS = Action("RETRY_COMMENTS")
        val PLAY = Action("PLAY")
        val PLAY_COMMENTS = Action("PLAY_COMMENTS")
        val PLAY_PLAYLIST = Action("PLAY_PLAYLIST")
        val START_SHORTS = Action("START_SHORTS")
        val EXPAND = Action("EXPAND")
        val PAUSE = Action("PAUSE")
        val RESUME = Action("RESUME")
        val SEEK = Action("SEEK")
        val STOP = Action("STOP")
        val RESTORE = Action("RESTORE")
        val NEXT = Action("NEXT")
        val PREVIOUS = Action("PREVIOUS")
        val RETRY_PLAYBACK = Action("RETRY_PLAYBACK")
        val PIP_ENABLED = Action("PIP_ENABLED")
        val AUTOPLAY = Action("AUTOPLAY")
    }
}
