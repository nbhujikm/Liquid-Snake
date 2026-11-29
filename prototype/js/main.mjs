import * as core from './core/index.mjs';
import * as domModules from './dom/index.mjs';
import * as engine from './engine/index.mjs';
import * as features from './features/index.mjs';
import {createRouteController} from './navigation/controller.mjs';
import { legacyScripts } from './legacy-manifest.mjs';

// Единственный временный мост: после загрузки адаптеров свойство удаляется.
async function loadLegacyScript(relativePath){
  await new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=new URL(relativePath,import.meta.url).href;
    script.async=false;
    let failure=null;
    const onError=event=>{
      if(event.filename===script.src)failure=event.error||new Error(event.message);
    };
    const done=error=>{
      window.removeEventListener('error',onError);
      script.onload=script.onerror=null;
      if(error)reject(error);else resolve();
    };
    window.addEventListener('error',onError);
    script.onload=()=>done(failure);
    script.onerror=()=>done(new Error('Cannot load '+relativePath));
    document.body.append(script);
  });
}
async function start(){
  const status=document.documentElement.dataset;
  status.appStatus='loading';
  Object.defineProperty(globalThis,'LiquidSnakeCore',{value:Object.freeze({...core,...domModules,...engine,...features,createRouteController}),configurable:true});
  try{
    for(const file of legacyScripts)await loadLegacyScript(file);
    status.appStatus='ready';
  }finally{
    delete globalThis.LiquidSnakeCore;
  }
}
start().catch(error=>{
  document.documentElement.dataset.appStatus='error';
  console.error('Liquid Snake startup failed:',error);
  const message=document.createElement('p');
  message.setAttribute('role','alert');
  message.textContent='Не удалось запустить Liquid Snake. Проверьте локальный HTTP-сервер и консоль браузера.';
  document.body.append(message);
});
