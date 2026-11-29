// Межслойный переход из исходного превью и нижнего бара в модальное окно.
let watchZoom=null;
function measureWatchZoom(origin){
  const thumb=origin?.querySelector('.home-thumbnail');
  if(!thumb||!thumb.getClientRects().length)return null;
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
  const style=getComputedStyle(bottomNavigation),barStyle=getComputedStyle(tabBar);
  const barRect=controlRect(tabBar);
  const bar=(!navigation.searching||navigation.resultsShown)&&!navigation.notificationsOpen&&!closingNotifications&&
    !bottomNavigation.hidden&&style.display!=='none'&&style.visibility!=='hidden'&&barStyle.visibility!=='hidden'&&barRect.width&&barRect.height?barRect:null;
  const g={x:box.left-rect.left,y:box.top-rect.top,width:box.width,height:box.height,w,h,safe:w*59/420,escapeY,underToolbar,bar};
  g.timing=watchBarTiming(g);
  return {g,thumb,sourceVisibility:thumb.style.visibility,barCopy:bar?cloneControlVisual(tabBar):null};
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
  const run={...source,player,zoom};watchZoom=run;
  run.thumb.style.visibility='hidden';
  screen.classList.add('is-watch-zoom');
  paintWatchZoom(0);
  return true;
}
function paintWatchZoom(progress){
  const run=watchZoom;if(!run)return;
  watchMode='zoom';watchProgress=Math.max(0,Math.min(1,progress));
  const g=run.g,morph=watchBarGeometry(g,watchProgress*g.timing.total,g.timing),r=morph.player;
  Object.assign(run.player.style,{left:r.x+'px',top:(r.y-r.safe)+'px',width:r.width+'px',paddingTop:r.safe+'px'});
  run.player.querySelector('.video-player-preview').style.height=r.height+'px';
  // Пока превью перекрывает исходный бар, настоящий бар остаётся видимым.
  // В момент начала морфинга передаём его изображение независимой оболочке.
  run.zoom.shell.style.visibility=morph.active?'visible':'hidden';
  if(morph.active)run.zoom.paint(morph,{
    sourceHeight:g.bar.height,sourceOpacity:Math.max(0,1-morph.p*3.5),
    contentOpacity:Math.max(0,Math.min(1,(morph.p-.18)/.65)),
    shadow:'0 4px 16px rgba(0,0,0,'+(.12*(1-morph.p))+')'
  });
  const p=watchFlightEase(watchProgress,.56);
  videoModal.style.setProperty('--watch-dim',String(.42*p));
  videoModal.style.setProperty('--watch-blur',(18*p)+'px');
  // В старой геометрии превью уходило вниз из-под верхних кнопок,
  // прежде чем подниматься к верхней безопасной зоне.
  run.player.style.zIndex=r.under?'0':'3';
}
// Точная прежняя временная шкала: исходные кривые уже встроены в геометрию.
function startWatchZoom(source){
  if(reduceMotion.matches||!prepareWatchZoom(source))return false;
  animateWatch(paintWatchZoom,1,source.g.timing.total,finishWatchOpen,t=>t);
  return true;
}

// Независимый модальный переход и визуальная передача видео в мини-плеер.
function resetWatchVisuals(){
  disposeWatchZoom();
  screen.classList.remove('is-watch-pip-flight','is-video-dragging');
  videoModal.style.removeProperty('transform');
  videoModal.style.removeProperty('--watch-panel-y');
  videoModal.style.removeProperty('--watch-panel-opacity');
  pipFlightVisual?.remove();pipFlightVisual=null;pipFlightSource=null;pipCurrentRect=null;
  pipFlightOffset={x:0,y:0};watchMode='';
}
function paintWatchSheet(progress){
  watchMode='sheet';watchProgress=Math.max(0,Math.min(1,progress));
  videoModal.style.transform='translateY('+((1-watchProgress)*100)+'%)';
}
function animateWatch(paint,target,duration,finish,easing=controlEase){
  cancelAnimationFrame(videoFrame);videoMotionRunning=true;
  const from=watchProgress;
  if(Math.abs(target-from)<.001){paint(target);videoFrame=0;videoMotionRunning=false;finish();return;}
  runControlFrames({duration:Math.max(80,duration*Math.abs(target-from)),easing,
    paint:t=>paint(from+(target-from)*t),onFrame:id=>{videoFrame=id;},
    finish:()=>{videoMotionRunning=false;finish();}});
}
function measureWatchPreview(){
  const r=videoPreview.getBoundingClientRect(),root=screen.getBoundingClientRect();
  return {x:r.left-root.left,y:r.top-root.top,width:r.width,height:r.height};
}
function preparePipFlight(){
  if(pipFlightVisual)return;
  pipFlightSource=measureWatchPreview();pipFlightVisual=cloneControlVisual(videoPreview);
  pipFlightVisual.classList.add('watch-flight-preview');
  videoModal.append(pipFlightVisual);screen.classList.add('is-watch-pip-flight');
}
function paintWatchPip(progress,point=null){
  preparePipFlight();watchMode='pip';watchProgress=Math.max(0,Math.min(1,progress));
  const r=pipFlightGeometry(pipFlightSource,pipRect(),watchProgress,pipFlightOffset,point,{width:screen.clientWidth,height:screen.clientHeight});
  pipFlightOffset=r.offset;pipCurrentRect=r;
  Object.assign(pipFlightVisual.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',
    borderRadius:(12*r.q)+'px',boxShadow:'0 4px 16px rgba(0,0,0,'+(.16*r.q)+')'});
  const icon=pipFlightVisual.querySelector('svg'),w=screen.clientWidth;
  icon.style.width=icon.style.height=(w*.13*r.p+w*.052*r.q)+'px';
  Object.assign(pipFlightVisual.querySelector('.video-player-duration').style,{right:(4+4*r.p)+'px',bottom:(4+4*r.p)+'px',
    borderRadius:(3+2*r.p)+'px',padding:(2+r.p)+'px '+(3+3*r.p)+'px',
    fontSize:(Math.max(7,Math.min(9,w*.019))*r.q+Math.max(9,Math.min(12,w*.028))*r.p)+'px',lineHeight:String(1+.4*r.p)});
  videoModal.style.setProperty('--watch-panel-y',(r.q*screen.clientHeight)+'px');
  videoModal.style.setProperty('--watch-panel-opacity',String(Math.max(0,1-r.q*1.45)));
}
function animateWatchPip(target,finish){
  const offset={...pipFlightOffset},from=watchProgress;
  animateWatch(p=>{const fraction=Math.abs(target-from)<.001?1:Math.max(0,Math.min(1,(p-from)/(target-from)));
    pipFlightOffset={x:offset.x*(1-fraction),y:offset.y*(1-fraction)};paintWatchPip(p);},target,VIDEO_PIP_MS,finish);
}
function initVideoResize(){
  window.addEventListener('resize',()=>{layoutVideoPip();
    if(watchMode==='zoom'){
      // При смене размеров завершаем старую геометрию атомарно.
      cancelAnimationFrame(videoFrame);videoFrame=0;videoMotionRunning=false;finishWatchOpen();
    }else if(watchMode==='sheet')paintWatchSheet(watchProgress);
    else if(watchMode==='pip'){pipFlightSource=measureWatchPreview();paintWatchPip(watchProgress);}
  });
}
