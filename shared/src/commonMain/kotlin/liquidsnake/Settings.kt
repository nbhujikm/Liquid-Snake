package liquidsnake

data class SettingChange(val action: Action, val value: Input?)

interface SettingsOwner : Block {
    val settingActions: Set<Action>
    suspend fun updateSetting(message: Message<SettingChange>): Outcome
}

class Settings : Executor, CommandProvider, Recoverable {
    companion object { val ID = Address("SETTINGS") }
    override val address = ID
    private class Owner(val actions: Set<Action>, val update: Port<SettingChange, Outcome>)
    private val owners = mutableMapOf<Address, Owner>()
    private lateinit var control: Control
    private val offerPublisher = Publication<OfferSelector>({ emptyList() })
    override val commandOffers = offerPublisher.updates

    override fun connect(links: Links) {
        control = links.require(Address.CONTROL)
        for ((address, block) in links.entries()) if (block is SettingsOwner) {
            owners[address] = Owner(block.settingActions, links.port(block, SettingsOwner::updateSetting))
        }
    }

    override suspend fun init() {
        offerPublisher.publish { nav ->
            buildList {
                add(Offer.root("SETTINGS"))
                if (nav.context == "SETTINGS") for ((owner, block) in owners) for (action in block.actions) {
                    add(Offer.to(address, Group.SETTINGS, action, Binding(owner = owner, scope = nav.scope)))
                }
            }
        }
    }

    override fun disconnect() { owners.clear() }
    override suspend fun recover() = init()

    override suspend fun execute(message: Message<Execution>): Outcome {
        val (action, value, command) = message.body
        if (!control.accepts(message, address)) return Rejected("Настройка недоступна")
        val owner = owners[command.offer.binding?.owner] ?: return Rejected("Владелец настройки недоступен")
        if (action !in owner.actions) return Rejected("Настройка недоступна")
        return owner.update(SettingChange(action, value), message.dispatch)
    }
}
