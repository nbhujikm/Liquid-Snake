import { accepted, offer, rejected } from '../infrastructure/runtime.mjs';

export class Settings {
  constructor(storage, media, publish) {
    this.storage = storage;
    this.owner = media;
    this.publish = publish;
  }

  init() {
    const edits=['BACKGROUND','PIP_ENABLED'].map(action=>offer('SETTINGS',action));
    this.publish('SETTINGS',context=>context==='SETTINGS'?edits:[]);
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
