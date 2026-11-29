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

