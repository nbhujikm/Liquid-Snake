import { createApplication } from '../src/application.mjs';
import { BrowserUI } from '../src/ui/browser-ui.mjs';

createApplication(localStorage, undefined, {modules: [['UI', new BrowserUI()]], visibility: document})
  .then(()=>{
    const url=new URL(location.href),outcome=url.searchParams.get('auth');
    if(!outcome)return;
    const message={connected:'Аккаунт Google подключён. Подписки доступны в соответствующем разделе.',cancelled:'Вход отменён.',failed:'Не удалось подключить аккаунт Google. Проверьте конфигурацию OAuth и разрешения.'}[outcome];
    if(message)document.querySelector('#result').textContent=message;
    url.searchParams.delete('auth');history.replaceState(null,'',url.pathname+url.search+url.hash);
  })
  .catch(error => { document.querySelector('#result').textContent = 'Ошибка запуска: ' + error.message; });
