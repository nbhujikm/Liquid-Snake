import { accepted, navigationOffer, offer, rejected } from '../infrastructure/runtime.mjs';

export class Settings {
  constructor(storage, media, publish) {
    this.storage = storage;
    this.owner = media;
    this.publish = publish;
  }

  init() {
    const edits=['BACKGROUND','PIP_ENABLED'].map(action=>offer('SETTINGS',action));
    const open = navigationOffer('SETTINGS', 'SELECT_ROOT');
    this.publish('SETTINGS', (context, {atRoot}) => {
      if (context === 'SETTINGS') return edits;
      return atRoot ? [open] : [];
    });
  }

  execute(action, value) {
    const old = this.owner.config;
    const key={BACKGROUND:'background',PIP_ENABLED:'pip'}[action];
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
