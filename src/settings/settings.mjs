import { accepted, offer, rejected } from '../infrastructure/runtime.mjs';

export class Settings {
  constructor(storage, media, publish) {
    this.storage = storage;
    this.owner = media;
    this.publish = publish;
  }

  init() {
    const edit = offer('SETTINGS', 'BACKGROUND');
    this.publish('SETTINGS', context => context === 'SETTINGS' ? [edit] : []);
  }

  execute(action, value) {
    const old = this.owner.config;
    const draft = { ...old, background: value };
    if (action !== 'BACKGROUND' || !this.owner.validateConfig(draft)) return rejected('Некорректная настройка');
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
