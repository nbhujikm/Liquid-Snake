// Liquid Snake — маршруты и состояние навигации, независимо от DOM.
function createNavigation(){
  const roots=['home','shorts','settings'];
  let root='home',temporary=null,modal=null;
  const stacks=Object.fromEntries(roots.map(id=>[id,[]]));
  return Object.freeze({
    snapshot(){return {root,hierarchy:[...stacks[root]],temporary:temporary&&{...temporary},modal:modal&&{...modal}};},
    get root(){return root;},
    get searching(){return temporary?.id==='search';},
    get resultsShown(){return temporary?.stage==='results';},
    get notificationsOpen(){return stacks[root].at(-1)==='notifications';},
    get shortsModal(){return modal?.id==='shorts';},
    get shortsModalTransitioning(){return modal?.id==='shorts'&&modal.phase!=='open';},
    get shortsActive(){return root==='shorts'||modal?.id==='shorts';},
    get videoOpen(){return modal?.id==='video'&&modal.phase!=='closing';},
    get videoOpening(){return modal?.id==='video'&&modal.phase==='opening';},
    get videoClosing(){return modal?.id==='video'&&modal.phase==='closing';},
    selectRoot(id){if(!roots.includes(id))throw Error('Unknown root '+id);root=id;temporary=null;},
    push(id){if(stacks[root].at(-1)!==id)stacks[root].push(id);},
    pop(id){if(stacks[root].at(-1)===id)stacks[root].pop();},
    beginSearch(){temporary={id:'search',stage:'results'};},
    setSearchStage(stage){if(temporary&&['suggestions','results'].includes(stage))temporary={id:'search',stage};},
    endSearch(){temporary=null;},
    presentModal(id){if(modal)throw Error('Modal already active');modal={id,phase:'opening'};},
    setModalPhase(phase){if(!modal||!['opening','open','closing'].includes(phase))throw Error('Invalid modal phase');modal={...modal,phase};},
    dismissModal(){modal=null;}
  });
}
const navigation=createNavigation();

// Подключается из app.js в исходном порядке инициализации.
function initGlobalEscape() {
  document.addEventListener('keydown', (event) => {
    if(event.key==='Escape'&&navigation.shortsModal){event.preventDefault();closeShortsModal();return;}
    if (event.key === 'Escape' && (navigation.videoOpen || navigation.videoClosing)) {
      event.preventDefault();
      if (navigation.videoOpen) closeVideo();
      return;
    }
    if (event.key === 'Escape' && !videoPip.hidden &&
        videoPip.contains(document.activeElement)) {
      event.preventDefault();
      videoPip.querySelector('.video-pip-close').click();
      return;
    }
    if (event.key === 'Escape' && (navigation.searching || navigation.notificationsOpen)) {
      event.preventDefault();
      if (navigation.searching && layoutState.searchFiltersOpen) setSearchFiltersOpen(false);
      else if (navigation.searching && !navigation.resultsShown) cancelSearchEditing();
      else if (navigation.searching) setSearching(false);
      else setNotifications(false);
      return;
    }
    if (event.key === 'Escape' && !options.hidden) {
      cancelGesture();
      setExpanded(false);
      trigger.focus({ preventScroll: true });
    }
  });

}


// Системный возврат внутри прототипа: верхний уровень не покидает приложение.
function resolveBackAction(route,{filtersOpen=false,categoryOpen=false,shortsExpanded=false}={}){
  if(route.modal)return route.modal.phase==='closing'?null:route.modal.id==='shorts'?'shorts-modal':route.modal.id==='video'?'video':null;
  if(route.temporary?.id==='search')return filtersOpen?'search-filters':route.temporary.stage==='suggestions'?'search-edit':'search';
  if(route.hierarchy.at(-1)==='notifications')return 'notifications';
  if(categoryOpen)return 'category';
  if(route.root==='shorts')return shortsExpanded?'shorts-collapse':'shorts-root';
  return null;
}
function currentBackAction(){
  if(closingNotifications)return null;
  return resolveBackAction(navigation.snapshot(),{filtersOpen:layoutState.searchFiltersOpen,categoryOpen:!options.hidden,shortsExpanded:layoutState.shortsExpanded});
}
function performBackAction(action){
  switch(action){
    case 'shorts-modal':closeShortsModal();break;
    case 'video':closeVideo();break;
    case 'search-filters':setSearchFiltersOpen(false);break;
    case 'search-edit':cancelSearchEditing();break;
    case 'search':setSearching(false);break;
    case 'notifications':setNotifications(false);break;
    case 'category':cancelGesture();setExpanded(false);trigger.focus({preventScroll:true});break;
    case 'shorts-collapse':setShortsNavigation(false);break;
    case 'shorts-root':activateTab(shortsHomeTab);break;
  }
}
