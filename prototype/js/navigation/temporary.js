// Поиск — временный маршрут. Первый вход всегда открывает сохранённую выдачу
// (в том числе пустую), повторная активация переводит её в редактирование.
function setSearching(active,{animate=true}={}) {
  if (navigation.videoOpen || navigation.videoClosing || closingNotifications || navigation.searching === active) return;
  finishShortsToolbarTransition();finishShortsSplit();finishShortsNavReveal();
  finishSearchResultZoom();
  const before=captureToolbar();
  cancelGesture();setExpanded(false,false);
  setSearchFiltersOpen(false);
  const zoom=animate&&(active||navigation.resultsShown)?prepareSearchResultZoom(active):null;
  if (active) {
    searchOriginTab=Array.from(tabButtons).find(tab=>tab.getAttribute('aria-current')==='page')||null;
    if(screen.classList.contains('is-shorts')){resetShortsFeedGesture();stopShortsSeek();}
    navigation.beginSearch();
    searchKeyboardOpen=false;
    searchEditOrigin=null;
    searchInput.value=submittedSearchQuery;
    searchInput.blur();
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
    searchTab.setAttribute('aria-current','page');
    syncShortsSearchAccess(true);
  } else {
    // Не сохраняем черновик как отправленный запрос.
    searchBrowseScroll=searchEditOrigin?searchEditOrigin.scrollTop:searchResults.scrollTop;
    searchKeyboardOpen=false;
    searchEditOrigin=null;
    searchInput.blur();
    searchInput.value=submittedSearchQuery;
    navigation.endSearch();
    restoreSearchOrigin();
    screen.classList.remove('is-editing-search-results');
  }
  syncPages();
  animateSearchTransition(before,active);
  if(active){searchResults.scrollTop=searchBrowseScroll;rebaseSearchNavigation();searchTab.focus({preventScroll:true});}
  else tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
  startSearchResultZoom(zoom);
}
