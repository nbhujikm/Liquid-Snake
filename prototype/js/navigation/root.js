// ===== 08. НИЖНЯЯ НАВИГАЦИЯ: НАЖАТИЕ И УДЕРЖАНИЕ =====

// Переключает корневой раздел и закрывает поиск при выборе вкладки.
function activateTab(button, toggleCurrent = true) {
  if(!button||navigation.shortsModalTransitioning)return;
  if(navigation.shortsModal&&button!==shortsTab){closeShortsModal(()=>activateTab(button,toggleCurrent));return;}
  if (navigation.videoOpen || navigation.videoClosing || navigation.notificationsOpen || closingNotifications || (navigation.searching && !navigation.resultsShown && searchKeyboardOpen)) return;
  if (button === searchTab) {
    if (!navigation.searching) setSearching(true);
    else reopenSearchKeyboard();
    return;
  }
  // Явный выбор вкладки из выдачи может менять раздел; выбор исходной
  // вкладки равнозначен отмене и не сбрасывает её состояние.
  const fromSearch = navigation.searching;
  const sameAsOrigin = fromSearch && button === searchOriginTab;
  if (fromSearch) setSearching(false,{animate:sameAsOrigin});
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
  finishSearchResultZoom();
  const isHome = button.dataset.tab === 'home';
  const isShorts = button.dataset.tab === 'shorts';
  const splitSource = isShorts && !screen.classList.contains('is-shorts') ?
    captureShortsSplitSource() : null;
  const previousShorts=screen.classList.contains('is-shorts');
  finishShortsToolbarTransition();
  const toolbarSource=previousShorts!==isShorts?captureShortsToolbar(previousShorts):null;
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
  if(toolbarSource)startShortsToolbarTransition(toolbarSource,isShorts);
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


