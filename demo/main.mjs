import { createApplication } from '../src/application.mjs';
import { BrowserUI } from '../src/ui/browser-ui.mjs';

createApplication(localStorage, undefined, {modules: [['UI', new BrowserUI()]], visibility: document})
  .catch(error => { document.querySelector('#result').textContent = 'Ошибка запуска: ' + error.message; });
