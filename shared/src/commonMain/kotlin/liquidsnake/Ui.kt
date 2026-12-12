package liquidsnake

class Ui : Block {
    private lateinit var control: Control
    private lateinit var feed: Feed
    private lateinit var media: Media
    private lateinit var search: Search
    private lateinit var supervisor: Supervisor

    override fun connect(registry: ModuleRegistry) {
        control = registry.require(Address.CONTROL)
        feed = registry.require(Address.FEED)
        media = registry.require(Address.MEDIA)
        search = registry.require(Address.SEARCH)
        supervisor = registry.require(Address.SUPERVISOR)
    }

    val navigation get() = control.snapshots
    val collections get() = feed.snapshots
    val playback get() = media.snapshots
    val positions get() = media.positions
    val query get() = search.snapshots
    val diagnostics get() = supervisor.diagnostics

    suspend fun activate(command: Command, input: Input? = null): Outcome = control.activate(command, input)
}
