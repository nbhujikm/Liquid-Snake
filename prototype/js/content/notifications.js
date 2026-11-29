// Liquid Snake — Переходы уведомлений, сортировка и обработчики.

// Колокольчик сохраняет свою роль вне поиска, в поиске становится крестиком,
// а на странице уведомлений управляет сортировкой.
function syncSortButton() {
  const sorting = navigation.notificationsOpen && !navigation.searching;
  screen.classList.toggle('sort-oldest', !newestFirst);
  notificationButton.setAttribute('aria-label', sorting
    ? (newestFirst ? 'Сортировка: сначала новые. Показать старые первыми' : 'Сортировка: сначала старые. Показать новые первыми')
    : navigation.searching ? (searchEditOrigin ? 'Отменить изменение запроса' : 'Закрыть поиск') : 'Уведомления');
  notificationButton.setAttribute('aria-controls', sorting ? 'notifications-list' : navigation.searching ? 'search-panel search-layer search-results-page' : 'notifications-layer notifications-heading');
  if (sorting) {
    notificationButton.removeAttribute('aria-expanded');
    notificationButton.title = newestFirst ? 'Сначала новые' : 'Сначала старые';
  } else {
    notificationButton.setAttribute('aria-expanded',String(navigation.searching || navigation.notificationsOpen));
    notificationButton.removeAttribute('title');
  }
}

// Меняет порядок локальных уведомлений и прокручивает список вверх.
function toggleNotificationSort() {
  if (!navigation.notificationsOpen || navigation.searching || closingNotifications) return;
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
    if (navigation.searching) cancelSearchEditing();
    else if (navigation.notificationsOpen) toggleNotificationSort();
    else setNotifications(true);
  });
  notificationsBack.addEventListener('click', () => setNotifications(false));

}
