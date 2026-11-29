import {createApplication} from './application.mjs';

try{
  document.documentElement.dataset.appStatus='loading';
  createApplication({documentRef:document,windowRef:window}).start();
  document.documentElement.dataset.appStatus='ready';
}catch(error){
  document.documentElement.dataset.appStatus='error';
  console.error('Liquid Snake startup failed:',error);
  const message=document.createElement('p');
  message.setAttribute('role','alert');
  message.textContent='Не удалось запустить Liquid Snake. Проверьте консоль браузера.';
  document.body.append(message);
}
