// Снимаем фокус синхронно, пока поверхность ещё доступна.
// inert сам по себе не гарантирует синхронного снятия фокуса перед aria-hidden.
function releaseSurfaceFocus(element){
  const focused=element.ownerDocument?.activeElement;
  if(focused&&element.contains(focused))focused.blur();
}
function setSurfaceAccessible(element,active){
  if(!active)releaseSurfaceFocus(element);
  element.inert=!active;
  element.setAttribute('aria-hidden',String(!active));
}

// Контракт слоёв. Только этот модуль перемещает общие поверхности между
// корневым и модальным представлением и восстанавливает фон.
function lockBackgroundLayers(root,activeModal){
  const saved=Array.from(root.children).filter(el=>el!==activeModal&&
    ['content','controls','modal'].includes(el.dataset.layer)).map(el=>[el,el.inert]);
  saved.forEach(([el])=>{el.inert=true;});
  return saved;
}
function restoreBackgroundLayers(saved){
  saved.forEach(([el,inert])=>{el.inert=inert;});
}
function mountLayerElements(entries,documentRef=entries[0]?.[0]?.ownerDocument){
  if(entries.length&&!documentRef)throw Error('Missing mount document');
  const mounts=entries.map(([element,host])=>{
    const marker=documentRef.createComment('layer-mount');element.before(marker);return {element,marker,host};
  });
  mounts.forEach(({element,host})=>host.append(element));
  return mounts;
}
function restoreLayerElements(mounts){
  mounts.forEach(({element,marker})=>{if(marker.parentNode)marker.replaceWith(element);});
}
function collectLayerErrors(root,modalMounted=false){
  const errors=[],controls=root.querySelector(':scope > [data-layer="controls"]'),
    modal=root.querySelector(':scope > .shorts-modal'),local=modal?.querySelector(':scope > [data-layer="modal-controls"]');
  const check=(selector,expected,label=selector)=>{
    const all=root.querySelectorAll(selector);
    if(all.length!==1||all[0].parentElement!==expected)errors.push(label+' has incorrect owner or duplicate');
  };
  for(const selector of ['#home-feed','#section-panel','#search-layer','#search-results-page','#notifications-layer','.video-modal','.shorts-modal','.system-home-indicator'])check(selector,root);
  check('#shorts-player',modalMounted?modal:root);
  for(const selector of ['.bottom-navigation','.shorts-controls','.shorts-context','.shorts-search'])check(selector,modalMounted?local:controls);
  for(const selector of ['#video-pip','.search-panel','.search-keyboard','.search-filter-menu','.category-picker','.notifications-button','.notifications-back','.notifications-heading'])check(selector,controls);
  check('.shorts-modal-controls',modal);
  for(const child of root.children)if(!['content','controls','modal','system'].includes(child.dataset.layer))errors.push('unclassified root child: '+child.className);
  return errors;
}

export function createLayerController({screen,rootControlLayer,shortsModal,shortsModalControls,shortsPlayer,shortsControls,shortsContext,bottomNavigation,shortsSearch},{warn=errors=>console.warn('Liquid Snake layer contract:',errors)}={}){
  let mounts=null;
  function validate(){
    const errors=collectLayerErrors(screen,mounts!==null);
    if(errors.length)warn(errors);
    return errors;
  }
  return Object.freeze({
    get activeControls(){return mounts?shortsModalControls:rootControlLayer;},
    get shortsMounted(){return mounts!==null;},
    mountShorts(){
      if(mounts)return;
      mounts=mountLayerElements([[shortsPlayer,shortsModal],...[shortsControls,shortsContext,bottomNavigation,shortsSearch].map(element=>[element,shortsModalControls])],screen.ownerDocument);
      validate();
    },
    restoreShorts(){
      if(!mounts)return;
      restoreLayerElements(mounts);mounts=null;
      validate();
    },
    validate
  });
}
export { releaseSurfaceFocus, setSurfaceAccessible, lockBackgroundLayers, restoreBackgroundLayers, mountLayerElements, restoreLayerElements, collectLayerErrors };
