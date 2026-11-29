// Liquid Snake — Поиск, подсказки, выдача, клавиатура и иерархический возврат.

// ===== 02. ПОИСКОВЫЕ ПОДСКАЗКИ И ВЫДАЧА =====

// Фильтрует локальные запросы и формирует кнопки подсказок; API пока нет.
function renderSuggestions() {
  const query = searchInput.value.trim();
  const matching = sampleQueries.filter(item => item.toLowerCase().includes(query.toLowerCase()));
  const candidates = query
    ? [query, ...matching, query + ' обзор', query + ' для начинающих', query + ' советы', query + ' на практике']
    : sampleQueries;
  const unique = [...new Map(candidates.map(item => [item.toLowerCase(), item])).values()].slice(0, 8);
  searchSuggestions.replaceChildren();
  unique.forEach(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'search-suggestion';
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.2 15.2 5 5"/></svg><span></span>';
    button.querySelector('span').textContent = item;
    button.addEventListener('click', () => submitSearch(item));
    searchSuggestions.appendChild(button);
  });
  searchSuggestions.scrollTop = 0;
}

// Возвращает поиск к списку подсказок и обновляет содержимое.
function showSuggestions() {
  if (!searching) return;
  const before = resultsShown ? captureCapsule(searchPanel) : null;
  if (resultsShown) {
    // Запоминаем именно отправленный запрос, а не уже изменённое поле.
    searchEditOrigin = { query: submittedSearchQuery, scrollTop: searchResults.scrollTop };
    screen.classList.add('is-editing-search-results');
    searchKeyboardOpen = true;
  }
  resultsShown = false;
  screen.classList.remove('has-search-results');
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  syncSortButton();
  syncSearchSurfaces();
  renderSuggestions();
}

// Формирует тестовые результаты, сворачивает подсказки и открывает страницу выдачи.
function submitSearch(value) {
  const query = value.trim();
  if (!searching || !query) return;
  const before = !resultsShown ? captureCapsule(searchPanel) : null;
  searchInput.value = query;
  submittedSearchQuery = query;
  searchEditOrigin = null;
  screen.classList.remove('is-editing-search-results');
  searchKeyboardOpen = false;
  searchInput.blur();
  // Тестовые заголовки основаны на запросе; сетевых запросов нет.
  renderSearchVideos(query);
  resultsShown = true;
  screen.classList.add('has-search-results');
  syncSearchSurfaces();
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  syncSortButton();
  searchResults.scrollTop = 0;
}

// Отмена редактирования возвращает прежнюю выдачу без повторного
// формирования карточек и без сброса исходного раздела приложения.
function cancelSearchEditing() {
  if (!searching) return;
  if (!searchEditOrigin) { setSearching(false); return; }
  const before = captureCapsule(searchPanel);
  const origin = searchEditOrigin;
  searchEditOrigin = null;
  searchInput.value = origin.query;
  submittedSearchQuery = origin.query;
  searchKeyboardOpen = false;
  searchInput.blur();
  resultsShown = true;
  screen.classList.add('has-search-results');
  screen.classList.remove('is-editing-search-results');
  syncSearchSurfaces();
  syncSortButton();
  searchResults.scrollTop = origin.scrollTop;
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  notificationButton.focus({preventScroll:true});
}


// Подсказки больше не превращаются из нижнего бара. Сохраняем только
// плавный выезд клавиатуры и соответствующий отступ списка.
function paintSearchMorph(progress, keyboardProgress = searchKeyboardProgress) {
  searchMorphProgress = Math.max(0,Math.min(1,progress));
  searchKeyboardProgress = Math.max(0,Math.min(1,keyboardProgress));
  screen.style.setProperty('--search-keyboard-progress',String(searchKeyboardProgress));
  screen.classList.toggle('is-search-keyboard-visible',searchKeyboardProgress>0);
  searchKeyboard.style.transform = 'translateY(' + ((1-searchKeyboardProgress)*100) + '%)';
  searchKeyboard.inert = !searchKeyboardOpen || !searching || resultsShown;
  searchKeyboard.setAttribute('aria-hidden',String(searchKeyboard.inert));
}
function finishSearchMorph(target, keyboardTarget = searchKeyboardTarget) {
  searchMorphFrame = 0;
  paintSearchMorph(target, keyboardTarget);
  bottomNavigation.inert = notificationsOpen || closingNotifications ||
    (searching && !resultsShown && searchKeyboardOpen);
}

// Освобождает захваченный указатель и очищает состояние свайпа.
function releaseSearchMorphDrag() {
  if (!searchMorphDrag) return;
  const id = searchMorphDrag.id;
  searchMorphDrag = null;
  if (searchLayer.hasPointerCapture(id)) searchLayer.releasePointerCapture(id);
}

