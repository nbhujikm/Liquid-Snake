import { offer } from '../infrastructure/runtime.mjs';

export class Feed {
  #page = 0;
  #revision = 0;
  #collections = new Map();
  #metadata = new Map();

  constructor(net, publish) {
    this.net = net;
    this.publish = publish;
  }

  async init() {
    const revision = ++this.#revision;
    const [home, shorts] = await Promise.all([
      this.net.request('FEED', 'batch', 0), this.net.request('FEED', 'batch', 3),
    ]);
    if (revision !== this.#revision) return;
    this.#page = 0;
    this.replace('HOME', home);
    this.replace('SHORTS', shorts);
  }

  async advance() {
    const revision = ++this.#revision;
    const page = ++this.#page;
    const rows = await this.net.request('FEED', 'batch', page);
    if (revision === this.#revision) this.replace('HOME', rows);
  }

  replace(context, rows) {
    const entries = rows.map(row => {
      this.#metadata.set(row.id, row);
      return Object.freeze({ ...offer(context, 'PLAY', 'MEDIA'), contentId: row.id });
    });
    this.#collections.set(context, entries);
    const retained = new Set([...this.#collections.values()].flat().map(entry => entry.contentId));
    for (const id of this.#metadata.keys()) {
      if (!retained.has(id)) this.#metadata.delete(id);
    }
    this.publish('FEED', section => this.#collections.get(section) ?? []);
  }

  metadata(id) { return this.#metadata.get(id); }
}
