// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createWatchTransitionsController({VIDEO_PIP_MS, bottomNavigation, cancelAnimationFrame, cloneControlVisual, controlEase, controlRect, createLayerZoom, finishWatchOpen, getComputedStyle, isClosingNotifications, layoutVideoPip, navigation, notificationButton, picker, pipFlightGeometry, pipRect, reduceMotion, runControlFrames, screen, searchPanel, tabBar, videoDetails, videoModal, videoPip, videoPlayer, videoPreview, watchBarGeometry, watchBarTiming, watchFlightEase, watchReturnBarGeometry, watchState, window}){
// SCENARIO_BEGIN
// Межслойный переход из исходного превью и нижнего бара в модальное окно.
let watchZoom=null,watchReturnZoom=null;
function measureVisibleWatchBar(){
  const style=getComputedStyle(bottomNavigation),barStyle=getComputedStyle(tabBar),r=controlRect(tabBar);
  return (!navigation.searching||navigation.resultsShown)&&!navigation.notificationsOpen&&!isClosingNotifications()&&
    !bottomNavigation.hidden&&style.display!=='none'&&style.visibility!=='hidden'&&
    barStyle.visibility!=='hidden'&&r.width&&r.height?r:null;
}
function measureWatchZoom(origin){
  return measureWatchZoomSource(origin?.querySelector('.home-thumbnail'));
}
function measurePipWatchZoom(){
  // Снимаем текущий видимый прямоугольник, а не расчётную позицию дока:
  // даже если магнитное закрепление ещё не закончилось.
  return measureWatchZoomSource(videoPip,true);
}
function measureWatchZoomSource(thumb,fromPip=false){
  if(!thumb||thumb.hidden||!thumb.getClientRects().length)return null;
  const rect=screen.getBoundingClientRect(),box=thumb.getBoundingClientRect(),w=screen.clientWidth,h=screen.clientHeight;
  if(!box.width||!box.height)return null;
  const buttons=navigation.searching?[searchPanel,notificationButton]:[picker,notificationButton];
  let escapeY=box.top-rect.top,underToolbar=false;
  const visible=buttons.filter(button=>{
    const style=getComputedStyle(button),r=button.getBoundingClientRect();
    return !button.hidden&&style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)!==0&&r.width&&r.height;
  }).map(button=>button.getBoundingClientRect());
  for(const b of visible)if(box.left<b.right&&box.right>b.left&&box.top<b.bottom&&box.bottom>b.top){
    underToolbar=true;escapeY=Math.max(escapeY,b.bottom-rect.top+4);
  }
  if(underToolbar)for(const b of visible)if(box.left<b.right&&box.right>b.left)escapeY=Math.max(escapeY,b.bottom-rect.top+4);
  const bar=measureVisibleWatchBar();
  const g={x:box.left-rect.left,y:box.top-rect.top,width:box.width,height:box.height,w,h,safe:w*59/420,escapeY,underToolbar,bar};
  g.timing=watchBarTiming(g);
  return {g,thumb,fromPip,sourceVisibility:thumb.style.visibility,barCopy:bar?cloneControlVisual(tabBar):null};
}
function disposeWatchZoom(){
  const run=watchZoom;watchZoom=null;
  if(!run)return;
  run.zoom?.dispose();run.player.remove();run.thumb.style.visibility=run.sourceVisibility;
  screen.classList.remove('is-watch-zoom');
  videoModal.style.removeProperty('--watch-dim');videoModal.style.removeProperty('--watch-blur');
}
function prepareWatchZoom(source){
  if(!source?.g.bar)return false;
  const player=cloneControlVisual(videoPlayer);player.classList.add('watch-zoom-player');
  videoModal.append(player);
  const zoom=createLayerZoom({source:bottomNavigation,destination:videoDetails,host:videoModal,sourceCopy:source.barCopy});
  // The proxy copies scroll content only, never the live navigation or player.
  const run={...source,player,zoom,scrollTop:videoDetails.scrollTop};watchZoom=run;
  if(run.fromPip){
    const close=videoPip.querySelector('.video-pip-close');
    if(close){run.closeCopy=cloneControlVisual(close);player.querySelector('.video-player-preview').append(run.closeCopy);}
  }
  run.thumb.style.visibility='hidden';
  screen.classList.add('is-watch-zoom');
  paintWatchZoom(0);
  return true;
}
function paintWatchZoom(progress){
  const run=watchZoom;if(!run)return;
  watchState.watchMode='zoom';watchState.watchProgress=Math.max(0,Math.min(1,progress));
  const g=run.g,morph=watchBarGeometry(g,watchState.watchProgress*g.timing.total,g.timing),r=morph.player;
  Object.assign(run.player.style,{left:r.x+'px',top:(r.y-r.safe)+'px',width:r.width+'px',paddingTop:r.safe+'px'});
  const preview=run.player.querySelector('.video-player-preview');
  preview.style.height=r.height+'px';
  if(run.fromPip){
    // Размер и скругление совпадают с PiP в начальном кадре и с
    // полноразмерным плеером в конечном. Используем фактический ход полёта.
    const flight=Math.max(0,Math.min(1,(r.width-g.width)/Math.max(1,g.w-g.width)));
    run.player.style.borderRadius=(12*(1-flight))+'px';
    paintWatchPreviewChrome(preview,flight);
    if(run.closeCopy)run.closeCopy.style.opacity=String(1-Math.min(1,flight*3));
  }
  // Пока превью перекрывает исходный бар, настоящий бар остаётся видимым.
  // В момент начала морфинга передаём его изображение независимой оболочке.
  run.zoom.shell.style.visibility=morph.active?'visible':'hidden';
  if(morph.active)run.zoom.paint(morph,{
    sourceHeight:g.bar.height,sourceOpacity:Math.max(0,1-morph.p*3.5),
    contentOpacity:Math.max(0,Math.min(1,(morph.p-.18)/.65)),
    shadow:'0 4px 16px rgba(0,0,0,'+(.12*(1-morph.p))+')'
  });
  if(run.fromPip)run.zoom.content.scrollTop=run.scrollTop;
  const p=watchFlightEase(watchState.watchProgress,.56);
  videoModal.style.setProperty('--watch-dim',String(.42*p));
  videoModal.style.setProperty('--watch-blur',(18*p)+'px');
  // В старой геометрии превью уходило вниз из-под верхних кнопок,
  // прежде чем подниматься к верхней безопасной зоне.
  run.player.style.zIndex=r.under?'0':'3';
}
// Точная прежняя временная шкала: исходные кривые уже встроены в геометрию.
function startWatchZoom(source){
  if(reduceMotion.matches||!prepareWatchZoom(source))return false;
  const timing=source.g.timing;
  watchState.watchBarProfile={start:Math.min(.999,timing.start/timing.total),bias:timing.bias};
  animateWatch(paintWatchZoom,1,timing.total,finishWatchOpen,t=>t);
  return true;
}

