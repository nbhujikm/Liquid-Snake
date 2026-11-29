import {setSurfaceAccessible} from '../dom/layers.mjs';

// Each instance owns its local state; other systems are supplied as ports.
export function createSearchFeature({document,window,performance,screen,searchInput,searchSuggestions,searchResults,searchLayer,searchResultsPage,searchPanel,searchTab,searchKeyboard,keyboardRows,searchFilterMenu,bottomNavigation,notificationButton,navigation,layoutState,searchNavigation,isClosingNotifications,captureCapsule,animateCapsule,renderScreenState,syncSortButton,setLayoutState,animateSearchMorph,releaseSearchMorphDrag,cancelTabGesture,createVideoCard,createShortsShelf,sampleQueries,searchVideoSamples,TOOLBAR_MS,state:searchState}){
let searchDurationFilter='all',keyboardLanguage='ru',keyboardSwipe=null,suppressKeyboardClick=false;
// Liquid Snake — Поиск, подсказки, выдача и клавиатура.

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
  if (!navigation.searching) return;
  const before = navigation.resultsShown ? captureCapsule(searchPanel) : null;
  if (navigation.resultsShown) {
    setSearchFiltersOpen(false);
    // Запоминаем именно отправленный запрос, а не уже изменённое поле.
    searchState.searchEditOrigin = { query: searchState.submittedSearchQuery, scrollTop: searchResults.scrollTop };

    searchState.searchKeyboardOpen = true;
  }
  navigation.setSearchStage('suggestions');
  renderScreenState();
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  syncSortButton();
  syncSearchSurfaces();
  renderSuggestions();
}

// Формирует тестовые результаты, сворачивает подсказки и открывает страницу выдачи.
function submitSearch(value) {
  const query = value.trim();
  if (!navigation.searching || !query) return;
  const before = !navigation.resultsShown ? captureCapsule(searchPanel) : null;
  searchInput.value = query;
  searchState.submittedSearchQuery = query;
  searchState.searchEditOrigin = null;

  searchState.searchKeyboardOpen = false;
  searchInput.blur();
  // Тестовые заголовки основаны на запросе; сетевых запросов нет.
  renderSearchVideos(query);
  navigation.setSearchStage('results');
  renderScreenState();
  syncSearchSurfaces();
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  syncSortButton();
  searchResults.scrollTop = 0;
  searchState.searchBrowseScroll = 0;
  resetSearchNavigation();
  // После выбора подсказки фокус переходит на доступную выдачу/вкладку.
  searchTab.focus({preventScroll:true});
}

// Отмена редактирования возвращает прежнюю выдачу без повторного
// формирования карточек и без сброса исходного раздела приложения.
function cancelSearchEditing() {
  if (!navigation.searching) return;
  if (navigation.resultsShown) return;
  const before = captureCapsule(searchPanel);
  const origin = searchState.searchEditOrigin || {query:searchState.submittedSearchQuery,scrollTop:searchState.searchBrowseScroll};
  searchState.searchEditOrigin = null;
  searchInput.value = origin.query;
  searchState.submittedSearchQuery = origin.query;
  searchState.searchKeyboardOpen = false;
  searchInput.blur();
  navigation.setSearchStage('results');
  renderScreenState();

  syncSearchSurfaces();
  syncSortButton();
  searchResults.scrollTop = origin.scrollTop;
  searchState.searchBrowseScroll = origin.scrollTop;
  rebaseSearchNavigation();
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  notificationButton.focus({preventScroll:true});
}


// Клавиатура скрывается, но запрос и список подсказок остаются на месте.
function hideSearchKeyboard() {
  if (!navigation.searching || navigation.resultsShown || !searchState.searchKeyboardOpen) return;
  searchState.searchKeyboardOpen = false;
  searchInput.blur();
  animateSearchMorph(1, true);
}

// Повторное нажатие вкладки или касание поля открывает редактирование.
function reopenSearchKeyboard() {
  if (!navigation.searching) return;
  if (navigation.resultsShown) {
    searchState.searchKeyboardOpen=true;
    showSuggestions();
  } else if (!searchState.searchKeyboardOpen) {
    searchState.searchKeyboardOpen=true;
    animateSearchMorph(1,true);
  }
  if(document.activeElement!==searchInput)searchInput.focus({preventScroll:true});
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
  if (!searchState.searchMorphDrag) return;
  const dismiss = searchState.searchMorphDrag.mode === 'dismiss';
  releaseSearchMorphDrag();
  if (dismiss && navigation.searching && !navigation.resultsShown) animateSearchMorph(1, true);
}

// ===== 07. СОСТОЯНИЯ СТРАНИЦ, ПОИСК И УВЕДОМЛЕНИЯ =====

// Синхронизирует видимость, inert и состояние морфинга подсказок и результатов.
function syncSearchSurfaces() {
  const suggestionsOpen = navigation.searching && !navigation.resultsShown;
  const pageOpen = navigation.searching && navigation.resultsShown;
  setSurfaceAccessible(searchLayer,suggestionsOpen);
  setSurfaceAccessible(searchResultsPage,pageOpen);
  if (suggestionsOpen && searchState.searchKeyboardOpen) cancelTabGesture();
  bottomNavigation.inert = navigation.notificationsOpen || isClosingNotifications() || (suggestionsOpen && searchState.searchKeyboardOpen);
  animateSearchMorph(suggestionsOpen ? 1 : 0);
}


