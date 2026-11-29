// Liquid Snake — Корневые вкладки, категории, синхронизация страниц и индикаторов.

// Раскрывает и сворачивает меню категорий, обновляет доступность.
function setExpanded(expanded, animate = true) {
  const changed = expanded === options.hidden;
  const before = changed && animate ? captureCapsule(picker) : null;
  highlightCategory(-1);
  picker.classList.toggle('is-expanded', expanded);
  trigger.setAttribute('aria-expanded', String(expanded));
  trigger.setAttribute('aria-label', expanded ? 'Свернуть разделы' : 'Разделы: ' + categoryButtons[categoryIndex].textContent);
  options.hidden = !expanded;
  if (expanded) {
    syncCategoryIndicator();
  }
  if (before) animateCapsule(picker, before, CONTROL_MOTION.category, false);
}

// Выбирает категорию и заново наполняет главную ленту.
function selectCategory(index) {
  cancelCategorySwipe();
  const before = captureCapsule(picker);
  const next = Math.max(0, Math.min(categoryButtons.length - 1, index));
  if (next !== categoryIndex) {
    categoryIndex = next;
    categoryButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === next)));
    trigger.querySelector('span').textContent = categoryButtons[next].textContent;
    feed.replaceChildren();
    nextVideoNumber = 1;
    appendVideos(6);
    feed.scrollTop = 0;
    resetFeedNavigation();
  }
  setExpanded(false, false);
  if (before) animateCapsule(picker, before, CONTROL_MOTION.category, false);
}


// Обновляет CSS-классы экрана и блокирует фоновые интерактивные области.
function syncPages() {
  const covered = notificationsOpen || searching || closingNotifications;
  if (covered) {
    cancelTabGesture();
    cancelCategorySwipe();
  }
  screen.classList.toggle('has-overlay', covered);
  screen.classList.toggle('is-searching', searching);
  screen.classList.toggle('is-notifying', notificationsOpen);
  searchPanel.hidden = !searching;
  syncSearchSurfaces();
  [feed, sectionPanel, picker].forEach((element) => {
    element.inert = covered;
  });
  syncShortsSearchAccess(covered);
  // Верхние кнопки независимы от сдвига страницы.
  notificationsBack.hidden = !notificationsOpen || searching;
  notificationsHeading.hidden = !notificationsOpen || searching;
  notificationsLayer.inert = !notificationsOpen || searching;
  notificationsLayer.setAttribute('aria-hidden', String(!notificationsOpen || searching));
  notificationButton.inert = closingNotifications;
  syncSortButton();
}


// ===== 08. НИЖНЯЯ НАВИГАЦИЯ: НАЖАТИЕ И УДЕРЖАНИЕ =====

// Переключает корневой раздел и закрывает поиск при выборе вкладки.
function activateTab(button, toggleCurrent = true) {
  if (!button || notificationsOpen || closingNotifications || (searching && !resultsShown && searchKeyboardOpen)) return;
  if (button === searchTab) {
    if (!searching) setSearching(true);
    else { searchInput.focus({preventScroll:true}); reopenSearchKeyboard(); }
    return;
  }
  // Явный выбор вкладки из выдачи может менять раздел; выбор исходной
  // вкладки равнозначен отмене и не сбрасывает её состояние.
  const fromSearch = searching;
  const sameAsOrigin = fromSearch && button === searchOriginTab;
  if (fromSearch) setSearching(false);
  if (sameAsOrigin) return;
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
  setShortsMode(isShorts);
  if (splitSource) startShortsSplit(splitSource);
  if (!isHome && !isShorts) {
    sectionTitle.textContent = button.getAttribute('aria-label') || button.textContent.trim();
  }
  syncTabIndicator();
}

// Возврат не создаёт страницу заново и не сбрасывает прокрутку или ролик.
function restoreSearchOrigin() {
  const origin = searchOriginTab;
  searchOriginTab = null;
  if (!origin) return;
  // Исходный раздел оставался смонтированным, менялось лишь выделение.
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
  origin.setAttribute('aria-current','page');
}


// Задаёт ширину и позицию нижнего индикатора.
// Подключается из app.js в исходном порядке инициализации.
function initCategoryIndicator() {
  options.addEventListener('scroll', refreshCategoryIndicator, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(refreshCategoryIndicator).observe(options);
  } else {
    window.addEventListener('resize', refreshCategoryIndicator);
  }

}

// Подключается из app.js в исходном порядке инициализации.
function initCategoryButtons() {
  categoryButtons.forEach((button, index) => {
    button.addEventListener('click', () => {
      selectCategory(index);
      trigger.focus({ preventScroll: true });
    });
  });

}

// Подключается из app.js в исходном порядке инициализации.
function initGlobalEscape() {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (videoOpen || videoClosing)) {
      event.preventDefault();
      if (videoOpen) closeVideo();
      return;
    }
    if (event.key === 'Escape' && !videoPip.hidden &&
        videoPip.contains(document.activeElement)) {
      event.preventDefault();
      videoPip.querySelector('.video-pip-close').click();
      return;
    }
    if (event.key === 'Escape' && (searching || notificationsOpen)) {
      event.preventDefault();
      if (searching && !resultsShown) cancelSearchEditing();
      else if (searching) setSearching(false);
      else setNotifications(false);
      return;
    }
    if (event.key === 'Escape' && !options.hidden) {
      cancelGesture();
      setExpanded(false);
      trigger.focus({ preventScroll: true });
    }
  });

}

// Подключается из app.js в исходном порядке инициализации.
function initTabResize() {
  bottomNavigation.addEventListener('transitionend', event => {
    if (event.target === bottomNavigation && ['width','height','left'].includes(event.propertyName)) resizeTabIndicator();
  });
  bottomNavigation.addEventListener('transitioncancel', event => {
    if (event.target === bottomNavigation && ['width','height','left'].includes(event.propertyName)) resizeTabIndicator();
  });
  if (typeof ResizeObserver !== 'undefined') {
    const tabResizeObserver = new ResizeObserver(resizeTabIndicator);
    tabResizeObserver.observe(tabBar);
  } else {
    window.addEventListener('resize', resizeTabIndicator);
  }

}
