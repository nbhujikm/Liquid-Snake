function identifier(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('Expected a non-empty identifier');
  }
  return value;
}

// Targets own the final applicability check. Providers own availability.
export class NavigationControl {
  #path;
  #modal = null;
  #targets;
  #providers = new Map();
  #listeners = new Set();

  constructor(root, targets = new Map()) {
    this.#path = [identifier(root)];
    this.#targets = new Map(targets);
  }

  get globalContext() { return this.#path.at(-1); }

  get context() {
    return this.#modal ?? this.#path.at(-1);
  }

  snapshot() {
    const commandsByProvider = new Map();
    for (const [provider, { commands }] of this.#providers) {
      commandsByProvider.set(provider, [...commands.values()]);
    }
    return {
      root: this.#path[0],
      context: this.context,
      canGoBack: this.#modal !== null || this.#path.length > 1,
      commandsByProvider,
      commands: [...commandsByProvider.values()].flat(),
    };
  }

  subscribe(onChange) {
    this.#listeners.add(onChange);
    return () => this.#listeners.delete(onChange);
  }

  selectRoot(root) {
    identifier(root);
    if (this.#modal !== null) return false;
    if (this.#path.length === 1 && this.context === root) return false;
    return this.#move([root], null);
  }

  push(context, { dismissModal = false } = {}) {
    if (this.#modal !== null && !dismissModal) return false;
    return this.#move([...this.#path, identifier(context)], null);
  }

  openModal(context) {
    if (this.#modal === identifier(context)) return false;
    return this.#move(this.#path, context);
  }

  back({ restoreModal = null } = {}) {
    if (this.#modal !== null) return this.#move(this.#path, restoreModal===null?null:identifier(restoreModal));
    if (this.#path.length === 1) return false;
    return this.#move(this.#path.slice(0, -1), restoreModal === null ? null : identifier(restoreModal));
  }

  // A fixed set lasts until the next publication. A section-aware provider
  // supplies a pure selector that returns its current offers for the context.
  publish(provider, offers) {
    identifier(provider);
    const source = typeof offers === 'function' ? offers : [...offers];
    const previous = this.#providers.get(provider)?.commands;
    const commands = this.#read(provider, source, this.context, previous);
    this.#providers.set(provider, { source, commands });
    this.#notify();
  }

  activate(command, parameters) {
    const commands = this.#providers.get(command?.provider)?.commands;
    if (!commands || ![...commands.values()].includes(command)) {
      return { accepted: false, reason: 'unavailable' };
    }
    if (command.recipients) {
      const dispatch = Object.freeze({});
      return Promise.all(command.recipients.map(async recipient => {
        try {
          return [recipient.target, await this.#targets.get(recipient.target)(
            command.action, recipient.parameters, command, dispatch)];
        } catch (error) {
          return [recipient.target, { accepted: false, reason: error.message }];
        }
      })).then(pairs => {
        const results = Object.fromEntries(pairs);
        const failed = pairs.find(([, result]) => !result.accepted);
        return failed ? { accepted: false, reason: failed[1].reason, results } : { accepted: true, results };
      });
    }
    return this.#targets.get(command.target)(command.action, command.contentId ?? parameters, command);
  }

  #read(provider, source, context, previous) {
    const offers = typeof source === 'function' ? source(context) : source;
    const commands = new Map();
    for (const offer of offers) {
      const group = identifier(offer.group);
      const action = identifier(offer.action);
      let delivery;
      if (offer.recipients) {
        if (!Array.isArray(offer.recipients) || !offer.recipients.length) throw new TypeError('Empty recipients');
        const recipients = offer.recipients.map(r => {
          const target = identifier(r.target);
          if (typeof this.#targets.get(target) !== 'function') throw new TypeError('Unknown command target: ' + target);
          return Object.freeze({ target, parameters: Object.freeze({ ...r.parameters }) });
        });
        if (new Set(recipients.map(r => r.target)).size !== recipients.length) throw new TypeError('Duplicate recipient');
        delivery = { recipients: Object.freeze(recipients) };
      } else {
        const target = identifier(offer.target);
        if (typeof this.#targets.get(target) !== 'function') throw new TypeError('Unknown command target: ' + target);
        delivery = { target };
      }
      const old = previous?.get(offer);
      const unchanged = old && old.group === group && old.action === action &&
        old.target === delivery.target && old.contentId === offer.contentId &&
        JSON.stringify(old.recipients) === JSON.stringify(delivery.recipients);
      commands.set(offer, unchanged ? old : Object.freeze({ provider, group, action, ...delivery,
        ...(offer.contentId === undefined ? {} : { contentId: identifier(offer.contentId) }),
      }));
    }
    return commands;
  }

  #move(path, modal) {
    const context = modal ?? path.at(-1);
    const next = new Map(this.#providers);
    for (const [provider, { source, commands }] of this.#providers) {
      if (typeof source === 'function') {
        next.set(provider, { source, commands: this.#read(provider, source, context, commands) });
      }
    }
    this.#path = path;
    this.#modal = modal;
    this.#providers = next;
    this.#notify();
    return true;
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}
