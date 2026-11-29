// Liquid Snake — Переходы уведомлений, сортировка и обработчики.

// Колокольчик сохраняет назначение, в уведомлениях становится сортировкой.
function syncSortButton(){
  const sorting=navigation.notificationsOpen;
  screen.classList.toggle('sort-oldest',!newestFirst);
  notificationButton.setAttribute('aria-label',sorting?(newestFirst?'Сортировка: сначала новые':'Сортировка: сначала старые'):'Уведомления');
  notificationButton.setAttribute('aria-controls',sorting?'notifications-list':'notifications-layer notifications-heading');
  if(sorting){notificationButton.removeAttribute('aria-expanded');notificationButton.title=newestFirst?'Сначала новые':'Сначала старые';}
  else{notificationButton.setAttribute('aria-expanded','false');notificationButton.removeAttribute('title');}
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
    if (navigation.searching) return;

    if (navigation.notificationsOpen) toggleNotificationSort();
    else setNotifications(true);
  });
  notificationsBack.addEventListener('click', () => setNotifications(false));

}
