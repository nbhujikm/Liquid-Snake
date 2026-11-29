// Модальное представление использует тот же DOM Shorts и те же обработчики.
// Корневой маршрут, состояние прокрутки и обычная медиасессия не заменяются.
let shortsModalRun=null;
const sharedShortsControls=[shortsControls,shortsContext,bottomNavigation,shortsSearch];
function mountSharedShorts(run){
  run.mounts=[shortsPlayer,...sharedShortsControls].map(element=>{
    const marker=document.createComment('shorts-mount');
    element.before(marker);return {element,marker};
  });
  shortsModal.prepend(shortsPlayer);
  sharedShortsControls.forEach(element=>shortsModalControls.append(element));
  controlLayer=shortsModalControls;
}
function unmountSharedShorts(run){
  run.mounts.forEach(({element,marker})=>marker.replaceWith(element));
  controlLayer=rootControlLayer;
}
function shortsCardRect(element){
  const a=element.getBoundingClientRect(),b=screen.getBoundingClientRect();
  return {x:a.left-b.left,y:a.top-b.top,width:a.width,height:a.height};
}
function paintShortsCardFlight(run,progress){
  const r=run.rect,p=Math.max(0,Math.min(1,progress));
  const mix=(a,b)=>a+(b-a)*p;
  Object.assign(run.visual.style,{left:mix(r.x,0)+'px',top:mix(r.y,0)+'px',
    width:mix(r.width,screen.clientWidth)+'px',height:mix(r.height,screen.clientHeight)+'px',
    borderRadius:12*(1-p)+'px'});
  if(run.originalImage)run.originalImage.style.opacity=String(Math.max(0,1-p*3));
}
function stopShortsCardFlight(run){
  cancelAnimationFrame(run.frame);run.frame=0;
  run.visual?.remove();run.visual=null;run.originalImage=null;
  screen.classList.remove('is-shorts-card-flight');
}
function playShortsCardFlight(run,opening,finish){
  const visual=document.createElement('div');visual.className='shorts-card-flight';visual.inert=true;
  visual.setAttribute('aria-hidden','true');
  const image=document.createElement('img');image.src=makeShortsTestFrame(shortsFormatOrder[shortsClipIndex]);image.alt='';
  visual.append(image);
  if(!opening&&shortsClipIndex!==run.cardIndex){
    const original=image.cloneNode();original.src=makeShortsTestFrame(shortsFormatOrder[run.cardIndex]);
    Object.assign(original.style,{position:'absolute',inset:'0',opacity:'0'});visual.append(original);run.originalImage=original;
  }
  shortsModal.append(visual);run.visual=visual;
  screen.classList.add('is-shorts-card-flight');
  paintShortsCardFlight(run,opening?0:1);
  runControlFrames({duration:CONTROL_MOTION.layout,paint:p=>paintShortsCardFlight(run,opening?p:1-p),
    onFrame:id=>run.frame=id,finish:()=>{stopShortsCardFlight(run);finish();}});
}
function openShortsModal(index,card){
  if(shortsModalRun||navigation.snapshot().modal||navigation.searching||navigation.notificationsOpen||closingNotifications||navigation.root!=='home')return;
  if(!Number.isInteger(index)||index<0||index>=shortsFormatOrder.length)return;
  const preview=card.querySelector('.feed-shorts-preview');if(!preview)return;
  const rect=shortsCardRect(preview);if(!rect.width||!rect.height)return;
  finishShortsToolbarTransition();finishShortsSplit();finishShortsNavReveal();cancelCategorySwipe();cancelGesture();cancelTabGesture();
  setExpanded(false,false);
  const split=captureShortsSplitSource(),toolbar=captureShortsToolbar(false);
  const run={card,cardIndex:index,preview,rect,frame:0,visual:null,previousVisibility:preview.style.visibility,
    rootClip:shortsClipIndex,rootElapsed:shortsElapsed,selection:tabBar.querySelector('[aria-current="page"]'),
    background:[feed,sectionPanel,rootControlLayer].map(el=>[el,el.inert])};
  shortsModalRun=run;
  run.background.forEach(([el])=>el.inert=true);
  preview.style.visibility='hidden';
  shortsModal.hidden=false;shortsModal.inert=false;shortsModal.setAttribute('aria-hidden','false');
  mountSharedShorts(run);
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));shortsTab.setAttribute('aria-current','page');
  if(split)screen.classList.add('is-shorts-splitting');
  navigation.presentModal('shorts');
  // Общая лента начинает именно с выбранной карточки.
  changeShortsClip(index-shortsClipIndex);
  shortsFeedTrack.classList.add('is-dragging');paintShortsFeed();void shortsFeedTrack.offsetHeight;shortsFeedTrack.classList.remove('is-dragging');
  setShortsMode(true,false);
  shortsModalControls.inert=true;shortsPlayer.inert=true;
  if(split)startShortsSplit(split);
  if(toolbar)startShortsToolbarTransition(toolbar,true);
  const finish=()=>{
    if(shortsModalRun!==run)return;
    navigation.setModalPhase('open');renderScreenState();
    shortsModalControls.inert=false;shortsPlayer.inert=false;shortsPlayer.focus({preventScroll:true});
    if(run.closeRequested)closeShortsModal(run.afterClose);
  };
  playShortsCardFlight(run,true,finish);
}
function closeShortsModal(afterClose=null){
  const run=shortsModalRun;if(!run||!navigation.shortsModal)return;
  if(navigation.shortsModalTransitioning){
    if(navigation.snapshot().modal.phase==='opening'){run.closeRequested=true;run.afterClose=afterClose;}
    return;
  }
  finishShortsToolbarTransition();finishShortsSplit();finishShortsNavReveal();cancelTabGesture();resetShortsFeedGesture();stopShortsSeek();
  const toolbar=captureShortsToolbar(true);
  const split=!layoutState.shortsExpanded?captureShortsNavReveal():null;
  navigation.setModalPhase('closing');renderScreenState();
  shortsModal.inert=true;screen.classList.add('is-shorts-card-closing');
  run.rect=shortsCardRect(run.preview);
  const finish=()=>{
    if(shortsModalRun!==run)return;
    stopShortsCardFlight(run);
    // Восстановление исходного DOM, а не пересоздание ленты или плеера.
    unmountSharedShorts(run);navigation.dismissModal();
    shortsModal.hidden=true;shortsModal.setAttribute('aria-hidden','true');shortsModalControls.inert=false;
    screen.classList.remove('is-shorts-card-closing');
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));run.selection?.setAttribute('aria-current','page');
    setShortsMode(false,true);
    if(split&&!afterClose)screen.classList.add('is-shorts-nav-revealing');
    // Восстанавливаем индекс общего корневого плеера без фонового проигрывания.
    changeShortsClip(run.rootClip-shortsClipIndex);shortsElapsed=run.rootElapsed;paintShortsProgress();
    run.preview.style.visibility=run.previousVisibility;
    run.background.forEach(([el,inert])=>el.inert=inert);
    shortsModalRun=null;syncPages();
    if(split&&!afterClose)startShortsNavReveal(split);
    if(toolbar&&!afterClose)startShortsToolbarTransition(toolbar,false);
    if(afterClose)afterClose();else run.card.focus({preventScroll:true});
  };
  if(!run.rect.width||!run.rect.height||!run.card.isConnected){finish();return;}
  // Если пользователь пролистал ролики, при возврате в карточку показываем
  // исходный кадр: краткая смена кадра в конце обратного перехода.
  playShortsCardFlight(run,false,finish);
}