// Обратный Zoom использует тот же временный объект, что и открытие.
// Окно остаётся в modal, настоящий бар — в control-layer.
function measureWatchReturnPanel(){
  const root=screen.getBoundingClientRect(),r=videoDetails.getBoundingClientRect();
  return {x:r.left-root.left,y:r.top-root.top,width:r.width,height:r.height};
}
function prepareWatchReturnZoom(){
  if(watchReturnZoom)return;
  const bar=measureVisibleWatchBar();
  if(!bar)return;
  const panel=measureWatchReturnPanel();
  if(!panel.width||!panel.height)return;
  const scrollTop=videoDetails.scrollTop;
  const zoom=createLayerZoom({source:bottomNavigation,destination:videoDetails,host:videoModal,sourceCopy:cloneControlVisual(tabBar)});
  watchReturnZoom={bar,panel,zoom,scrollTop};
  screen.classList.add('is-watch-return-zoom');
}
function disposeWatchReturnZoom(){
  const run=watchReturnZoom;watchReturnZoom=null;
  run?.zoom.dispose();
  screen.classList.remove('is-watch-return-zoom');
  videoModal.style.removeProperty('--watch-dim');
  videoModal.style.removeProperty('--watch-blur');
}
function paintWatchReturnZoom(player,progress){
  const run=watchReturnZoom;if(!run)return false;
  const r=watchReturnBarGeometry(run,player,progress,watchState.watchBarProfile);
  run.zoom.paint(r,{
    sourceHeight:run.bar.height,
    sourceOpacity:Math.max(0,1-r.p*3.5),
    contentOpacity:Math.max(0,Math.min(1,(r.p-.18)/.65)),
    shadow:'0 4px 16px rgba(0,0,0,'+(.12*(1-r.p))+')'
  });
  run.zoom.content.scrollTop=run.scrollTop;
  const p=watchFlightEase(progress,.56);
  videoModal.style.setProperty('--watch-dim',String(.42*p));
  videoModal.style.setProperty('--watch-blur',(18*p)+'px');
  return true;
}

