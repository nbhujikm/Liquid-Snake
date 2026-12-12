package liquidsnake

class Settings : Block, Executor, CommandProvider, Recoverable {
    private val owners = mutableMapOf<Address, SettingsOwner>()
    private lateinit var control: Control
    override val commandOffers = Publication<(Navigation) -> List<Offer>>({ emptyList() })

    override fun connect(registry: ModuleRegistry) {
        control = registry.require(Address.CONTROL)
        for ((address, block) in registry.entries()) if (block is SettingsOwner) owners[address] = block
    }

    override suspend fun init() {
        commandOffers.publish { nav ->
            buildList {
                add(Offer.root("SETTINGS"))
                if (nav.context == "SETTINGS") for ((owner, block) in owners) for (action in block.settingActions) {
                    add(Offer.to(Address.SETTINGS, Group.SETTINGS, action, Binding(owner = owner, scope = nav.scope)))
                }
            }
        }
    }

    override fun disconnect() { owners.clear() }
    override suspend fun recover() = init()

    override suspend fun execute(action: Action, value: Input?, command: Command, dispatch: Dispatch): Outcome {
        if (!control.isAvailable(command)) return Rejected("Настройка недоступна")
        val owner = owners[command.offer.binding?.owner] ?: return Rejected("Владелец настройки недоступен")
        if (action !in owner.settingActions) return Rejected("Настройка недоступна")
        return owner.updateSetting(action, value)
    }
}
