// Жизненный цикл модального маршрута. Фон сохраняет состояние.
function lockWatchSource(){
  videoUnderlying=Array.from(screen.children).filter(el=>el!==videoModal&&!el.matches('.system-home-indicator')).map(el=>[el,el.inert]);
  videoUnderlying.forEach(([el])=>{el.inert=true;});
}
function unlockWatchSource(){videoUnderlying.forEach(([el,inert])=>{el.inert=inert;});videoUnderlying=[];}
function finishWatchOpen(){
  resetWatchVisuals();watchProgress=1;navigation.setModalPhase('open');renderScreenState();
  screen.classList.remove('is-video-motion');videoModal.focus({preventScroll:true});
  if(videoCloseRequested){videoCloseRequested=false;closeVideo();}
}
function presentWatchSheet(zoomSource=null){
  lockWatchSource();navigation.presentModal('video');renderScreenState();
  videoModal.inert=false;videoModal.setAttribute('aria-hidden','false');
  screen.classList.add('is-video-motion');
  watchProgress=0;
  if(!startWatchZoom(zoomSource)){paintWatchSheet(0);animateWatch(paintWatchSheet,1,VIDEO_SHEET_MS,finishWatchOpen);}
}
function openVideo(video,origin){
  if(navigation.snapshot().modal||closingNotifications)return;
  finishSearchResultZoom();
  if(searchMorphFrame&&searchMorphTarget===0){cancelAnimationFrame(searchMorphFrame);finishSearchMorph(0);}
  setSearchFiltersOpen(false);
  finishShortsToolbarTransition();finishShortsSplit();finishShortsNavReveal();cancelCategorySwipe();cancelGesture();cancelTabGesture();
  playbackCoordinator.requestPip(false);syncMediaPresentation();resetWatchVisuals();videoOrigin=origin;
  setExpanded(false,false);
  watchBarProfile=null;
  const zoomSource=measureWatchZoom(origin);
  mediaSession.load(video);renderWatchContent(mediaSession.snapshot().video);presentWatchSheet(zoomSource);
}
function minimizeVideoPip(dockX=1){
  if(!navigation.videoOpen||navigation.videoClosing||navigation.videoOpening)return;
  preparePipFlight();
  const progress=watchMode==='pip'?watchProgress:1,current=pipCurrentRect||pipFlightSource;
  videoPip.classList.remove('is-snapping');pipPosition={x:dockX===0?0:1,y:1};
  const base=pipFlightGeometry(pipFlightSource,pipRect(),progress,{x:0,y:0});
  pipFlightOffset={x:current.x-base.x,y:current.y-base.y};
  releaseVideoDrag();navigation.setModalPhase('closing');renderScreenState();
  screen.classList.add('is-video-motion');videoModal.inert=true;videoModal.setAttribute('aria-hidden','true');
  paintWatchPip(progress);animateWatchPip(0,finishWatchClose);
}
function finishWatchClose(){
  navigation.dismissModal();screen.classList.remove('is-video-motion');
  resetWatchVisuals();unlockWatchSource();
  playbackCoordinator.requestPip(true);renderScreenState();
  if(!videoPip.hidden&&!videoPip.inert)videoPipExpand.focus({preventScroll:true});
  else tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
}
function closeVideo(){
  if(!navigation.videoOpen||navigation.videoClosing)return;
  if(navigation.videoOpening){videoCloseRequested=true;return;}
  minimizeVideoPip();
}
function expandVideoPip(){
  if(videoPip.hidden||videoPip.inert||navigation.snapshot().modal||closingNotifications||!mediaSession.snapshot().video)return;
  finishSearchResultZoom();
  if(navigation.searching&&!navigation.resultsShown&&searchKeyboardOpen){
    searchKeyboardOpen=false;searchInput.blur();cancelAnimationFrame(searchMorphFrame);
    searchMorphTarget=1;searchKeyboardTarget=0;paintSearchMorph(1,0);finishSearchMorph(1,0);
  }else if(searchMorphFrame&&searchMorphTarget===0){cancelAnimationFrame(searchMorphFrame);finishSearchMorph(0,0);}
  finishShortsToolbarTransition();finishShortsSplit();finishShortsNavReveal();cancelCategorySwipe();cancelGesture();cancelTabGesture();
  resetWatchVisuals();watchBarProfile=null;
  // Геометрия PiP и нижнего бара должна быть снята до скрытия PiP
  // и до смены модального маршрута. Медиасессия не загружается повторно.
  const zoomSource=measurePipWatchZoom();
  videoPip.classList.remove('is-snapping');
  playbackCoordinator.requestPip(false);presentWatchSheet(zoomSource);
}
