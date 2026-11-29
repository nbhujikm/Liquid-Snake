// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createWatchModalController({VIDEO_SHEET_MS, animateWatch, animateWatchPip, cancelAnimationFrame, cancelCategorySwipe, cancelGesture, cancelTabGesture, finishSearchMorph, isClosingNotifications, lockBackgroundLayers, measurePipWatchZoom, measureWatchZoom, mediaSession, navigation, paintSearchMorph, paintWatchPip, paintWatchSheet, pipFlightGeometry, pipRect, playbackCoordinator, preparePipFlight, releaseVideoDrag, renderScreenState, renderWatchContent, resetWatchVisuals, restoreBackgroundLayers, screen, searchInput, searchState, setExpanded, setSearchFiltersOpen, setSurfaceAccessible, settleControlTransitions, startWatchZoom, syncMediaPresentation, tabBar, videoModal, videoPip, videoPipExpand, watchState}){
// SCENARIO_BEGIN
// Жизненный цикл модального маршрута. Фон сохраняет состояние.
function lockWatchSource(){
  watchState.videoUnderlying=lockBackgroundLayers(screen,videoModal);
}
function unlockWatchSource(){restoreBackgroundLayers(watchState.videoUnderlying);watchState.videoUnderlying=[];}
function finishWatchOpen(){
  resetWatchVisuals();watchState.watchProgress=1;navigation.setModalPhase('open');renderScreenState();
  screen.classList.remove('is-video-motion');videoModal.focus({preventScroll:true});
  if(watchState.videoCloseRequested){watchState.videoCloseRequested=false;closeVideo();}
}
function presentWatchSheet(zoomSource=null){
  lockWatchSource();navigation.presentModal('video');renderScreenState();
  videoModal.inert=false;videoModal.setAttribute('aria-hidden','false');
  screen.classList.add('is-video-motion');
  watchState.watchProgress=0;
  if(!startWatchZoom(zoomSource)){paintWatchSheet(0);animateWatch(paintWatchSheet,1,VIDEO_SHEET_MS,finishWatchOpen);}
}
function openVideo(video,origin){
  if(navigation.snapshot().modal||isClosingNotifications())return;
  if(searchState.searchMorphFrame&&searchState.searchMorphTarget===0){cancelAnimationFrame(searchState.searchMorphFrame);finishSearchMorph(0);}
  setSearchFiltersOpen(false);
  settleControlTransitions();cancelCategorySwipe();cancelGesture();cancelTabGesture();
  playbackCoordinator.requestPip(false);syncMediaPresentation();resetWatchVisuals();watchState.videoOrigin=origin;
  setExpanded(false,false);
  watchState.watchBarProfile=null;
  const zoomSource=measureWatchZoom(origin);
  mediaSession.load(video);renderWatchContent(mediaSession.snapshot().video);presentWatchSheet(zoomSource);
}
function minimizeVideoPip(dockX=1){
  if(!navigation.videoOpen||navigation.videoClosing||navigation.videoOpening)return;
  preparePipFlight();
  const progress=watchState.watchMode==='pip'?watchState.watchProgress:1,current=watchState.pipCurrentRect||watchState.pipFlightSource;
  videoPip.classList.remove('is-snapping');watchState.pipPosition={x:dockX===0?0:1,y:1};
  const base=pipFlightGeometry(watchState.pipFlightSource,pipRect(),progress,{x:0,y:0});
  watchState.pipFlightOffset={x:current.x-base.x,y:current.y-base.y};
  releaseVideoDrag();navigation.setModalPhase('closing');renderScreenState();
  screen.classList.add('is-video-motion');setSurfaceAccessible(videoModal,false);
  paintWatchPip(progress);animateWatchPip(0,finishWatchClose);
}
function finishWatchClose(){
  if(!navigation.videoClosing)return;
  navigation.dismissModal();screen.classList.remove('is-video-motion');
  resetWatchVisuals();unlockWatchSource();
  playbackCoordinator.requestPip(true);renderScreenState();
  if(!videoPip.hidden&&!videoPip.inert)videoPipExpand.focus({preventScroll:true});
  else tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
}
function closeVideo(){
  if(!navigation.videoOpen||navigation.videoClosing)return;
  if(navigation.videoOpening){watchState.videoCloseRequested=true;return;}
  minimizeVideoPip();
}
function expandVideoPip(){
  if(videoPip.hidden||videoPip.inert||navigation.snapshot().modal||isClosingNotifications()||!mediaSession.snapshot().video)return;
  if(navigation.searching&&!navigation.resultsShown&&searchState.searchKeyboardOpen){
    searchState.searchKeyboardOpen=false;searchInput.blur();cancelAnimationFrame(searchState.searchMorphFrame);
    searchState.searchMorphTarget=1;searchState.searchKeyboardTarget=0;paintSearchMorph(1,0);finishSearchMorph(1,0);
  }else if(searchState.searchMorphFrame&&searchState.searchMorphTarget===0){cancelAnimationFrame(searchState.searchMorphFrame);finishSearchMorph(0,0);}
  settleControlTransitions();cancelCategorySwipe();cancelGesture();cancelTabGesture();
  resetWatchVisuals();watchState.watchBarProfile=null;
  // Геометрия PiP и нижнего бара должна быть снята до скрытия PiP
  // и до смены модального маршрута. Медиасессия не загружается повторно.
  const zoomSource=measurePipWatchZoom();
  videoPip.classList.remove('is-snapping');
  playbackCoordinator.requestPip(false);presentWatchSheet(zoomSource);
}
// SCENARIO_END
  return Object.freeze({lockWatchSource, unlockWatchSource, finishWatchOpen, presentWatchSheet, openVideo, minimizeVideoPip, finishWatchClose, closeVideo, expandVideoPip});
}
