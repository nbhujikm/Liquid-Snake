// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createRendererController({cancelCategorySwipe, cancelTabGesture, feed, finishShortsSplit, isClosingNotifications, layerController, layoutState, navigation, notificationButton, notificationsBack, notificationsHeading, notificationsLayer, picker, renderScreen, screen, searchFilterMenu, searchPanel, searchState, sectionPanel, setSurfaceAccessible, syncMediaPresentation, syncSearchSurfaces, syncShortsSearchAccess, syncSortButton, videoModal}){
// SCENARIO_BEGIN
// Временный координатор классических представлений.
function renderScreenState(){
  const route=navigation.snapshot();
  if(route.temporary?.id==='search'&&route.temporary.stage!=='results'&&
      screen.classList.contains('is-shorts-search-merging'))finishShortsSplit();
  const next=renderScreen({screen,controlLayer:layerController.activeControls,searchFilterMenu,videoModal},route,{...layoutState,keyboardOpen:searchState.searchKeyboardOpen},{closingNotifications:isClosingNotifications()});
  syncMediaPresentation(route);
  return next;
}
function setLayoutState(patch){
  if(Object.hasOwn(patch,'searchCompact')&&patch.searchCompact!==layoutState.searchCompact&&
      screen.classList.contains('is-shorts-search-merging'))finishShortsSplit();
  Object.assign(layoutState,patch);return renderScreenState();
}

// Обновляет CSS-классы экрана и блокирует фоновые интерактивные области.
function syncPages() {
  const covered = navigation.notificationsOpen || navigation.searching || isClosingNotifications();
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
  setSurfaceAccessible(notificationsLayer,navigation.notificationsOpen&&!navigation.searching);
  notificationButton.inert = isClosingNotifications();
  syncSortButton();
}
// SCENARIO_END
  return Object.freeze({renderScreenState, setLayoutState, syncPages});
}
