export class ModuleRegistry {
  #entries = new Map();
  #sealed = false;

  seal() { this.#sealed = true; }

  register(name, instance) {
    if (this.#sealed) throw new Error('Registration is closed');
    if (this.#entries.has(name)) throw new Error('Duplicate module: ' + name);
    this.#entries.set(name, instance);
    return instance;
  }

  get(name) {
    if (!this.#entries.has(name)) throw new Error('Unknown module: ' + name);
    return this.#entries.get(name);
  }

  has(name) { return this.#entries.has(name); }

  entries() {
    return this.#entries.entries();
  }
}

// Each command provider owns one publication. A late subscriber receives its latest offers.
export class CommandOffers {
  #source;
  #listeners = new Set();

  publish(source) {
    this.#source = source;
    for (const listener of this.#listeners) listener(source);
  }

  subscribe(listener) {
    if (this.#source !== undefined) listener(this.#source);
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

export class PersistentStorage {
  constructor(backend) { this.backend = backend; }

  load(owner) {
    return JSON.parse(this.backend.getItem('liquid-snake.' + owner));
  }

  save(owner, value) {
    this.backend.setItem('liquid-snake.' + owner, JSON.stringify(value));
  }
}

// Public command descriptors and executor replies used by the ES module prototype.
export function offer(group, action, target = group) {
  return Object.freeze({ group, action, target });
}

export function navigationOffer(context, operation) {
  return Object.freeze({group: 'NAV', action: context,
    recipients: [{target: 'CONTROL', action: operation, parameters: {context}}]});
}

export const accepted = Object.freeze({ accepted: true });
export const rejected = reason => ({ accepted: false, reason });
