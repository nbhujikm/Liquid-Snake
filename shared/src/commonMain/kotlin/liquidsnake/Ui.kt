package liquidsnake

class Ui : Block {
    override val address = Address.UI
    private lateinit var control: Control
    private var activation: Port<Activation, Outcome>? = null
    private lateinit var feed: Feed
    private lateinit var media: Media
    private lateinit var search: Search
    private lateinit var supervisor: Supervisor

    override fun connect(links: Links) {
        control = links.require(Address.CONTROL)
        activation = links.port(control, Control::activate)
        feed = links.require(Address.FEED)
        media = links.require(Address.MEDIA)
        search = links.require(Address.SEARCH)
        supervisor = links.require(Address.SUPERVISOR)
    }

    override fun disconnect() { activation = null }

    val navigation get() = control.snapshots
    val collections get() = feed.snapshots
    val playback get() = media.snapshots
    val positions get() = media.positions
    val query get() = search.snapshots
    val diagnostics get() = supervisor.diagnostics

    suspend fun activate(command: Command, input: Input? = null): Outcome =
        activation?.invoke(Activation(command, input)) ?: Rejected("Приложение закрыто")
}
