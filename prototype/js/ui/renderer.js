// Связывает реестр раскладок с существующими CSS-представлениями.
// Отдельные сценарии снимают геометрию до изменения состояния.
function renderScreenState(){
  const route=navigation.snapshot(),next=resolveScreenLayout(route,{...layoutState,keyboardOpen:searchKeyboardOpen});
  screen.dataset.screen=next.key;screen.dataset.root=route.root;
  screen.dataset.modal=route.modal?.id||'';screen.dataset.modalPhase=route.modal?.phase||'';
  controlLayer.dataset.layout=next.key;controlLayer.dataset.top=next.layout.top;controlLayer.dataset.bottom=next.layout.bottom;
  const shortsPresented=route.root==='shorts'||(route.modal?.id==='shorts'&&route.modal.phase!=='closing');
  screen.classList.toggle('is-shorts',shortsPresented);
  screen.classList.toggle('is-shorts-modal',navigation.shortsModal);
  screen.classList.toggle('is-shorts-nav-open',shortsPresented&&layoutState.shortsExpanded);
  screen.classList.toggle('is-feed-nav-compact',layoutState.feedCompact);
  screen.classList.toggle('is-search-nav-compact',navigation.resultsShown&&layoutState.searchCompact);
  screen.classList.toggle('is-searching',navigation.searching);
  screen.classList.toggle('has-search-results',navigation.resultsShown);
  screen.classList.toggle('is-search-editing',navigation.searching&&!navigation.resultsShown);
  const filtersOpen=navigation.searching&&navigation.resultsShown&&layoutState.searchFiltersOpen;
  screen.classList.toggle('is-search-filters-open',filtersOpen);
  searchFilterMenu.hidden=!filtersOpen;searchFilterMenu.inert=!filtersOpen;
  screen.classList.toggle('is-notifying',navigation.notificationsOpen);
  screen.classList.toggle('has-overlay',navigation.searching||navigation.notificationsOpen||closingNotifications);
  // Видимость горизонтального окна зависит только от его собственного маршрута.
  const watchActive=route.modal?.id==='video';
  videoModal.hidden=!watchActive;
  if(!watchActive){videoModal.inert=true;videoModal.setAttribute('aria-hidden','true');}
  screen.classList.toggle('is-video-open',watchActive&&navigation.videoOpen);
  screen.classList.toggle('is-video-closing',watchActive&&navigation.videoClosing);
  syncMediaPresentation(route);
  return next;
}
function setLayoutState(patch){Object.assign(layoutState,patch);return renderScreenState();}

// Обновляет CSS-классы экрана и блокирует фоновые интерактивные области.
function syncPages() {
  const covered = navigation.notificationsOpen || navigation.searching || closingNotifications;
  if (covered) {
    cancelTabGesture();
    cancelCategorySwipe();
  }
  renderScreenState();
  searchPanel.hidden = !navigation.searching;
  syncSearchSurfaces();
  [feed, sectionPanel, picker].forEach((element) => {
    element.inert = covered;
  });
  syncShortsSearchAccess(covered);
  // Верхние кнопки независимы от сдвига страницы.
  notificationsBack.hidden = !navigation.notificationsOpen || navigation.searching;
  notificationsHeading.hidden = !navigation.notificationsOpen || navigation.searching;
  notificationsLayer.inert = !navigation.notificationsOpen || navigation.searching;
  notificationsLayer.setAttribute('aria-hidden', String(!navigation.notificationsOpen || navigation.searching));
  notificationButton.inert = closingNotifications;
  syncSortButton();
}


