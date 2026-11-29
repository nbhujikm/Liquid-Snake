// Связывает реестр раскладок с существующими CSS-представлениями.
// Отдельные сценарии снимают геометрию до изменения состояния.
function renderScreenState(){
  const route=navigation.snapshot(),next=resolveScreenLayout(route,{...layoutState,keyboardOpen:searchKeyboardOpen});
  screen.dataset.screen=next.key;screen.dataset.root=route.root;
  screen.dataset.modal=route.modal?.id||'';screen.dataset.modalPhase=route.modal?.phase||'';
  controlLayer.dataset.layout=next.key;controlLayer.dataset.top=next.layout.top;controlLayer.dataset.bottom=next.layout.bottom;
  screen.classList.toggle('is-shorts',route.root==='shorts');
  screen.classList.toggle('is-shorts-nav-open',route.root==='shorts'&&layoutState.shortsExpanded);
  screen.classList.toggle('is-feed-nav-compact',layoutState.feedCompact);
  screen.classList.toggle('is-searching',navigation.searching);
  screen.classList.toggle('has-search-results',navigation.resultsShown);
  screen.classList.toggle('is-search-editing',navigation.searching&&!navigation.resultsShown);
  screen.classList.toggle('has-search-result-route',route.hierarchy.at(-1)==='search-results');
  searchButton.setAttribute('aria-label',navigation.searching?'Закрыть поиск':'Поиск');
  searchButton.setAttribute('aria-expanded',String(navigation.searching));
  searchButton.inert=navigation.notificationsOpen||closingNotifications;

  screen.classList.toggle('is-notifying',navigation.notificationsOpen);
  screen.classList.toggle('has-overlay',navigation.searching||navigation.notificationsOpen||closingNotifications);
  screen.classList.toggle('is-video-open',navigation.videoOpen);
  screen.classList.toggle('is-video-closing',navigation.videoClosing);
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
  syncShortsOverlayAccess(covered);
  // Верхние кнопки независимы от сдвига страницы.
  notificationsBack.hidden = !navigation.notificationsOpen || navigation.searching;
  notificationsHeading.hidden = !navigation.notificationsOpen || navigation.searching;
  notificationsLayer.inert = !navigation.notificationsOpen || navigation.searching;
  notificationsLayer.setAttribute('aria-hidden', String(!navigation.notificationsOpen || navigation.searching));
  notificationButton.inert = closingNotifications||navigation.searching;
  syncSortButton();
}


