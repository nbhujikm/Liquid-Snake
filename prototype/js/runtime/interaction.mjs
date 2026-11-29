// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createInteractionController({document, rootControlLayer, screen, searchLayer, shortsModalControls, window}){
// SCENARIO_BEGIN
// Общий отклик кнопок и полей, без вмешательства в захват указателя.
function initControlInteractions(){
  const pointers=new Map(),keys=new Map();
  function eligible(target){
    const el=target.closest?.('button,input,[role="button"]');
    return el&&(rootControlLayer.contains(el)||shortsModalControls.contains(el)||searchLayer.contains(el))&&!el.disabled&&!el.closest('[inert],[hidden]')?el:null;
  }
  function effect(el,pressed){
    el.toggleAttribute('data-control-pressed',pressed);
  }
  function release(map,id){
    const el=map.get(id);if(!el)return;map.delete(id);
    if(![...pointers.values(),...keys.values()].includes(el))effect(el,false);
  }
  function clear(){
    const active=new Set([...pointers.values(),...keys.values()]);
    pointers.clear();keys.clear();active.forEach(el=>effect(el,false));
  }
  screen.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;const el=eligible(event.target);if(!el)return;
    release(pointers,event.pointerId);pointers.set(event.pointerId,el);effect(el,true);
  },true);
  for(const event of ['pointerup','pointercancel','lostpointercapture'])
    window.addEventListener(event,e=>release(pointers,e.pointerId),true);
  screen.addEventListener('keydown',event=>{
    if(!['Enter',' '].includes(event.key)||event.repeat)return;const el=eligible(event.target);
    if(!el||el.matches('input:not([type="range"])'))return;
    keys.set(event.key,el);effect(el,true);
  },true);
  window.addEventListener('keyup',event=>release(keys,event.key),true);
  screen.addEventListener('focusout',event=>{
    for(const [id,el] of keys)if(el===event.target)release(keys,id);
  });
  window.addEventListener('blur',clear);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});
}
// SCENARIO_END
  return Object.freeze({initControlInteractions});
}
