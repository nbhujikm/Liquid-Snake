// ===== 08. НИЖНЯЯ НАВИГАЦИЯ: НАЖАТИЕ И УДЕРЖАНИЕ =====

// Переключает корневой раздел и закрывает поиск при выборе вкладки.
function activateTab(button, toggleCurrent = true) {
  if (!button || navigation.notificationsOpen || closingNotifications || (navigation.searching && !navigation.resultsShown && searchKeyboardOpen)) return;
  // Поиск не является вкладкой: исходная вкладка сохраняет выделение.
  const sameAsOrigin=navigation.searching&&button.dataset.tab===navigation.root;
  if(navigation.searching)setSearching(false);
  if(sameAsOrigin)return;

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
function applyRootTab(button) {
  const isHome = button.dataset.tab === 'home';
  const isShorts = button.dataset.tab === 'shorts';
  const splitSource = isShorts && !screen.classList.contains('is-shorts') ?
    captureShortsSplitSource() : null;
  const previousShorts=screen.classList.contains('is-shorts');
  // При явной смене раздела начинаем с полной навигации.
  resetFeedNavigation();
  tabButtons.forEach((tab) => tab.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');

  cancelGesture();
  setExpanded(false);
  picker.hidden = !isHome;
  feed.hidden = !isHome;
  sectionPanel.hidden = isHome || isShorts;
  if (splitSource) screen.classList.add('is-shorts-splitting');
  navigation.selectRoot(button.dataset.tab);
  setShortsMode(isShorts,previousShorts);
  if (splitSource) startShortsSplit(splitSource);
  if (!isHome && !isShorts) {
    sectionTitle.textContent = button.getAttribute('aria-label') || button.textContent.trim();
  }
  renderScreenState();
  syncTabIndicator();
}