// Продолжает анимацию от текущего прогресса до нужного состояния.
function animateSearchMorph(target, force = false) {
  const keyboardTarget = target && searchKeyboardOpen ? 1 : 0;
  if (!force && target === searchMorphTarget && keyboardTarget === searchKeyboardTarget &&
      (searchMorphFrame || (searchMorphProgress === target && searchKeyboardProgress === keyboardTarget))) return;
  releaseSearchMorphDrag();
  cancelAnimationFrame(searchMorphFrame);
  searchMorphFrame = 0;
  searchMorphTarget = target;
  searchKeyboardTarget = keyboardTarget;
  const from = searchMorphProgress, keyboardFrom = searchKeyboardProgress;
  const distance = Math.max(Math.abs(target - from), Math.abs(keyboardTarget - keyboardFrom));
  if (reduceMotion.matches || distance < .001) {
    finishSearchMorph(target, keyboardTarget);
    return;
  }
  bottomNavigation.inert = notificationsOpen || closingNotifications || (searching && !resultsShown && searchKeyboardOpen);
  paintSearchMorph(from, keyboardFrom);
  const start = performance.now(), duration = Math.max(80, SEARCH_MORPH_MS * distance);
  function step(now) {
    const t = Math.max(0, Math.min(1, (now - start) / duration));
    const p = watchEase(t);
    paintSearchMorph(from + (target - from) * p, keyboardFrom + (keyboardTarget - keyboardFrom) * p);
    if (t < 1) searchMorphFrame = requestAnimationFrame(step);
    else finishSearchMorph(target, keyboardTarget);
  }
  searchMorphFrame = requestAnimationFrame(step);
}

// Клавиатура скрывается, но запрос и список подсказок остаются на месте.
function hideSearchKeyboard() {
  if (!searching || resultsShown || !searchKeyboardOpen) return;
  searchKeyboardOpen = false;
  searchInput.blur();
  animateSearchMorph(1, true);
}

// Нажатие поля ввода снова раскрывает клавиатуру и уменьшает панель.
function reopenSearchKeyboard() {
  if (!searching || searchKeyboardOpen) return;
  searchKeyboardOpen = true;
  if (resultsShown) showSuggestions();
  else animateSearchMorph(1, true);
}

// Клавиатура прототипа: русская и английская раскладки; физическая
// клавиатура компьютера также работает через обычное поле input.
function renderSearchKeyboard() {
  const rows = keyboardLanguage === 'ru'
    ? ['йцукенгшщзх', 'фывапролджэ', 'ячсмитьбю']
    : ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
  keyboardRows.replaceChildren();
  function addRow(keys) {
    const row = document.createElement('div');
    row.className = 'keyboard-row';
    keys.forEach(([key, label, special]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'keyboard-key' + (special ? ' is-special' : '');
      button.dataset.key = key;
      button.textContent = label;
      if (key === 'backspace') button.setAttribute('aria-label', 'Удалить символ');
      if (key === 'space') button.setAttribute('aria-label', 'Пробел');
      row.appendChild(button);
    });
    keyboardRows.appendChild(row);
  }
  rows.forEach((letters, index) => {
    const keys = Array.from(letters, letter => [letter, letter, false]);
    if (index === rows.length - 1) keys.push(['backspace', '⌫', true]);
    addRow(keys);
  });
  addRow([['language', keyboardLanguage === 'ru' ? 'EN' : 'РУ', true],
    ['space', 'Пробел', false], ['submit', 'Поиск', true]]);
}


function cancelSearchMorphDrag() {
  if (!searchMorphDrag) return;
  const dismiss = searchMorphDrag.mode === 'dismiss';
  releaseSearchMorphDrag();
  if (dismiss && searching && !resultsShown) animateSearchMorph(1, true);
}

// ===== 07. СОСТОЯНИЯ СТРАНИЦ, ПОИСК И УВЕДОМЛЕНИЯ =====

// Синхронизирует видимость, inert и состояние морфинга подсказок и результатов.
function syncSearchSurfaces() {
  const suggestionsOpen = searching && !resultsShown;
  const pageOpen = searching && resultsShown;
  searchLayer.inert = !suggestionsOpen;
  searchLayer.setAttribute('aria-hidden', String(!suggestionsOpen));
  searchResultsPage.inert = !pageOpen;
  searchResultsPage.setAttribute('aria-hidden', String(!pageOpen));
  if (suggestionsOpen && searchKeyboardOpen) cancelTabGesture();
  bottomNavigation.inert = notificationsOpen || closingNotifications || (suggestionsOpen && searchKeyboardOpen);
  animateSearchMorph(suggestionsOpen ? 1 : 0);
}


