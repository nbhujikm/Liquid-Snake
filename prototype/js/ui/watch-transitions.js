// Независимый модальный переход и визуальная передача видео в мини-плеер.
function resetWatchVisuals(){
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
function animateWatch(paint,target,duration,finish){
  cancelAnimationFrame(videoFrame);videoMotionRunning=true;
  const from=watchProgress;
  if(Math.abs(target-from)<.001){paint(target);videoFrame=0;videoMotionRunning=false;finish();return;}
  runControlFrames({duration:Math.max(80,duration*Math.abs(target-from)),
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
    if(watchMode==='sheet')paintWatchSheet(watchProgress);
    else if(watchMode==='pip'){pipFlightSource=measureWatchPreview();paintWatchPip(watchProgress);}
  });
}
