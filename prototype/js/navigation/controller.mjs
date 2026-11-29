import {resolveBackAction} from '../core/navigation.mjs';

// Owns the navigation presentation lifecycle, not media or visual physics.
// State for returning from search and closing notifications is instance-local.
export function createRouteController({document, window, screen, tabButtons, shortsTab, searchTab, tabBar, picker, feed, sectionPanel, options, trigger, videoPip, notificationButton, notificationsBack, searchInput, searchResults, navigation, layoutState, settingsFeature, searchState, setTimeout, clearTimeout, closeShortsModal, closeVideo, setSearchFiltersOpen, cancelSearchEditing, cancelGesture, setExpanded, reopenSearchKeyboard, cancelCategorySwipe, setShortsNavigation, captureShortsSplitSource, captureShortsSplitTargets, finishShortsToolbarTransition, captureShortsToolbar, resetFeedNavigation, setShortsMode, startShortsSplit, renderScreenState, startShortsToolbarTransition, syncTabIndicator, captureToolbar, syncPages, animateToolbar, settleControlTransitions, resetShortsFeedGesture, stopShortsSeek, syncShortsSearchAccess, animateSearchTransition, rebaseSearchNavigation}){
  let searchOriginTab=null,closingNotifications=false,closeTimer=null;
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
// ===== 08. НИЖНЯЯ НАВИГАЦИЯ: НАЖАТИЕ И УДЕРЖАНИЕ =====

// Переключает корневой раздел и закрывает поиск при выборе вкладки.
function activateTab(button, toggleCurrent = true) {
  if(!button||navigation.shortsModalTransitioning)return;
  if(navigation.shortsModal){
    if(button.dataset.tab===navigation.shortsOrigin&&!screen.classList.contains('is-shorts-nav-open')){
      setShortsNavigation(true);return;
    }
    settleControlTransitions();
    // The expanded bar is already whole: keep the live magnetic indicator.
    const source=layoutState.shortsExpanded?null:captureShortsSplitTargets(false);
    closeShortsModal(()=>{
      if(button===searchTab)setSearching(true,null,{fromModal:true,shortsSource:source});
      else {searchOriginTab=null;applyRootTab(button,{fromModal:true,shortsSource:source});}
    },{direct:true,preserveClip:button===shortsTab});
    return;
  }
  if (navigation.videoOpen || navigation.videoClosing || navigation.notificationsOpen || closingNotifications || (navigation.searching && !navigation.resultsShown && searchState.searchKeyboardOpen)) return;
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
  const isHome = button.dataset.tab === 'home';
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
function startShortsDeparture(source){
  if(!source)return;
  syncTabIndicator();
  startShortsSplit(captureShortsSplitSource(),{reverseTargets:source});
}
function applyRootTab(button,{fromSearch=false,fromModal=false,shortsSource=null}={}) {
  const isHome = button.dataset.tab === 'home';
  const isShorts = button.dataset.tab === 'shorts';
  if(!fromSearch&&!fromModal)settleControlTransitions();
  const splitSource = isShorts && !screen.classList.contains('is-shorts') ?
    captureShortsSplitSource() : null;
  const previousShorts=fromModal||screen.classList.contains('is-shorts');
  const departure=!isShorts&&(fromModal?shortsSource:(!fromSearch&&previousShorts&&!layoutState.shortsExpanded?captureShortsSplitTargets(false):null));
  finishShortsToolbarTransition();
  // Search has its own visible toolbar; the underlying Shorts toolbar
  // must never become an animation source when leaving search directly.
  const toolbarSource=!fromSearch&&previousShorts!==isShorts?captureShortsToolbar(previousShorts):null;
  // При явной смене раздела начинаем с полной навигации.
  if(departure)screen.classList.add('is-shorts-search-merging');
  tabButtons.forEach((tab) => tab.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');

  cancelGesture();
  setExpanded(false);
  picker.hidden = !isHome;
  feed.hidden = !isHome;
  sectionPanel.hidden = isHome || isShorts;
  if (splitSource) screen.classList.add('is-shorts-splitting');
  navigation.selectRoot(button.dataset.tab);
  resetFeedNavigation();
  setShortsMode(isShorts,previousShorts);
  if(fromModal&&isShorts)setShortsNavigation(false);
  if (splitSource) startShortsSplit(splitSource);
  if (!isHome && !isShorts) {
    settingsFeature.render(button);
  }
  if(fromModal)syncPages();else renderScreenState();
  if(toolbarSource)startShortsToolbarTransition(toolbarSource,isShorts);
  syncTabIndicator();
  startShortsDeparture(departure);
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


// Управляет открытием, закрытием и завершением перехода уведомлений.
function setNotifications(open) {
  if (navigation.searching || closingNotifications || navigation.notificationsOpen === open) return;
  const before = captureToolbar();
  cancelGesture();
  setExpanded(false, false);
  if(open)navigation.push('notifications');else navigation.pop('notifications');
  if (!open) {
    closingNotifications = true;
    syncPages();
    animateToolbar(before);
    const finish = () => {
      if (!closingNotifications) return;
      clearTimeout(closeTimer);
      closingNotifications = false;
      syncPages();
      notificationButton.focus({ preventScroll: true });
    };
    closeTimer = setTimeout(finish, 300);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
  } else {
    syncPages();
    animateToolbar(before);
    notificationsBack.focus({ preventScroll: true });
  }
}

// Поиск — временный маршрут. Первый вход всегда открывает сохранённую выдачу
// (в том числе пустую), повторная активация переводит её в редактирование.
function setSearching(active,destination=null,{fromModal=false,shortsSource=null}={}) {
  if (navigation.videoOpen || navigation.videoClosing || closingNotifications || navigation.searching === active) return;
  settleControlTransitions();
  const before=captureToolbar();
  // Snapshot the separated root Shorts controls before changing the route.
  // Modal Shorts keeps its own return-to-card transition.
  const shortsSearchSource=fromModal?shortsSource:(active&&navigation.root==='shorts'&&!navigation.shortsModal&&!layoutState.shortsExpanded
    ?captureShortsSplitTargets(false):null);
  if(shortsSearchSource)screen.classList.add('is-shorts-search-merging');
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
      applyRootTab(destination,{fromSearch:true});
    }else{
      navigation.endSearch();
      restoreSearchOrigin();
    }
  }
  syncPages();
  animateSearchTransition(before,active);
  if(active){
    searchResults.scrollTop=searchState.searchBrowseScroll;rebaseSearchNavigation();
    // The real search bar is already laid out; reverse the shared split mesh.
    startShortsDeparture(shortsSearchSource);
    searchTab.focus({preventScroll:true});
  }
  else tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
}
  return Object.freeze({initGlobalEscape, currentBackAction, performBackAction, activateTab, applyRootTab, restoreSearchOrigin, setNotifications, setSearching,get closingNotifications(){return closingNotifications;}});
}
