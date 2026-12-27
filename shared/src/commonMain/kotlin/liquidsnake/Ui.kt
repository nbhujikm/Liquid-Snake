package liquidsnake

import kotlinx.coroutines.flow.StateFlow

/** The host exposes only immutable snapshots and the activation of published commands. */
class Ui internal constructor(
    val navigation: StateFlow<ControlSnapshot>,
    val collections: StateFlow<FeedView>,
    val playback: StateFlow<MediaView>,
    val positions: StateFlow<Position>,
    val query: StateFlow<SearchView>,
    val settings: StateFlow<SettingsSnapshot>,
    val diagnostics: StateFlow<List<Diagnostic>>,
    val traces: StateFlow<TraceState>?,
    val account: StateFlow<AccountView>,
    private val submit: suspend (Activation) -> Outcome,
) {
    internal fun sameAccount(feed: FeedView, profile: AccountView) =
        feed.accountEpoch == profile.epoch && profile.epoch == account.value.epoch

    suspend fun activate(command: Command, input: Input? = null): Outcome =
        submit(Activation(command, input))
}

/** Registry access and block lifecycle stay on the application side. */
internal class UiBlock : Block {
    override val address = Address.UI
    private var activation: Port<Activation, Outcome>? = null
    lateinit var facade: Ui
        private set

    override fun connect(links: Links) {
        val control = links.require<Control>(Address.CONTROL)
        val media = links.require<Media>(Address.MEDIA)
        activation = links.port(control, Control::activate)
        facade = Ui(
            navigation = control.snapshots,
            account = links.require<Net>(Address.NET).accountView,
            collections = links.require<CollectionReader>(Address.FEED).snapshots,
            playback = media.snapshots,
            positions = media.positions,
            query = links.require<Search>(Address.SEARCH).snapshots,
            settings = links.require<Settings>(Settings.ID).snapshots,
            diagnostics = links.require<Supervisor>(Address.SUPERVISOR).diagnostics,
            traces = links.require<Supervisor>(Address.SUPERVISOR).trace?.state,
        ) { request -> activation?.invoke(request) ?: Rejected("Приложение закрыто") }
    }

    override fun disconnect() { activation = null }
}
