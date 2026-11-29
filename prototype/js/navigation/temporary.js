// Временное редактирование поверх исходного раздела; отправка запроса
// создаёт иерархический маршрут search-results. Крестик закрывает весь поиск.
function setSearching(active){
  if(closingNotifications||navigation.notificationsOpen||navigation.videoOpen||navigation.videoClosing||navigation.searching===active)return;
  finishShortsSplit();finishShortsNavReveal();finishSearchToolbarMerge();
  cancelGesture();setExpanded(false,false);
  const before=captureToolbar(),pair=active?captureSearchToolbarPair():null;
  const fieldBefore=!active?controlRect(searchPanel):null;
  if(active){
    if(navigation.root==='shorts'){resetShortsFeedGesture();stopShortsSeek();}
    navigation.beginSearch();searchKeyboardOpen=true;searchEditOrigin=null;searchInput.value='';
  }else{
    searchKeyboardOpen=false;searchEditOrigin=null;searchInput.blur();navigation.endSearch();
    searchInput.value='';screen.classList.remove('is-editing-search-results');
  }
  syncPages();
  const animating=animateSearchTransition(before,active,pair,fieldBefore);
  if(active){renderSuggestions();if(!animating)searchInput.focus({preventScroll:true});}
  else searchButton.focus({preventScroll:true});
}
