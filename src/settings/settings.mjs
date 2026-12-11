import { CommandOffers, accepted, navigationOffer, offer, rejected } from '../infrastructure/runtime.mjs';

export class Settings {
  commandOffers = new CommandOffers();
  connect(registry) {
    this.owner = registry.get('MEDIA');
  }

  init() {
    const edits=this.owner.settingActions.map(action=>offer('SETTINGS',action));
    const open = navigationOffer('SETTINGS', 'SELECT_ROOT');
    this.commandOffers.publish((context, {canSelectRoot}) => {
      if (context === 'SETTINGS') return edits;
      return canSelectRoot ? [open] : [];
    });
  }

  execute(action, value) {
    const result=this.owner.updateSetting(action,value);
    if(!result.accepted)return result;
    this.init();
    return accepted;
  }
}
