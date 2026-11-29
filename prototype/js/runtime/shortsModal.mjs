// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createShortsModalController({cancelCategorySwipe, cancelGesture, cancelTabGesture, changeShortsClip, layerController, searchState, searchResults, lockBackgroundLayers, navigation, paintShortsFeed, paintShortsProgress, releaseSurfaceFocus, renderScreenState, resetShortsFeedGesture, restoreBackgroundLayers, screen, setExpanded, setShortsMode, shortsFormatOrder, shortsModal, shortsPlayer, shortsState, stopShortsSeek, syncPages, tabBar, tabButtons}){
// SCENARIO_BEGIN
// Модальное представление использует тот же DOM Shorts и те же обработчики.
// Корневой маршрут, состояние прокрутки и обычная медиасессия не заменяются.
let shortsModalRun=null;
function mountSharedShorts(){
  layerController.mountShorts();
}
function unmountSharedShorts(){
  layerController.restoreShorts();
}
function openShortsModal(index,card){
  if(shortsModalRun||navigation.snapshot().modal||navigation.notificationsOpen||(navigation.searching&&!navigation.resultsShown)||(!navigation.searching&&navigation.root!=='home'))return;
  if(!Number.isInteger(index)||index<0||index>=shortsFormatOrder.length)return;
  const preview=card.querySelector('.feed-shorts-preview');if(!preview)return;
  cancelCategorySwipe();cancelGesture();cancelTabGesture();
  setExpanded(false,false);
  if(navigation.searching&&searchState&&searchResults)searchState.searchBrowseScroll=searchResults.scrollTop;
  const run={card,
    rootClip:shortsState.shortsClipIndex,rootElapsed:shortsState.shortsElapsed,selection:tabBar.querySelector('[aria-current="page"]'),
    background:[]};
  shortsModalRun=run;
  run.background=lockBackgroundLayers(screen,shortsModal);
  // Общий плеер переезжает в активный модальный контейнер и не является фоном.
  run.background=run.background.filter(([el])=>el!==shortsPlayer);
  shortsModal.hidden=false;shortsModal.inert=false;shortsModal.setAttribute('aria-hidden','false');
  mountSharedShorts();
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
  Array.from(tabButtons).find(tab=>tab.dataset.tab===navigation.root).setAttribute('aria-current','page');
  navigation.presentModal('shorts');
  // Общая лента начинает именно с выбранной карточки.
  changeShortsClip(index-shortsState.shortsClipIndex);
  paintShortsFeed();
  setShortsMode(true,false);
  navigation.setModalPhase('open');
  renderScreenState();
  shortsPlayer.focus({preventScroll:true});
}
function closeShortsModal(afterClose=null,{direct=false,preserveClip=false}={}){
  const run=shortsModalRun;if(!run||!navigation.shortsModal)return;
  cancelTabGesture();resetShortsFeedGesture();stopShortsSeek();
  releaseSurfaceFocus(shortsModal);
  shortsModal.inert=true;
  unmountSharedShorts();
  shortsModal.hidden=true;
  shortsModal.setAttribute('aria-hidden','true');
  if(!preserveClip){
    changeShortsClip(run.rootClip-shortsState.shortsClipIndex,{collapseNavigation:false});
    shortsState.shortsElapsed=run.rootElapsed;
    paintShortsProgress();
  }
  restoreBackgroundLayers(run.background);
  shortsModalRun=null;
  navigation.dismissModal({restoreSearch:!direct});
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
  if(direct){
    Array.from(tabButtons).find(tab=>tab.dataset.tab===navigation.root)?.setAttribute('aria-current','page');
    afterClose?.();
    return;
  }
  run.selection?.setAttribute('aria-current','page');
  setShortsMode(navigation.root==='shorts',true);
  syncPages();
  if(afterClose)afterClose();else run.card.focus({preventScroll:true});
}
// SCENARIO_END
  return Object.freeze({openShortsModal, closeShortsModal});
}
