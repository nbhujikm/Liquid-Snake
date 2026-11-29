// Временный адаптер классических скриптов. Реализация: core/navigation.mjs.
const { createNavigation, resolveBackAction }=LiquidSnakeCore;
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
function currentBackAction(){
  if(closingNotifications)return null;
  return resolveBackAction(navigation.snapshot(),{filtersOpen:layoutState.searchFiltersOpen,categoryOpen:!options.hidden});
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
  }
}
