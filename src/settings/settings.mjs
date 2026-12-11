import { CommandOffers, accepted, navigationOffer, offer, rejected } from '../infrastructure/runtime.mjs';

export class Settings {
  commandOffers = new CommandOffers();
  connect(registry) {
    this.storage = registry.get('PERSISTENT_STORAGE');
    this.owner = registry.get('MEDIA');
  }

  init() {
    const edits=[...(this.owner.capabilities.background?['BACKGROUND']:[]),
      ...(this.owner.capabilities.pip?['PIP_ENABLED']:[]),'AUTOPLAY'].map(action=>offer('SETTINGS',action));
    const open = navigationOffer('SETTINGS', 'SELECT_ROOT');
    this.commandOffers.publish((context, {atRoot}) => {
      if (context === 'SETTINGS') return edits;
      return atRoot ? [open] : [];
    });
  }

  execute(action, value) {
    const old = this.owner.config;
    const key={BACKGROUND:'background',PIP_ENABLED:'pip',AUTOPLAY:'autoplay'}[action];
    const draft={...old,[key]:value};
    if (!key || !this.owner.validateConfig(draft)) return rejected('Некорректная настройка');
    this.storage.save('MEDIA', draft);
    try {
      this.owner.applyConfig(draft);
    } catch (error) {
      this.storage.save('MEDIA', old);
      throw error;
    }
    this.init();
    return accepted;
  }
}