// Независимый модальный переход и визуальная передача видео в мини-плеер.
function resetWatchVisuals(){
  disposeWatchZoom();
  disposeWatchReturnZoom();
  screen.classList.remove('is-watch-pip-flight','is-video-dragging');
  videoModal.style.removeProperty('transform');
  videoModal.style.removeProperty('--watch-panel-y');
  videoModal.style.removeProperty('--watch-panel-opacity');
  watchState.pipFlightVisual?.remove();watchState.pipFlightVisual=null;watchState.pipFlightSource=null;watchState.pipCurrentRect=null;
  watchState.pipFlightOffset={x:0,y:0};watchState.watchMode='';
}
function paintWatchSheet(progress){
  watchState.watchMode='sheet';watchState.watchProgress=Math.max(0,Math.min(1,progress));
  videoModal.style.transform='translateY('+((1-watchState.watchProgress)*100)+'%)';
}
function animateWatch(paint,target,duration,finish,easing=controlEase){
  cancelAnimationFrame(watchState.videoFrame);watchState.videoMotionRunning=true;
  const from=watchState.watchProgress;
  if(Math.abs(target-from)<.001){paint(target);watchState.videoFrame=0;watchState.videoMotionRunning=false;finish();return;}
  runControlFrames({duration:Math.max(80,duration*Math.abs(target-from)),easing,
    paint:t=>paint(from+(target-from)*t),onFrame:id=>{watchState.videoFrame=id;},
    finish:()=>{watchState.videoMotionRunning=false;finish();}});
}
function measureWatchPreview(){
  const r=videoPreview.getBoundingClientRect(),root=screen.getBoundingClientRect();
  return {x:r.left-root.left,y:r.top-root.top,width:r.width,height:r.height};
}
function preparePipFlight(){
  if(watchState.pipFlightVisual)return;
  watchState.pipFlightSource=measureWatchPreview();
  // Измерение до изменения CSS окна — точное исходное положение контекста.
  prepareWatchReturnZoom();
  watchState.pipFlightVisual=cloneControlVisual(videoPreview);
  watchState.pipFlightVisual.classList.add('watch-flight-preview');
  videoModal.append(watchState.pipFlightVisual);screen.classList.add('is-watch-pip-flight');
}
// Общая геометрия значка и длительности для сворачивания и раскрытия PiP.
function paintWatchPreviewChrome(preview,p){
  const q=1-p,w=screen.clientWidth,icon=preview.querySelector('svg');
  icon.style.width=icon.style.height=(w*.13*p+w*.052*q)+'px';
  Object.assign(preview.querySelector('.video-player-duration').style,{right:(4+4*p)+'px',bottom:(4+4*p)+'px',
    borderRadius:(3+2*p)+'px',padding:(2+p)+'px '+(3+3*p)+'px',
    fontSize:(Math.max(7,Math.min(9,w*.019))*q+Math.max(9,Math.min(12,w*.028))*p)+'px',lineHeight:String(1+.4*p)});
}
function paintWatchPip(progress,point=null){
  preparePipFlight();watchState.watchMode='pip';watchState.watchProgress=Math.max(0,Math.min(1,progress));
  const r=pipFlightGeometry(watchState.pipFlightSource,pipRect(),watchState.watchProgress,watchState.pipFlightOffset,point,{width:screen.clientWidth,height:screen.clientHeight});
  watchState.pipFlightOffset=r.offset;watchState.pipCurrentRect=r;
  Object.assign(watchState.pipFlightVisual.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',
    borderRadius:(12*r.q)+'px',boxShadow:'0 4px 16px rgba(0,0,0,'+(.16*r.q)+')'});
  paintWatchPreviewChrome(watchState.pipFlightVisual,r.p);
  // Без видимого бара сохраняется резервный вертикальный переход.
  if(!paintWatchReturnZoom(r,watchState.watchProgress)){
    videoModal.style.setProperty('--watch-panel-y',(r.q*screen.clientHeight)+'px');
    videoModal.style.setProperty('--watch-panel-opacity',String(Math.max(0,1-r.q*1.45)));
  }
}
function animateWatchPip(target,finish){
  const offset={...watchState.pipFlightOffset},from=watchState.watchProgress;
  animateWatch(p=>{const fraction=Math.abs(target-from)<.001?1:Math.max(0,Math.min(1,(p-from)/(target-from)));
    watchState.pipFlightOffset={x:offset.x*(1-fraction),y:offset.y*(1-fraction)};paintWatchPip(p);},target,VIDEO_PIP_MS,finish);
}
function initVideoResize(){
  window.addEventListener('resize',()=>{layoutVideoPip();
    if(watchState.watchMode==='zoom'){
      // При смене размеров завершаем старую геометрию атомарно.
      cancelAnimationFrame(watchState.videoFrame);watchState.videoFrame=0;watchState.videoMotionRunning=false;finishWatchOpen();
    }else if(watchState.watchMode==='sheet')paintWatchSheet(watchState.watchProgress);
    else if(watchState.watchMode==='pip'){
      watchState.pipFlightSource=measureWatchPreview();
      if(watchReturnZoom){
        // Реальный бар скрыт, но остаётся в раскладке и измеряется без копии.
        const bar=controlRect(tabBar),panel=measureWatchReturnPanel();
        if(bar.width&&bar.height&&panel.width&&panel.height){watchReturnZoom.bar=bar;watchReturnZoom.panel=panel;}
      }
      paintWatchPip(watchState.watchProgress);
    }
  });
}
// SCENARIO_END
  return Object.freeze({measureVisibleWatchBar, measureWatchZoom, measurePipWatchZoom, measureWatchZoomSource, disposeWatchZoom, prepareWatchZoom, paintWatchZoom, startWatchZoom, measureWatchReturnPanel, prepareWatchReturnZoom, disposeWatchReturnZoom, paintWatchReturnZoom, resetWatchVisuals, paintWatchSheet, animateWatch, measureWatchPreview, preparePipFlight, paintWatchPreviewChrome, paintWatchPip, animateWatchPip, initVideoResize});
}
