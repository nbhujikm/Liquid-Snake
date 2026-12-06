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

  record(module, error, details = {}) {
    const entry = { ...details, module, message: error?.message ?? String(error), time: Date.now() };
    this.errors.push(entry);
    if (this.errors.length > 100) this.errors.shift();
  }

  report(module, error) {
    this.record(module, error);
    this.#faults.set(module, {error});
  }

  lifecycle(visible) {
    for (const [name, module] of this.registry.entries()) {
      if (module === this) continue;
      try { module.lifecycle?.(visible); }
      catch (error) { this.report(name, error); }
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
    if (this.#faults.get(name) !== fault) return rejected('Ошибка уже заменена');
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
