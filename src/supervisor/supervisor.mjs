import { accepted, rejected } from '../infrastructure/runtime.mjs';

export class Supervisor {
  errors = [];
  #faults = new Map();
  #recoveries = new Map();

  constructor(registry) { this.registry = registry; }

  async init() {
    for (const [name, module] of this.registry.entries()) {
      if (module === this) continue;
      try {
        await module.init?.();
      } catch (error) {
        this.report(name, error);
        throw error;
      }
    }
  }

  report(module, error) {
    const entry = { module, message: error.message, time: Date.now() };
    this.errors.push(entry);
    this.#faults.set(module, {error});
    if (this.errors.length > 100) this.errors.shift();
  }

  lifecycle(visible) {
    for (const [, module] of this.registry.entries()) {
      if (module !== this) module.lifecycle?.(visible);
    }
  }

  status(name) {
    return { registered: this.registry.has(name), errors: this.errors.filter(e => e.module === name) };
  }

  recover(name, restart) {
    const fault = this.#faults.get(name);
    if (!fault) return Promise.resolve(rejected('Нет зарегистрированной ошибки ' + name));
    if (this.#recoveries.has(name)) return this.#recoveries.get(name);
    const task = Promise.resolve().then(() => this.#recover(name, fault, restart))
      .finally(() => this.#recoveries.delete(name));
    this.#recoveries.set(name, task);
    return task;
  }

  async #recover(name, fault, restart) {
    try {
      const module = this.registry.get(name);
      if (module === this) throw new Error('Требуется перезапуск приложения');
      if (module.recover) {
        await module.recover(fault.error);
      } else {
        if (!module.init) throw new Error('Требуется перезапуск приложения');
        module.dispose?.();
        await module.init();
      }
    } catch (error) {
      if (this.#faults.get(name) === fault && error !== fault.error) this.report(name, error);
      fault = this.#faults.get(name);
      if (!restart) throw error;
      await restart();
    }
    if (this.#faults.get(name) === fault) this.#faults.delete(name);
    return accepted;
  }
}
