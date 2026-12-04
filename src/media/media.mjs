import { accepted, offer, rejected } from '../infrastructure/runtime.mjs';

const commands = Object.fromEntries(['PAUSE', 'RESUME', 'SEEK', 'STOP', 'RESTORE']
  .map(action => [action, offer('PLAYER', action, 'MEDIA')]));

export class Media {
  #request;
  #session = null;
  #saved = null;
  #cache = new Map();
  #visible = true;

  constructor(net, storage, publish, onReset = () => {}) {
    this.net = net;
    this.storage = storage;
    this.publish = publish;
    this.onReset = onReset;
  }

  init() {
    this.#saved = null;
    const config = this.storage.load('MEDIA') ?? { background: true };
    this.applyConfig(config);
    this.#update();
  }

  validateConfig(config) { return typeof config?.background === 'boolean'; }
  applyConfig(config) {
    if (!this.validateConfig(config)) throw new Error('Некорректная настройка MEDIA');
    this.config = Object.freeze({ background: config.background });
  }

  get session() { return this.#session && { ...this.#session }; }

  async play(id, kind = 'video', restore = null, playbackContext = null) {
    this.#request?.abort();
    const request = new AbortController();
    this.#request = request;
    try {
      const stream = this.#cache.get(id) ?? await this.net.request('MEDIA', 'stream', playbackContext ? { id, context: playbackContext } : id, request.signal);
      if (request !== this.#request) return rejected('Запуск заменён');
      if (kind === 'short' && this.#session?.kind === 'video') this.#saved = this.session;
      if (restore || kind === 'video') this.#saved = null;
      this.#cache.clear();
      this.#cache.set(id, stream);
      this.#session = restore ?? { id, kind, duration: stream.duration, position: 0,
        state: 'PLAYING' };
      if (!this.#visible && !this.config.background) this.#session.state = 'PAUSED';
      this.#update();
      return accepted;
    } catch (error) {
      if (request.signal.aborted) return rejected('Запуск заменён');
      throw error;
    }
  }

  #update() {
    const session = this.#session;
    const actions = [];
    if (session) {
      actions.push(session.state === 'PLAYING' ? 'PAUSE' : 'RESUME', 'SEEK', 'STOP');
    }
    if (this.#saved) actions.push('RESTORE');
    this.publish('MEDIA', actions.map(action => commands[action]));
  }

  execute(action, value) {
    const session = this.#session;
    if (action === 'RESTORE' && this.#saved) return this.play(this.#saved.id, 'video', this.#saved);
    if (!session) return rejected('Нет активной сессии');
    switch (action) {
      case 'PAUSE':
        if (session.state !== 'PLAYING') return rejected('Уже на паузе');
        session.state = 'PAUSED';
        break;
      case 'RESUME':
        if (session.state !== 'PAUSED') return rejected('Уже воспроизводится');
        session.state = 'PLAYING';
        break;
      case 'SEEK':
        if (!Number.isFinite(value) || value < 0 || value > session.duration) return rejected('Некорректная позиция');
        session.position = value;
        break;
      case 'STOP':
        this.dispose();
        break;
      default: return rejected('Неизвестная команда');
    }
    this.#update();
    return accepted;
  }

  lifecycle(visible) {
    this.#visible = visible;
    if (!visible && !this.config.background && this.#session?.state === 'PLAYING') this.execute('PAUSE');
  }

  dispose() {
    this.#request?.abort();
    this.#request = undefined;
    this.#session = null;
    this.#saved = null;
    this.#cache.clear();
    this.#update();
    this.onReset();
  }
}