// Фильтр пока работает с локальными тестовыми роликами.
function setSearchFiltersOpen(open){
  const next=!!open&&navigation.searching&&navigation.resultsShown;
  setLayoutState({searchFiltersOpen:next});
  syncSortButton();
}
function renderSearchVideos(query) {
  const titles=['Обзор','Что нужно знать','Подробный разбор','Основы','Советы','На практике','Частые вопросы','Руководство'];
  const batch=document.createDocumentFragment();
  if(query)filterSearchSamples(searchVideoSamples,searchDurationFilter).forEach(({sample,index})=>{
    batch.appendChild(createVideoCard({...sample,title:query+' — '+titles[index],label:titles[index]}));
  });
  // Reuse the existing prototype shelf to exercise Shorts from search.
  if(query&&searchDurationFilter!=='long'&&createShortsShelf)batch.appendChild(createShortsShelf());
  searchResults.replaceChildren(batch);
}
function selectSearchFilter(filter){
  if(!navigation.searching||!navigation.resultsShown||!['all','short','long'].includes(filter))return;
  if(searchDurationFilter!==filter){
    searchDurationFilter=filter;
    searchFilterMenu.querySelectorAll('[data-search-filter]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.searchFilter===filter)));
    renderSearchVideos(searchState.submittedSearchQuery);
    searchResults.scrollTop=0;searchState.searchBrowseScroll=0;resetSearchNavigation();
  }
  setSearchFiltersOpen(false);
  notificationButton.focus({preventScroll:true});
}


// Добавляет следующую порцию роликов выбранной категории.

// Подключается из app.js в исходном порядке инициализации.
// Тот же порог, коэффициент и направление, что у главной ленты.
function rebaseSearchNavigation(){searchNavigation.rebase(searchResults.scrollTop);}
function resetSearchNavigation(){searchNavigation.reset(searchResults.scrollTop);}
function initSearchInput() {
  searchResults.addEventListener('scroll',updateSearchNavigation,{passive:true});
  searchFilterMenu.addEventListener('click',event=>{const filter=event.target.closest('[data-search-filter]')?.dataset.searchFilter;if(filter)selectSearchFilter(filter);});
  screen.addEventListener('pointerdown',event=>{
    if(layoutState.searchFiltersOpen&&!searchFilterMenu.contains(event.target)&&!notificationButton.contains(event.target))setSearchFiltersOpen(false);
  },true);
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
    if (!searchState.searchKeyboardOpen || !navigation.searching || navigation.resultsShown) return;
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
    if (!navigation.searching || navigation.resultsShown || searchState.searchMorphFrame || searchState.searchMorphDrag ||
        !event.isPrimary || event.button !== 0) return;
    searchState.suppressSearchMorphClick = false;
    searchState.searchMorphDrag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      scroll: searchSuggestions.scrollTop, mode: '', start: performance.now(),
      keyboardStart: searchState.searchKeyboardProgress };
  });
  searchLayer.addEventListener('pointermove', event => {
    const state = searchState.searchMorphDrag;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x, dy = event.clientY - state.y;
    if (!state.mode) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) { releaseSearchMorphDrag(); return; }
      if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx)) return;
      state.mode = dy > 0 && state.scroll <= 1 ? 'dismiss' : 'scroll';
      searchState.suppressSearchMorphClick = true;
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
    const state = searchState.searchMorphDrag;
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
    if (searchState.searchMorphDrag && !searchState.searchMorphDrag.mode) releaseSearchMorphDrag();
  });
  searchLayer.addEventListener('click', event => {
    if (searchState.suppressSearchMorphClick && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      searchState.suppressSearchMorphClick = false;
    }
  }, true);
  window.addEventListener('blur', cancelSearchMorphDrag);


}


function updateSearchNavigation(){return updateSearchNavigationForList({navigation,searchResults,searchNavigation,closingNotifications:isClosingNotifications()});}
  return Object.freeze({renderSuggestions, showSuggestions, submitSearch, cancelSearchEditing, hideSearchKeyboard, reopenSearchKeyboard, renderSearchKeyboard, cancelSearchMorphDrag, syncSearchSurfaces, setSearchFiltersOpen, renderSearchVideos, selectSearchFilter, rebaseSearchNavigation, resetSearchNavigation, initSearchInput, initSearchKeyboardAndSwipe, initSearchSwipeCleanup, updateSearchNavigation});
}

export function filterSearchSamples(samples,filter){
  return samples.map((sample,index)=>({sample,index})).filter(({sample})=>{
    const seconds=String(sample.duration).split(':').reduce((total,part)=>total*60+Number(part),0);
    return filter==='all'||(filter==='short'?seconds<1200:seconds>=1200);
  });
}

export function updateSearchNavigationForList({navigation,searchResults,searchNavigation,closingNotifications}){
  const enabled=navigation.searching&&navigation.resultsShown&&!navigation.snapshot().modal&&!closingNotifications;
  searchNavigation.update(searchResults.scrollTop,enabled);
}
