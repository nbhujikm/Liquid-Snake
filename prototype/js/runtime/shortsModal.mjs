// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createShortsModalController({CONTROL_MOTION, buildShortsSplit, cancelAnimationFrame, cancelCategorySwipe, cancelGesture, cancelTabGesture, capsuleMergeEase, captureShortsSplitSource, captureShortsSplitTargets, captureShortsToolbar, changeShortsClip, cloneControlVisual, controlRect, document, finishShortsToolbarTransition, getComputedStyle, isClosingNotifications, layerController, layoutState, searchState, searchResults, lockBackgroundLayers, makeShortsTestFrame, navigation, paintShortsFeed, paintShortsProgress, reduceMotion, releaseSurfaceFocus, renderScreenState, resetShortsFeedGesture, restoreBackgroundLayers, runControlFrames, screen, setExpanded, setShortsMode, settleControlTransitions, shortsContext, shortsFeedTrack, shortsFormatOrder, shortsModal, shortsModalControls, shortsPlayer, shortsState, shortsTab, startShortsSplit, startShortsToolbarTransition, stopShortsSeek, syncPages, syncTabIndicator, tabBar, tabButtons}){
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
function playShortsCardFlight(run,opening,finish,duration=CONTROL_MOTION.layout){
  const visual=document.createElement('div');visual.className='shorts-card-flight';visual.inert=true;
  visual.setAttribute('aria-hidden','true');
  const image=document.createElement('img');image.src=makeShortsTestFrame(shortsFormatOrder[shortsState.shortsClipIndex]);image.alt='';
  visual.append(image);
  if(!opening&&shortsState.shortsClipIndex!==run.cardIndex){
    const original=image.cloneNode();original.src=makeShortsTestFrame(shortsFormatOrder[run.cardIndex]);
    Object.assign(original.style,{position:'absolute',inset:'0',opacity:'0'});visual.append(original);run.originalImage=original;
  }
  shortsModal.append(visual);run.visual=visual;
  screen.classList.add('is-shorts-card-flight');
  paintShortsCardFlight(run,opening?0:1);
  runControlFrames({duration,paint:p=>paintShortsCardFlight(run,opening?p:1-p),
    onFrame:id=>run.frame=id,finish:()=>{stopShortsCardFlight(run);finish();}});
}
function openShortsModal(index,card){
  if(shortsModalRun||navigation.snapshot().modal||navigation.notificationsOpen||isClosingNotifications()||(navigation.searching&&!navigation.resultsShown)||(!navigation.searching&&navigation.root!=='home'))return;
  if(!Number.isInteger(index)||index<0||index>=shortsFormatOrder.length)return;
  const preview=card.querySelector('.feed-shorts-preview');if(!preview)return;
  const rect=shortsCardRect(preview);if(!rect.width||!rect.height)return;
  settleControlTransitions();cancelCategorySwipe();cancelGesture();cancelTabGesture();
  setExpanded(false,false);
  const split=captureShortsSplitSource(),toolbar=captureShortsToolbar(false);
  if(navigation.searching&&searchState&&searchResults)searchState.searchBrowseScroll=searchResults.scrollTop;
  const run={card,cardIndex:index,preview,rect,frame:0,visual:null,previousVisibility:preview.style.visibility,
    rootClip:shortsState.shortsClipIndex,rootElapsed:shortsState.shortsElapsed,selection:tabBar.querySelector('[aria-current="page"]'),
    background:[]};
  shortsModalRun=run;
  run.background=lockBackgroundLayers(screen,shortsModal);
  // Общий плеер переезжает в активный модальный контейнер и не является фоном.
  run.background=run.background.filter(([el])=>el!==shortsPlayer);
  preview.style.visibility='hidden';
  shortsModal.hidden=false;shortsModal.inert=false;shortsModal.setAttribute('aria-hidden','false');
  mountSharedShorts(run);
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
  Array.from(tabButtons).find(tab=>tab.dataset.tab===navigation.root).setAttribute('aria-current','page');
  if(split)screen.classList.add('is-shorts-splitting');
  navigation.presentModal('shorts');
  // Общая лента начинает именно с выбранной карточки.
  changeShortsClip(index-shortsState.shortsClipIndex);
  shortsFeedTrack.classList.add('is-dragging');paintShortsFeed();void shortsFeedTrack.offsetHeight;shortsFeedTrack.classList.remove('is-dragging');
  setShortsMode(true,false);
  shortsModalControls.inert=true;shortsPlayer.inert=true;
  if(split)startShortsSplit(split);
  if(toolbar)startShortsToolbarTransition(toolbar,true,{duration:CONTROL_MOTION.layout});
  const finish=()=>{
    if(shortsModalRun!==run)return;
    navigation.setModalPhase('open');renderScreenState();
    shortsModalControls.inert=false;shortsPlayer.inert=false;shortsPlayer.focus({preventScroll:true});
    if(run.closeRequested)closeShortsModal(run.afterClose);
  };
  playShortsCardFlight(run,true,finish);
}
// Снимки остаются в модальном слое на протяжении обратного перехода.
function captureShortsReturnVisual(element){
  const rect=controlRect(element),copy=cloneControlVisual(element),cs=getComputedStyle(element);
  Object.assign(copy.style,{position:'absolute',inset:'auto',left:rect.x+'px',top:rect.y+'px',
    width:rect.width+'px',height:rect.height+'px',visibility:'visible',opacity:'1',transition:'none',
    transform:'none',background:cs.background,boxShadow:cs.boxShadow,pointerEvents:'none'});
  copy.classList.add('shorts-return-visual');return {rect,copy};
}
function clearShortsReturnControls(run){
  if(run.returnSplit){
    cancelAnimationFrame(run.returnSplit.frame||0);
    run.returnSplit.pieces.forEach(el=>el.remove());run.returnSplit=null;
  }
  cancelAnimationFrame(run.returnFrame||0);run.returnFrame=0;
  run.returnPieces?.forEach(el=>el.remove());run.returnPieces=[];
  finishShortsToolbarTransition();
}
function startShortsReturnControls(run,source,duration){
  if(reduceMotion.matches)return;
  const host=shortsModalControls,bar=controlRect(tabBar);
  if(source.split){
    const target=captureShortsSplitSource();
    run.returnSplit=buildShortsSplit(target,source.split,{host,reverse:true,duration});
  }
  const context=run.returnSplit?null:source.context,expanded=run.returnSplit?null:source.expandedBar;
  run.returnPieces=[];
  if(context){host.append(context.copy);run.returnPieces.push(context.copy);}
  if(expanded){
    const target=cloneControlVisual(tabBar);
    target.classList.add('shorts-return-visual');
    Object.assign(target.style,{position:'absolute',inset:'auto',left:bar.x+'px',top:bar.y+'px',width:bar.width+'px',height:bar.height+'px',opacity:'0',transition:'none',pointerEvents:'none'});
    host.append(expanded.copy,target);run.returnPieces.push(expanded.copy,target);expanded.target=target;
  }
  const paint=p=>{
    if(context){
      context.copy.style.opacity=String(1-capsuleMergeEase(p/.52));
      context.copy.style.transform='translateY('+(p*bar.height*.45)+'px) scale('+(1-.12*p)+')';
    }
    if(expanded){
      const a=expanded.rect,mix=(x,y)=>x+(y-x)*p;
      Object.assign(expanded.copy.style,{left:mix(a.x,bar.x)+'px',top:mix(a.y,bar.y)+'px',
        width:mix(a.width,bar.width)+'px',height:mix(a.height,bar.height)+'px',
        opacity:String(1-capsuleMergeEase(p/.85))});
      expanded.target.style.opacity=String(capsuleMergeEase((p-.15)/.7));
    }
  };
  paint(0);runControlFrames({duration,paint,onFrame:id=>run.returnFrame=id});
  if(source.toolbar)startShortsToolbarTransition(source.toolbar,false,{host,duration});
}
function closeShortsModal(afterClose=null,{direct=false,preserveClip=false}={}){
  const run=shortsModalRun;if(!run||!navigation.shortsModal)return;
  if(navigation.shortsModalTransitioning){
    if(navigation.snapshot().modal.phase==='opening'){run.closeRequested=true;run.afterClose=afterClose;}
    return;
  }
  settleControlTransitions();cancelTabGesture();resetShortsFeedGesture();stopShortsSeek();
  if(direct&&afterClose){
    // Explicit section selection owns the next render, not the card flight.
    releaseSurfaceFocus(shortsModal);
    shortsModal.inert=true;
    unmountSharedShorts(run);
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
    run.selection?.setAttribute('aria-current','page');
    clearShortsReturnControls(run);stopShortsCardFlight(run);
    shortsModal.hidden=true;shortsModal.setAttribute('aria-hidden','true');
    shortsModalControls.inert=false;
    if(!preserveClip){
      changeShortsClip(run.rootClip-shortsState.shortsClipIndex,{collapseNavigation:false});
      shortsState.shortsElapsed=run.rootElapsed;paintShortsProgress();
    }
    run.preview.style.visibility=run.previousVisibility;
    restoreBackgroundLayers(run.background);
    shortsModalRun=null;
    navigation.dismissModal({restoreSearch:false});
    tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));
    Array.from(tabButtons).find(tab=>tab.dataset.tab===navigation.root)?.setAttribute('aria-current','page');
    afterClose();
    return;
  }
  const source=reduceMotion.matches?{}:{
    toolbar:captureShortsToolbar(true),
    split:captureShortsSplitTargets(layoutState.shortsExpanded),
    expandedBar:captureShortsReturnVisual(tabBar),
    context:captureShortsReturnVisual(shortsContext)
  };
  const duration=CONTROL_MOTION.layout;
  releaseSurfaceFocus(shortsModal);
  shortsModal.inert=true;screen.classList.add('is-shorts-card-closing','is-shorts-return-covered');
  unmountSharedShorts(run);
  tabButtons.forEach(tab=>tab.removeAttribute('aria-current'));run.selection?.setAttribute('aria-current','page');
  navigation.setModalPhase('closing');
  setShortsMode(false,true);
  renderScreenState();syncTabIndicator();
  run.rect=shortsCardRect(run.preview);
  const finish=()=>{
    if(shortsModalRun!==run)return;
    // Сначала открываем готовый настоящий бар, пока анимационная копия ещё существует.
    // CSS-переходы размеров и индикатора всё ещё отключены.
    screen.classList.remove('is-shorts-return-covered');syncTabIndicator();
    clearShortsReturnControls(run);stopShortsCardFlight(run);
    shortsModal.hidden=true;shortsModal.setAttribute('aria-hidden','true');shortsModalControls.inert=false;
    navigation.dismissModal();screen.classList.remove('is-shorts-card-closing');
    changeShortsClip(run.rootClip-shortsState.shortsClipIndex);shortsState.shortsElapsed=run.rootElapsed;paintShortsProgress();
    run.preview.style.visibility=run.previousVisibility;
    restoreBackgroundLayers(run.background);
    shortsModalRun=null;syncPages();
    if(afterClose)afterClose();else run.card.focus({preventScroll:true});
  };
  if(!run.rect.width||!run.rect.height||!run.card.isConnected||reduceMotion.matches){finish();return;}
  // Общий момент начала и окончания; PiP остаётся приостановлен до dismissal.
  startShortsReturnControls(run,source,duration);
  playShortsCardFlight(run,false,finish,duration);
}
// SCENARIO_END
  return Object.freeze({mountSharedShorts, unmountSharedShorts, shortsCardRect, paintShortsCardFlight, stopShortsCardFlight, playShortsCardFlight, openShortsModal, captureShortsReturnVisual, clearShortsReturnControls, startShortsReturnControls, closeShortsModal});
}
