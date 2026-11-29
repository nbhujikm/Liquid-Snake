
// Each instance owns its local state; other systems are supplied as ports.
export function createNotificationsFeature({screen,notificationButton,notificationsList,notificationsBack,navigation,layoutState,isClosingNotifications,setSearchFiltersOpen,cancelSearchEditing,setNotifications}){
let newestFirst=true;
// Liquid Snake — Переходы уведомлений, сортировка и обработчики.

// Одна капсула меняет роль: уведомления, сортировка, фильтр, отмена редактирования.
function syncSortButton(){
  const sorting=navigation.notificationsOpen&&!navigation.searching;
  const editing=navigation.searching&&!navigation.resultsShown;
  screen.classList.toggle('sort-oldest',!newestFirst);
  notificationButton.setAttribute('aria-label',sorting
    ? (newestFirst?'Сортировка: сначала новые. Показать старые первыми':'Сортировка: сначала старые. Показать новые первыми')
    : navigation.searching?(editing?'Отменить редактирование поиска':'Фильтры поиска'):'Уведомления');
  notificationButton.setAttribute('aria-controls',sorting?'notifications-list':navigation.searching?(editing?'search-panel search-layer search-results-page':'search-filter-menu'):'notifications-layer notifications-heading');
  if(sorting){
    notificationButton.removeAttribute('aria-expanded');
    notificationButton.title=newestFirst?'Сначала новые':'Сначала старые';
  }else{
    if(editing)notificationButton.removeAttribute('aria-expanded');
    else notificationButton.setAttribute('aria-expanded',String(navigation.searching?layoutState.searchFiltersOpen:navigation.notificationsOpen));
    notificationButton.removeAttribute('title');
  }
}


// Меняет порядок локальных уведомлений и прокручивает список вверх.
function toggleNotificationSort() {
  if (!navigation.notificationsOpen || navigation.searching || isClosingNotifications()) return;
  newestFirst = !newestFirst;
  const cards = Array.from(notificationsList.children);
  cards.sort((a, b) => newestFirst
    ? Number(b.dataset.order) - Number(a.dataset.order)
    : Number(a.dataset.order) - Number(b.dataset.order));
  notificationsList.append(...cards);
  notificationsList.scrollTop = 0;
  syncSortButton();
}


// Подключается из app.js в исходном порядке инициализации.
function initNotifications() {
  notificationButton.addEventListener('click', () => {
    if (navigation.searching) {
      if(navigation.resultsShown)setSearchFiltersOpen(!layoutState.searchFiltersOpen);
      else cancelSearchEditing();
    }
    else if (navigation.notificationsOpen) toggleNotificationSort();
    else setNotifications(true);
  });
  notificationsBack.addEventListener('click', () => setNotifications(false));

}
  return Object.freeze({syncSortButton, toggleNotificationSort, initNotifications});
}
