export class UI {
  #control;
  #view;
  #render;
  #visible = true;
  #unsubscribe;

  constructor(control, render = () => {}) {
    this.#control = control;
    this.#render = render;
    const update = () => {
      this.#view = control.snapshot();
      if (this.#visible) render(this.#view);
    };
    this.#unsubscribe = control.subscribe(update, 'UI');
    try {
      update();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  get view() {
    return this.#view;
  }

  activate(command, parameters) {
    return this.#control.activate(command, parameters);
  }

  lifecycle(visible) {
    if (this.#visible === visible) return;
    this.#visible = visible;
    if (visible) this.#render(this.#view);
  }

  refresh() {
    if (this.#visible) this.#render(this.#view);
  }

  dispose() {
    this.#unsubscribe();
  }
}
