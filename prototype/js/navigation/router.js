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

