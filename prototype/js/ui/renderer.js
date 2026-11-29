// Временный координатор классических представлений.
const {renderScreen}=LiquidSnakeCore;
function renderScreenState(){
  const route=navigation.snapshot();
  const next=renderScreen({screen,controlLayer,searchFilterMenu,videoModal},route,{...layoutState,keyboardOpen:searchKeyboardOpen},{closingNotifications:isClosingNotifications()});
  syncMediaPresentation(route);
  return next;
}
function setLayoutState(patch){Object.assign(layoutState,patch);return renderScreenState();}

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


