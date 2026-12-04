export class UI {
  #control;
  #view;
  #unsubscribe;

  constructor(control, render = () => {}) {
    this.#control = control;
    const update = () => {
      this.#view = control.snapshot();
      render(this.#view);
    };
    this.#unsubscribe = control.subscribe(update);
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

  dispose() {
    this.#unsubscribe();
  }
}