// Включает или выключает поиск и запускает переход верхних капсул.
function setSearching(active) {
  if (closingNotifications || searching === active) return;
  finishShortsSplit();
  const before = captureToolbar();
  cancelGesture();
  setExpanded(false, false);
  clearSearchBackGesture();
  if (active) {
    searchOriginTab = Array.from(tabButtons).find(tab => tab.getAttribute('aria-current') === 'page') || null;
    if (screen.classList.contains('is-shorts')) {
      resetShortsFeedGesture();
      stopShortsSeek();
    }
  }
  searching = active;
  searchKeyboardOpen = active;
  // Поиск временно выделяет пятую вкладку, не меняя корневую страницу.
  screen.classList.toggle('is-searching', searching);
  if (active) {
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
    searchTab.setAttribute('aria-current','page');
    syncShortsSearchAccess(true);
    showSuggestions();
  } else {
    restoreSearchOrigin();
    resultsShown = false;
    submittedSearchQuery = '';
    searchEditOrigin = null;
    screen.classList.remove('has-search-results','is-editing-search-results');
  }
  syncPages();
  animateSearchTransition(before, active);
  if (active) {
    searchInput.focus({ preventScroll: true });
  } else {
    searchInput.value = '';
    tabBar.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
  }
}


// Жест возврата в левой безопасной зоне результатов поиска.
// ===== 09. ИЕРАРХИЧЕСКИЙ ВОЗВРАТ ИЗ РЕЗУЛЬТАТОВ ПОИСКА =====


// Сбрасывает интерактивный горизонтальный возврат из результатов.
function clearSearchBackGesture() {
  if (!searchBackGesture) return;
  const id = searchBackGesture.id;
  searchBackGesture = null;
  screen.classList.remove('is-search-back-dragging');
  screen.style.removeProperty('--search-back-drag-x');
  if (searchBackEdge.hasPointerCapture(id)) searchBackEdge.releasePointerCapture(id);
}


// Создаёт тестовые результаты, используя запрос в заголовках карточек.
function renderSearchVideos(query) {
  const titles = ['Обзор', 'Что нужно знать', 'Подробный разбор', 'Основы', 'Советы', 'На практике', 'Частые вопросы', 'Руководство'];
  const batch = document.createDocumentFragment();
  searchVideoSamples.forEach((sample, index) => {
    const card = createVideoCard({
      ...sample,
      title: query + ' — ' + titles[index],
      label: titles[index]
    });
    batch.appendChild(card);
  });
  searchResults.replaceChildren(batch);
}

// Добавляет следующую порцию роликов выбранной категории.

