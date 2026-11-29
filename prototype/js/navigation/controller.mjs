import {resolveBackAction} from '../core/navigation.mjs';

// Owns the navigation presentation lifecycle, not media or visual physics.
// State for returning from search and closing notifications is instance-local.
export function createRouteController({document, screen, tabButtons, shortsTab, searchTab, tabBar, picker, feed, sectionPanel, options, trigger, videoPip, notificationButton, notificationsBack, searchInput, searchResults, navigation, layoutState, settingsFeature, searchState, closeShortsModal, closeVideo, setSearchFiltersOpen, cancelSearchEditing, cancelGesture, setExpanded, reopenSearchKeyboard, cancelCategorySwipe, setShortsNavigation, resetFeedNavigation, setShortsMode, renderScreenState, syncTabIndicator, syncPages, resetShortsFeedGesture, stopShortsSeek, syncShortsSearchAccess, rebaseSearchNavigation}){
  let searchOriginTab=null;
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
// ===== 08. НИЖНЯЯ НАВИГАЦИЯ: НАЖАТИЕ И УДЕРЖАНИЕ =====

// Переключает корневой раздел и закрывает поиск при выборе вкладки.
function activateTab(button, toggleCurrent = true) {
  if(!button||navigation.shortsModalTransitioning)return;
  if(navigation.shortsModal){
    if(button.dataset.tab===navigation.shortsOrigin&&!screen.classList.contains('is-shorts-nav-open')){
      setShortsNavigation(true);return;
    }
    closeShortsModal(()=>{
      if(button===searchTab)setSearching(true,null,{fromModal:true});
      else {searchOriginTab=null;applyRootTab(button,{fromModal:true});}
    },{direct:true,preserveClip:button===shortsTab});
    return;
  }
  if (navigation.videoOpen || navigation.videoClosing || navigation.notificationsOpen || (navigation.searching && !navigation.resultsShown && searchState.searchKeyboardOpen)) return;
  if (button === searchTab) {
    if (!navigation.searching) setSearching(true);
    else reopenSearchKeyboard();
    return;
  }
  // Явный выбор вкладки из выдачи может менять раздел; выбор исходной
  // вкладки равнозначен отмене и не сбрасывает её состояние.
  const fromSearch = navigation.searching;
  const sameAsOrigin = fromSearch && button === searchOriginTab;
  if(fromSearch){
    // Explicit root selection is not a back action. Do not restore and
    // render the old root before committing the requested destination.
    setSearching(false,sameAsOrigin?null:button);
    return;
  }
  cancelCategorySwipe();
  const isShorts = button.dataset.tab === 'shorts';
  // Повторное нажатие на текущую кнопку раскрывает/сворачивает навигацию,
  // но удержание на той же вкладке не закрывает только что раскрытый бар.
  if (isShorts && screen.classList.contains('is-shorts')) {
    if (toggleCurrent) setShortsNavigation(!screen.classList.contains('is-shorts-nav-open'));
    return;
  }

  applyRootTab(button);
}

// Отрисовка корневой вкладки отделена от временного слоя поиска.
function applyRootTab(button,{fromModal=false}={}) {
  const isHome=button.dataset.tab==='home';
  const isShorts=button.dataset.tab==='shorts';
  const previousShorts=fromModal||screen.classList.contains('is-shorts');
  tabButtons.forEach((tab) => tab.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');

  cancelGesture();
  setExpanded(false);
  picker.hidden = !isHome;
  feed.hidden = !isHome;
  sectionPanel.hidden = isHome || isShorts;
  navigation.selectRoot(button.dataset.tab);
  resetFeedNavigation();
  setShortsMode(isShorts,previousShorts);
  if(fromModal&&isShorts)setShortsNavigation(false);
  if (!isHome && !isShorts) {
    settingsFeature.render(button);
  }
  if(fromModal)syncPages();else renderScreenState();
  syncTabIndicator();
}

// Возврат не создаёт страницу заново и не сбрасывает прокрутку или ролик.
function restoreSearchOrigin() {
  const origin = searchOriginTab;
  searchOriginTab = null;
  if (!origin) return;
  // Исходный раздел оставался смонтированным, менялось лишь выделение.
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
  origin.setAttribute('aria-current','page');
}


function setNotifications(open) {
  if(navigation.searching||navigation.notificationsOpen===open)return;
  cancelGesture();
  setExpanded(false);
  if(open)navigation.push('notifications');else navigation.pop('notifications');
  syncPages();
  const destination=open?notificationsBack:notificationButton;
  destination.focus({preventScroll:true});
}

// Поиск — временный маршрут. Первый вход всегда открывает сохранённую выдачу
// (в том числе пустую), повторная активация переводит её в редактирование.
function setSearching(active,destination=null,{fromModal=false}={}) {
  if (navigation.videoOpen || navigation.videoClosing || navigation.searching === active) return;
  cancelGesture();setExpanded(false,false);
  if(!active)setSearchFiltersOpen(false);
  if (active) {
    searchOriginTab=Array.from(tabButtons).find(tab=>tab.getAttribute('aria-current')==='page')||null;
    if(screen.classList.contains('is-shorts')){resetShortsFeedGesture();stopShortsSeek();}
    navigation.beginSearch();
    searchState.searchKeyboardOpen=false;
    searchState.searchEditOrigin=null;
    searchInput.value=searchState.submittedSearchQuery;
    searchInput.blur();
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
    searchTab.setAttribute('aria-current','page');
    if(fromModal)setShortsMode(false,true);
    setSearchFiltersOpen(false);
    syncShortsSearchAccess(true);
  } else {
    // Не сохраняем черновик как отправленный запрос.
    searchState.searchBrowseScroll=searchState.searchEditOrigin?searchState.searchEditOrigin.scrollTop:searchResults.scrollTop;
    searchState.searchKeyboardOpen=false;
    searchState.searchEditOrigin=null;
    searchInput.blur();
    searchInput.value=searchState.submittedSearchQuery;
    if(destination){
      // selectRoot clears the temporary route in the same state mutation.
      // Keep the search overlay until the new root is selected.
      searchOriginTab=null;
      applyRootTab(destination);
    }else{
      navigation.endSearch();
      restoreSearchOrigin();
    }
  }
  syncPages();
  if(active){
    searchResults.scrollTop=searchState.searchBrowseScroll;rebaseSearchNavigation();
    // The real search bar is already laid out; reverse the shared split mesh.
    searchTab.focus({preventScroll:true});
  }
  else tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
}
  return Object.freeze({initGlobalEscape, currentBackAction, performBackAction, activateTab, applyRootTab, restoreSearchOrigin, setNotifications, setSearching,});
}
