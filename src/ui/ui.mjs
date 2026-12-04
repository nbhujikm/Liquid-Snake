export class UI {
  #control;

  constructor(control) {
    this.#control = control;
  }

  get view() {
    return this.#control.snapshot();
  }

  activate(command, parameters) {
    return this.#control.activate(command, parameters);
  }
}
