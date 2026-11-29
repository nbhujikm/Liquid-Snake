// Liquid Snake — Корневые вкладки, категории, синхронизация страниц и индикаторов.

function positionCategoryIndicator(left, width) {
  categorySelection.style.width = width + 'px';
  categorySelection.style.transform = 'translateX(' + left + 'px)';
}

// Выравнивает индикатор по активной категории.
function syncCategoryIndicator() {
  if (options.hidden) return;
  const rect = categoryButtons[categoryIndex].getBoundingClientRect();
  const origin = options.getBoundingClientRect().left - options.scrollLeft;
  positionCategoryIndicator(rect.left - origin, rect.width);
}

// При удержании курсор перемещает капсулу относительно её исходной позиции.
function followCategoryPointer(state, x) {
  if (options.hidden) return;
  const slider = indicatorFromGesture(categoryButtons, options, state, x);
  options.classList.add('is-selecting');
  positionCategoryIndicator(slider.left, slider.width);
  state.indicatorIndex = slider.index;
  categoryButtons.forEach((button, i) => button.classList.toggle('is-target', i === slider.index));

  // Не прокручиваем список к старой крайней категории во время подвода:
  // это сместило бы точку назначения под неподвижным пальцем.
  if (state.indicatorAbsolutePickup && state.indicatorPickupProgress < 1) return;
  // Если длинное меню не помещается, прокручиваем его вслед за индикатором.
  const visibleLeft = options.scrollLeft;
  const visibleRight = visibleLeft + options.clientWidth;
  if (slider.left < visibleLeft) options.scrollLeft = slider.left;
  else if (slider.left + slider.width > visibleRight) {
    options.scrollLeft = slider.left + slider.width - options.clientWidth;
  }
}

// Снимает промежуточное выделение и возвращает капсулу к активной категории.
function highlightCategory(index) {
  options.classList.remove('is-selecting');
  categoryButtons.forEach((button, i) => button.classList.toggle('is-target', i === index));
  syncCategoryIndicator();
}

// Пересчитывает индикатор при изменении размера или прокрутке меню.
function refreshCategoryIndicator() {
  if (options.hidden) return;
  if (gesture?.opened && gesture.indicatorStartIndex !== undefined) {
    followCategoryPointer(gesture, gesture.currentX);
  } else {
    syncCategoryIndicator();
  }
}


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
  if (before) animateCapsule(picker, before, 180, false);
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
  if (before) animateCapsule(picker, before, 180, false);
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
function positionTabIndicator(left, width) {
  tabSelection.style.width = width + 'px';
  tabSelection.style.transform = 'translateX(' + left + 'px)';
}

// Совмещает капсулу выбора с активной вкладкой.
function syncTabIndicator() {
  const selected = tabBar.querySelector('[aria-current="page"]');
  if (!selected) return;
  const barRect = tabBar.getBoundingClientRect();
  const rect = selected.getBoundingClientRect();
  positionTabIndicator(rect.left - barRect.left, rect.width);
}


// Пересчитывает индикатор при изменении размеров экрана.
function resizeTabIndicator() {
  // При изменении размеров бара индикатор повторяет фактическую геометрию
  // каждый кадр, без дополнительного запаздывающего CSS-перехода.
  const resizing = bottomNavigation.getAnimations().some(a =>
    a.playState === 'running' && ['width','height','left'].includes(a.transitionProperty));
  bottomNavigation.classList.toggle('is-nav-resizing', resizing);
  if (tabGesture?.holding) followTabPointer(tabGesture, tabGesture.currentX);
  else syncTabIndicator();
}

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
