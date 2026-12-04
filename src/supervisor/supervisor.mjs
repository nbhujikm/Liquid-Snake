export class Supervisor {
  errors = [];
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
    this.errors.push({ module, message: error.message, time: Date.now() });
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

  async recover(name, restart) {
    const module = this.registry.get(name);
    try {
      if (module === this || !module.init) throw new Error('Требуется перезапуск приложения');
      module.dispose?.();
      await module.init();
    } catch (error) {
      this.report(name, error);
      if (!restart) throw error;
      await restart();
    }
  }
}
