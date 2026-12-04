function identifier(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('Expected a non-empty identifier');
  }
  return value;
}

// A target receives (action, parameters) and owns the final applicability check.
export class NavigationControl {
  #path;
  #modal = null;
  #targets;
  #offers = new Map();
  #visible = new Set();
  #listeners = new Set();

  constructor(root, targets = new Map()) {
    this.#path = [identifier(root)];
    this.#targets = new Map(targets);
  }

  get context() {
    return this.#modal ?? this.#path.at(-1);
  }

  snapshot() {
    return {
      root: this.#path[0],
      context: this.context,
      canGoBack: this.#modal !== null || this.#path.length > 1,
      commands: [...this.#visible],
    };
  }

  // Notifications signal that a fresh snapshot is available.
  subscribe(onChange) {
    this.#listeners.add(onChange);
    return () => this.#listeners.delete(onChange);
  }

  selectRoot(root) {
    identifier(root);
    if (this.#modal !== null) return false;
    if (this.#path.length === 1 && this.context === root) return false;
    this.#path = [root];
    return this.#refresh(true);
  }

  push(context) {
    identifier(context);
    if (this.#modal !== null) return false;
    this.#path.push(context);
    return this.#refresh(true);
  }

  openModal(context) {
    identifier(context);
    if (this.#modal === context) return false;
    this.#modal = context;
    return this.#refresh(true);
  }

  back() {
    if (this.#modal !== null) {
      this.#modal = null;
    } else if (this.#path.length > 1) {
      this.#path.pop();
    } else {
      return false;
    }
    return this.#refresh(true);
  }

  // Each publication is a complete replacement for one provider.
  publish(provider, offers) {
    identifier(provider);
    const entries = offers.map(({ context, group, action, target }) => {
      if (typeof this.#targets.get(target) !== 'function') {
        throw new TypeError('Unknown command target: ' + target);
      }
      return {
        descriptor: Object.freeze({
          provider,
          context: identifier(context),
          group: identifier(group),
          action: identifier(action),
          target: identifier(target),
        }),
        selection: null,
      };
    });
    this.#offers.set(provider, entries);
    this.#refresh(false);
  }

  activate(command, parameters) {
    if (!this.#visible.has(command)) {
      return { accepted: false, reason: 'unavailable' };
    }
    const execute = this.#targets.get(command.target);
    return execute(command.action, parameters);
  }

  #refresh(contextChanged) {
    const next = new Set();
    for (const offers of this.#offers.values()) {
      for (const offer of offers) {
        if (offer.descriptor.context !== this.context) continue;
        if (contextChanged || offer.selection === null) {
          offer.selection = Object.freeze({ ...offer.descriptor });
        }
        next.add(offer.selection);
      }
    }
    this.#visible = next;
    for (const listener of this.#listeners) listener();
    return true;
  }
}
