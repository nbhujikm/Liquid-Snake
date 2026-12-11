import { accepted, rejected, immutableData } from '../infrastructure/runtime.mjs';

export class Supervisor {
  #errors = [];
  get errors(){return immutableData(this.#errors);}
  #faults = new Map();
  #recoveries = new Map();

  #connected = [];
  #started = [];
  #startup;
  #shutdown;
  #visibility;
  #onVisibility = () => this.lifecycle(!this.#visibility.hidden);

  constructor(registry, visibility) {
    this.registry = registry;
    this.#visibility = visibility;
  }

  init() {
    if (this.#shutdown) return Promise.reject(new Error('Application has been disposed'));
    this.registry.seal();
    return this.#startup ??= Promise.resolve().then(() => this.#start());
  }

  async #start() {
    if (this.#shutdown) throw new Error('Application has been disposed');
    let owner;
    try {
      for (const [address, block] of this.registry.entries()) {
        if (block === this) continue;
        owner = address;
        this.#connected.push(block);
        block.connect?.(this.registry);
      }
      for (const [address, block] of this.registry.entries()) {
        if (block === this) continue;
        owner = address;
        this.#started.push(block);
        await block.init?.();
        if (this.#shutdown) throw new Error('Application has been disposed');
      }
      if (this.#visibility) {
        this.#visibility.addEventListener('visibilitychange', this.#onVisibility);
        this.#onVisibility();
      }
    } catch (error) {
      if (!this.#shutdown) {
        this.report(owner, error);
        await this.dispose();
      }
      throw error;
    }
  }

  async #release() {
    this.#visibility?.removeEventListener('visibilitychange', this.#onVisibility);
    const errors = [];
    for (const block of this.#connected.splice(0).reverse()) {
      try { block.disconnect?.(); } catch (error) { errors.push(error); }
    }
    for (const block of this.#started.splice(0).reverse()) {
      try { await block.dispose?.(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Module cleanup failed');
  }

  dispose() {
    return this.#shutdown ??= Promise.resolve().then(() => this.#release());
  }

  record(module, error, details = {}) {
    const entry = { ...details, module, message: error?.message ?? String(error), time: Date.now() };
    this.#errors.push(immutableData(entry));
    if(this.#errors.length>100)this.#errors.shift();
  }

  report(module, error) {
    this.record(module, error);
    this.#faults.set(module, {error});
  }

  lifecycle(visible) {
    if (this.#shutdown) return;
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
    if (this.#shutdown) return Promise.resolve(rejected('Application has been disposed'));
    const fault = this.#faults.get(name);
    if (!fault) return Promise.resolve(rejected('Нет зарегистрированной ошибки ' + name));
    if (this.#recoveries.has(name)) return this.#recoveries.get(name);
    const task = Promise.resolve().then(() => this.#recover(name, fault, restart))
      .finally(() => this.#recoveries.delete(name));
    this.#recoveries.set(name, task);
    return task;
  }

  async #recover(name, fault, restart) {
    if (this.#shutdown) return rejected('Application has been disposed');
    if (this.#faults.get(name) !== fault) return rejected('Ошибка уже заменена');
    try {
      const module = this.registry.get(name);
      if (module === this) throw new Error('Требуется перезапуск приложения');
      if (module.recover) {
        await module.recover(fault.error);
      } else {
        if (!module.init) throw new Error('Требуется перезапуск приложения');
        await module.dispose?.();
        if (this.#shutdown) return rejected('Application has been disposed');
        await module.init();
      }
      if (this.#shutdown) return rejected('Application has been disposed');
    } catch (error) {
      if (this.#shutdown) return rejected('Application has been disposed');
      if (this.#faults.get(name) === fault && error !== fault.error) this.report(name, error);
      fault = this.#faults.get(name);
      if (!restart) throw error;
      await restart();
    }
    if (this.#faults.get(name) === fault) this.#faults.delete(name);
    return accepted;
  }
}
