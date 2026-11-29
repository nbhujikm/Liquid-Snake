// Liquid Snake — Переходы уведомлений, сортировка и обработчики.

// Управляет открытием, закрытием и завершением перехода уведомлений.
function setNotifications(open) {
  if (searching || closingNotifications || notificationsOpen === open) return;
  const before = captureToolbar();
  cancelGesture();
  setExpanded(false, false);
  notificationsOpen = open;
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

// Колокольчик сохраняет свою роль вне поиска, в поиске становится крестиком,
// а на странице уведомлений управляет сортировкой.
function syncSortButton() {
  const sorting = notificationsOpen && !searching;
  screen.classList.toggle('sort-oldest', !newestFirst);
  notificationButton.setAttribute('aria-label', sorting
    ? (newestFirst ? 'Сортировка: сначала новые. Показать старые первыми' : 'Сортировка: сначала старые. Показать новые первыми')
    : searching ? (searchEditOrigin ? 'Отменить изменение запроса' : 'Закрыть поиск') : 'Уведомления');
  notificationButton.setAttribute('aria-controls', sorting ? 'notifications-list' : searching ? 'search-panel search-layer search-results-page' : 'notifications-layer notifications-heading');
  if (sorting) {
    notificationButton.removeAttribute('aria-expanded');
    notificationButton.title = newestFirst ? 'Сначала новые' : 'Сначала старые';
  } else {
    notificationButton.setAttribute('aria-expanded',String(searching || notificationsOpen));
    notificationButton.removeAttribute('title');
  }
}

// Меняет порядок локальных уведомлений и прокручивает список вверх.
function toggleNotificationSort() {
  if (!notificationsOpen || searching || closingNotifications) return;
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
    if (searching) cancelSearchEditing();
    else if (notificationsOpen) toggleNotificationSort();
    else setNotifications(true);
  });
  notificationsBack.addEventListener('click', () => setNotifications(false));

}
