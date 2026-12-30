package liquidsnake

/** No account, credential, playback command or network client crosses this boundary.
 * The provider owns pagination. An empty list is a legitimate result. */
enum class VideoFeed { HOME, SHORTS }
data class VideoIdPage(val videoIds: List<String>, val nextPageToken: String? = null, val loggedIn:Boolean = true,
                       val noGuestCookies: Boolean = false)
fun interface VideoIdProvider {
    suspend fun load(feed: VideoFeed, pageToken: String?): VideoIdPage
}

internal val sourceLogin = Address.NET.action("SOURCE_LOGIN")
internal val sourceLater = Address.NET.action("SOURCE_LATER")
internal val homeSourceAction = Address.NET.action("HOME_SOURCE")
internal val shortSourceAction = Address.NET.action("SHORTS_SOURCE")
internal val sourceActions = setOf(homeSourceAction,shortSourceAction)
internal data class SourceChange(val feed: VideoFeed, val cleared:Boolean = false, val noGuestCookies:Boolean = false)
internal data class SourceEdit(val outcome:Outcome, val noGuestCookies:Boolean = false)
internal data class WebProfile(val signedIn:Boolean, val hasHistory:Boolean)
internal interface WebFeeds {
    val transport: NetworkTransport
    suspend fun profile(): WebProfile
}
internal interface SourceSettings {
    /** One web login for both feeds, with a separate guest store available before OAuth. */
    val sharedWebSession: Boolean get() = false
    // NET owns the YouTube request, typed rows, sections and continuation chain.
    val webFeeds: WebFeeds? get() = null
    fun configuration(feed: VideoFeed): String
    suspend fun configure(feed: VideoFeed, operation: String, draft: String): SourceEdit
}

internal data class SourceValues(val home:String, val shorts:String) : SettingValues {
    override fun get(action: Action): Input? = when (action) {
        homeSourceAction -> Input.Text(home)
        shortSourceAction -> Input.Text(shorts)
        else -> null
    }
}
