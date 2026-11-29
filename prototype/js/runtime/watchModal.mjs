// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createWatchModalController({cancelCategorySwipe, cancelGesture, cancelTabGesture, finishSearchMorph, lockBackgroundLayers, mediaSession, navigation, playbackCoordinator, releaseVideoDrag, renderScreenState, renderWatchContent, restoreBackgroundLayers, screen, searchInput, searchState, setExpanded, setSearchFiltersOpen, setSurfaceAccessible, syncMediaPresentation, tabBar, videoModal, videoPip, videoPipExpand, watchState}){
// SCENARIO_BEGIN
// Жизненный цикл модального маршрута. Фон сохраняет состояние.
function lockWatchSource(){
  watchState.videoUnderlying=lockBackgroundLayers(screen,videoModal);
}
function unlockWatchSource(){restoreBackgroundLayers(watchState.videoUnderlying);watchState.videoUnderlying=[];}
function finishWatchOpen(){
  navigation.setModalPhase('open');
  renderScreenState();
  videoModal.focus({preventScroll:true});
}
function presentWatchSheet(){
  lockWatchSource();
  navigation.presentModal('video');
  videoModal.inert=false;
  videoModal.setAttribute('aria-hidden','false');
  finishWatchOpen();
}
function openVideo(video,origin){
  if(navigation.snapshot().modal)return;
  setSearchFiltersOpen(false);
  cancelCategorySwipe();cancelGesture();cancelTabGesture();
  playbackCoordinator.requestPip(false);syncMediaPresentation();watchState.videoOrigin=origin;
  setExpanded(false,false);
  mediaSession.load(video);renderWatchContent(mediaSession.snapshot().video);presentWatchSheet();
}
function minimizeVideoPip(dockX=1){
  if(!navigation.videoOpen||navigation.videoClosing||navigation.videoOpening)return;
  watchState.pipPosition={x:dockX===0?0:1,y:1};
  releaseVideoDrag();
  navigation.setModalPhase('closing');
  setSurfaceAccessible(videoModal,false);
  finishWatchClose();
}
function finishWatchClose(){
  if(!navigation.videoClosing)return;
  navigation.dismissModal();
  unlockWatchSource();
  playbackCoordinator.requestPip(true);renderScreenState();
  if(!videoPip.hidden&&!videoPip.inert)videoPipExpand.focus({preventScroll:true});
  else tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
}
function closeVideo(){
  if(!navigation.videoOpen||navigation.videoClosing)return;
  minimizeVideoPip();
}
function expandVideoPip(){
  if(videoPip.hidden||videoPip.inert||navigation.snapshot().modal||!mediaSession.snapshot().video)return;
  if(navigation.searching&&!navigation.resultsShown&&searchState.searchKeyboardOpen){
    searchState.searchKeyboardOpen=false;
    searchInput.blur();
    finishSearchMorph(1,0);
  }
  cancelCategorySwipe();cancelGesture();cancelTabGesture();
  playbackCoordinator.requestPip(false);
  presentWatchSheet();
}
// SCENARIO_END
  return Object.freeze({lockWatchSource, unlockWatchSource, finishWatchOpen, presentWatchSheet, openVideo, minimizeVideoPip, finishWatchClose, closeVideo, expandVideoPip});
}