// Подключается из app.js в исходном порядке инициализации.
function initSearchInput() {
  searchInput.addEventListener('input', showSuggestions);
  // Повторное касание поля после скрытия клавиатуры возвращает компактный список.
  searchInput.addEventListener('focus', reopenSearchKeyboard);
  searchInput.addEventListener('click', reopenSearchKeyboard);
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      submitSearch(searchInput.value);
    }
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initSearchKeyboardAndSwipe() {
  // Сохраняем фокус и позицию курсора при касании виртуальных клавиш.
  searchKeyboard.addEventListener('pointerdown', event => {
    if (event.target.closest('button')) event.preventDefault();
    suppressKeyboardClick = false;
    keyboardSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  searchKeyboard.addEventListener('pointermove', event => {
    if (!keyboardSwipe || keyboardSwipe.id !== event.pointerId) return;
    const dy = event.clientY - keyboardSwipe.y;
    if (dy > 12 && dy > Math.abs(event.clientX - keyboardSwipe.x)) {
      suppressKeyboardClick = true;
      if (!searchKeyboard.hasPointerCapture(event.pointerId)) searchKeyboard.setPointerCapture(event.pointerId);
    }
  });
  searchKeyboard.addEventListener('pointerup', event => {
    if (!keyboardSwipe || keyboardSwipe.id !== event.pointerId) return;
    const dy = event.clientY - keyboardSwipe.y;
    keyboardSwipe = null;
    if (dy >= screen.clientHeight * .06 && suppressKeyboardClick) hideSearchKeyboard();
  });
  searchKeyboard.addEventListener('pointercancel', () => { keyboardSwipe = null; });
  searchKeyboard.addEventListener('lostpointercapture', () => { keyboardSwipe = null; });
  searchKeyboard.addEventListener('click', event => {
    if (suppressKeyboardClick && event.detail !== 0) {
      suppressKeyboardClick = false;
      event.preventDefault();
      return;
    }
    if (!searchKeyboardOpen || !searching || resultsShown) return;
    if (event.target.closest('.keyboard-hide')) { hideSearchKeyboard(); return; }
    const key = event.target.closest('[data-key]')?.dataset.key;
    if (!key) return;
    if (key === 'language') {
      keyboardLanguage = keyboardLanguage === 'ru' ? 'en' : 'ru';
      renderSearchKeyboard();
      return;
    }
    if (key === 'submit') { submitSearch(searchInput.value); return; }
    searchInput.focus({ preventScroll: true });
    const start = searchInput.selectionStart ?? searchInput.value.length;
    const end = searchInput.selectionEnd ?? start;
    if (key === 'backspace') {
      searchInput.setRangeText('', start === end ? Math.max(0, start - 1) : start, end, 'end');
    } else {
      searchInput.setRangeText(key === 'space' ? ' ' : key, start, end, 'end');
    }
    showSuggestions();
  });
  renderSearchKeyboard();

  // Свайп вниз с верхней позиции списка сворачивает поверхность; остальные жесты прокручивают список.
  searchLayer.addEventListener('pointerdown', event => {
    if (!searching || resultsShown || searchMorphFrame || searchMorphDrag ||
        !event.isPrimary || event.button !== 0) return;
    suppressSearchMorphClick = false;
    searchMorphDrag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      scroll: searchSuggestions.scrollTop, mode: '', start: performance.now(),
      keyboardStart: searchKeyboardProgress };
  });
  searchLayer.addEventListener('pointermove', event => {
    const state = searchMorphDrag;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x, dy = event.clientY - state.y;
    if (!state.mode) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) { releaseSearchMorphDrag(); return; }
      if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx)) return;
      state.mode = dy > 0 && state.scroll <= 1 ? 'dismiss' : 'scroll';
      suppressSearchMorphClick = true;
      searchLayer.setPointerCapture(event.pointerId);
    }
    if (event.cancelable) event.preventDefault();
    if (state.mode === 'scroll') {
      searchSuggestions.scrollTop = state.scroll - dy;
      return;
    }
    // Смахивание отменяет редактирование по порогу, не двигая саму страницу.
  });
  searchLayer.addEventListener('pointerup', event => {
    const state = searchMorphDrag;
    if (!state || state.id !== event.pointerId) return;
    const dy = event.clientY - state.y;
    const dismiss = state.mode === 'dismiss';
    const complete = dismiss && (dy >= screen.clientHeight * .2 ||
      (dy >= 40 && dy / Math.max(1, performance.now() - state.start) >= .55));
    releaseSearchMorphDrag();
    if (complete) cancelSearchEditing();
    else if (dismiss) animateSearchMorph(1, true);
  });
  // При отмене смахивания возвращает окно в раскрытое состояние.
}

// Подключается из app.js в исходном порядке инициализации.
function initSearchSwipeCleanup() {
  searchLayer.addEventListener('pointercancel', cancelSearchMorphDrag);
  searchLayer.addEventListener('lostpointercapture', cancelSearchMorphDrag);
  searchLayer.addEventListener('pointerleave', () => {
    if (searchMorphDrag && !searchMorphDrag.mode) releaseSearchMorphDrag();
  });
  searchLayer.addEventListener('click', event => {
    if (suppressSearchMorphClick && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressSearchMorphClick = false;
    }
  }, true);
  window.addEventListener('blur', cancelSearchMorphDrag);


}

// Подключается из app.js в исходном порядке инициализации.
function initSearchBackGesture() {
  searchBackEdge.addEventListener('pointerdown', event => {
    if (!searching || !resultsShown ||
        searchBackGesture || !event.isPrimary || event.button !== 0) return;
    // Жест доступен после завершения иерархического перехода.
    if (searchResultsPage.getAnimations().some(animation => animation.playState === 'running')) return;
    searchBackGesture = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
    searchBackEdge.setPointerCapture(event.pointerId);
  });

  searchBackEdge.addEventListener('pointermove', event => {
    const state = searchBackGesture;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.dragging) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        clearSearchBackGesture();
        return;
      }
      if (dx < 8 || dx < Math.abs(dy)) return;
      state.dragging = true;
      screen.classList.add('is-search-back-dragging');
    }
    screen.style.setProperty('--search-back-drag-x', Math.max(0,Math.min(screen.clientWidth,dx))+'px');
  });

  searchBackEdge.addEventListener('pointerup', event => {
    const state = searchBackGesture;
    if (!state || state.id !== event.pointerId) return;
    const complete = state.dragging && event.clientX - state.x >= screen.clientWidth * .35;
    if (complete) setSearching(false);
    else clearSearchBackGesture();
  });

  searchBackEdge.addEventListener('pointercancel', clearSearchBackGesture);
  searchBackEdge.addEventListener('lostpointercapture', clearSearchBackGesture);
  window.addEventListener('blur', clearSearchBackGesture);

}
