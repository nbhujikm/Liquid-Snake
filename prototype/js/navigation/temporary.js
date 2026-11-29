// Включает или выключает поиск и запускает переход верхних капсул.
function setSearching(active) {
  if (closingNotifications || navigation.searching === active) return;
  finishShortsSplit();
  finishShortsNavReveal();
  const before = captureToolbar();
  cancelGesture();
  setExpanded(false, false);
  if (active) {
    searchOriginTab = Array.from(tabButtons).find(tab => tab.getAttribute('aria-current') === 'page') || null;
    if (screen.classList.contains('is-shorts')) {
      resetShortsFeedGesture();
      stopShortsSeek();
    }
  }
  if(active)navigation.beginSearch();else navigation.endSearch();
  searchKeyboardOpen = active;
  // Поиск временно выделяет пятую вкладку, не меняя корневую страницу.
  renderScreenState();
  if (active) {
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
    searchTab.setAttribute('aria-current','page');
    syncShortsSearchAccess(true);
    showSuggestions();
  } else {
    restoreSearchOrigin();
    navigation.setSearchStage('suggestions');
    submittedSearchQuery = '';
    searchEditOrigin = null;
    screen.classList.remove('is-editing-search-results');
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


