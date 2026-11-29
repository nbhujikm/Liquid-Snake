// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createTransitionsController({CONTROL_MOTION, SEARCH_MORPH_MS, TOOLBAR_MS, animateCapsule, bottomNavigation, buildControlGroupMesh, cancelAnimationFrame, capsuleMergeEase, captureCapsule, clearTimeout, cloneControlVisual, controlRect, controlTiming, followTabPointer, gestureState, getComputedStyle, isClosingNotifications, layerController, navigation, notificationButton, notificationsBack, notificationsHeading, picker, reduceMotion, renderScreenState, requestAnimationFrame, runControlFrames, screen, searchKeyboard, searchLayer, searchPanel, searchState, setSurfaceAccessible, setTimeout, shortsContext, shortsControls, shortsSearch, shortsTab, tabButtons, startControlMerge, syncTabIndicator, tabBar, tabSelection}){
// SCENARIO_BEGIN
let shortsSplitRun=null;
// Liquid Snake — сценарии переходов общего слоя.
// Запоминает видимую геометрию всех верхних элементов.
function captureToolbar() {
  return {
    category: captureCapsule(picker),
    bell: captureCapsule(notificationButton),
    back: captureCapsule(notificationsBack),
    heading: captureCapsule(notificationsHeading),
    field: captureCapsule(searchPanel)
  };
}

// Меняет верхние капсулы при открытии или закрытии уведомлений.
function animateToolbar(before) {
  if (navigation.notificationsOpen) {
    animateCapsule(notificationsBack, before.category || before.back);
    animateCapsule(notificationsHeading, before.bell || before.heading);
  } else {
    if (!picker.hidden) animateCapsule(picker, before.back || before.category);
    animateCapsule(notificationButton, before.heading || before.bell);
  }
}

// Поле поиска занимает место верхнего меню, колокольчик меняет иконку
// внутри того же DOM-элемента. Две капсулы больше не объединяются.
function animateSearchTransition(before, opening) {
  if (opening) animateCapsule(searchPanel, before.category, TOOLBAR_MS, false);
  else if (!picker.hidden) animateCapsule(picker, before.field, TOOLBAR_MS, false);
}


// Подсказки больше не превращаются из нижнего бара. Сохраняем только
// плавный выезд клавиатуры и соответствующий отступ списка.
function paintSearchMorph(progress, keyboardProgress = searchState.searchKeyboardProgress) {
  searchState.searchMorphProgress = Math.max(0,Math.min(1,progress));
  searchState.searchKeyboardProgress = Math.max(0,Math.min(1,keyboardProgress));
  screen.style.setProperty('--search-keyboard-progress',String(searchState.searchKeyboardProgress));
  screen.classList.toggle('is-search-keyboard-visible',searchState.searchKeyboardProgress>0);
  renderScreenState();
  searchKeyboard.style.transform = 'translateY(' + ((1-searchState.searchKeyboardProgress)*100) + '%)';
  setSurfaceAccessible(searchKeyboard,searchState.searchKeyboardOpen&&navigation.searching&&!navigation.resultsShown);
}
function finishSearchMorph(target, keyboardTarget = searchState.searchKeyboardTarget) {
  searchState.searchMorphFrame = 0;
  paintSearchMorph(target, keyboardTarget);
  bottomNavigation.inert = navigation.notificationsOpen || isClosingNotifications() ||
    (navigation.searching && !navigation.resultsShown && searchState.searchKeyboardOpen);
}

// Освобождает захваченный указатель и очищает состояние свайпа.
function releaseSearchMorphDrag() {
  if (!searchState.searchMorphDrag) return;
  const id = searchState.searchMorphDrag.id;
  searchState.searchMorphDrag = null;
  if (searchLayer.hasPointerCapture(id)) searchLayer.releasePointerCapture(id);
}

// Продолжает анимацию от текущего прогресса до нужного состояния.
function animateSearchMorph(target, force = false) {
  const keyboardTarget = target && searchState.searchKeyboardOpen ? 1 : 0;
  if (!force && target === searchState.searchMorphTarget && keyboardTarget === searchState.searchKeyboardTarget &&
      (searchState.searchMorphFrame || (searchState.searchMorphProgress === target && searchState.searchKeyboardProgress === keyboardTarget))) return;
  releaseSearchMorphDrag();
  cancelAnimationFrame(searchState.searchMorphFrame);
  searchState.searchMorphFrame = 0;
  searchState.searchMorphTarget = target;
  searchState.searchKeyboardTarget = keyboardTarget;
  const from = searchState.searchMorphProgress, keyboardFrom = searchState.searchKeyboardProgress;
  const distance = Math.max(Math.abs(target - from), Math.abs(keyboardTarget - keyboardFrom));
  if (reduceMotion.matches || distance < .001) {
    finishSearchMorph(target, keyboardTarget);
    return;
  }
  bottomNavigation.inert = navigation.notificationsOpen || isClosingNotifications() || (navigation.searching && !navigation.resultsShown && searchState.searchKeyboardOpen);
  paintSearchMorph(from, keyboardFrom);
  runControlFrames({duration:Math.max(80,SEARCH_MORPH_MS*distance),paint:p=>paintSearchMorph(from+(target-from)*p,keyboardFrom+(keyboardTarget-keyboardFrom)*p),onFrame:id=>{searchState.searchMorphFrame=id;},finish:()=>finishSearchMorph(target,keyboardTarget)});
}



// ===== ВЕРХНЯЯ НАВИГАЦИЯ: ОБЩИЙ ПЕРЕХОД К SHORTS =====
let shortsToolbarRun=null;
function finishShortsToolbarTransition(){
  const run=shortsToolbarRun;shortsToolbarRun=null;
  if(run){
    cancelAnimationFrame(run.frame);clearTimeout(run.timer);
    run.pieces.forEach(piece=>piece.remove());
    run.headingAnimation?.cancel();
  }
  screen.classList.remove('is-shorts-toolbar-transition');
}
function captureShortsToolbarItem(element){
  if(!element)return null;
  const style=getComputedStyle(element),rect=controlRect(element);
  if(!rect.width||!rect.height||style.display==='none')return null;
  const copy=cloneControlVisual(element);
  // Копии существуют в control-layer, а не в старом разделе. Фиксируем
  // внешний вид и геометрию иконок до изменения классов маршрута.
  const live=[element,...element.querySelectorAll('*')],clones=[copy,...copy.querySelectorAll('*')];
  live.forEach((node,i)=>{
    const cs=getComputedStyle(node),dest=clones[i];
    if(!dest)return;
    for(const key of ['color','font-family','font-size','font-weight','line-height','opacity','visibility','transform','display']){
      dest.style.setProperty(key,cs.getPropertyValue(key),'important');
    }
    dest.style.setProperty('transition','none','important');
    dest.style.setProperty('animation','none','important');
  });
  Object.assign(copy.style,{position:'absolute',inset:'auto',left:'0',top:'0',
    width:rect.width+'px',height:rect.height+'px',maxWidth:'none',minWidth:'0',
    background:'transparent',boxShadow:'none',borderRadius:'0',pointerEvents:'none'});
  copy.style.setProperty('opacity','1','important');
  copy.style.setProperty('visibility','visible','important');
  copy.style.setProperty('transform','none','important');
  return {rect,copy,background:style.backgroundColor||'#fff'};
}
function captureShortsToolbar(shorts){
  if(reduceMotion.matches)return null;
  if(shorts)return {
    back:navigation.shortsModal?captureShortsToolbarItem(shortsControls.querySelector('.shorts-tool--back')):null,
    sound:captureShortsToolbarItem(shortsControls.querySelector('.shorts-tool--sound')),
    settings:captureShortsToolbarItem(shortsControls.querySelector('.shorts-tool--settings'))
  };
  return {category:captureShortsToolbarItem(picker),bell:captureShortsToolbarItem(notificationButton)};
}
function startShortsToolbarTransition(before,entering,{host=layerController.activeControls,duration=CONTROL_MOTION.toolbar}={}){
  if(!before||reduceMotion.matches)return;
  const after=captureShortsToolbar(entering);
  if(!after)return;
  const normal=entering?before:after,shorts=entering?after:before;
  if(!normal.bell||!shorts.sound||!shorts.settings)return;
  const run={pieces:[],frame:0,timer:null,headingAnimation:null,groups:[]};shortsToolbarRun=run;
  if(normal.category&&shorts.back)run.groups.push(buildControlGroupMesh(normal.category,[shorts.back],{host,duration,toolbar:true}));
  else if(normal.category&&!shorts.back){
    // Корневой Shorts не имеет кнопки назад даже в анимационной копии.
    // Старая категория исчезает, а при обратном переходе возвращается.
    const copy=cloneControlVisual(normal.category.copy),r=normal.category.rect;
    copy.classList.add('shorts-toolbar-piece');
    Object.assign(copy.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',borderRadius:r.height/2+'px',background:normal.category.background});
    host.append(copy);run.groups.push({pieces:[copy],paint:p=>copy.style.setProperty('opacity',String(capsuleMergeEase(p)),'important')});
  }
  else if(shorts.back){
    const copy=cloneControlVisual(shorts.back.copy);copy.classList.add('shorts-toolbar-piece');
    const r=shorts.back.rect;
    Object.assign(copy.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',borderRadius:r.height/2+'px',background:shorts.back.background});
    host.append(copy);run.groups.push({pieces:[copy],paint:p=>copy.style.setProperty('opacity',String(1-p),'important')});
  }
  run.groups.push(buildControlGroupMesh(normal.bell,[shorts.sound,shorts.settings],{host,duration,toolbar:true}));
  run.groups=run.groups.filter(Boolean);run.groups.forEach(g=>run.pieces.push(...g.pieces));
  screen.classList.add('is-shorts-toolbar-transition');
  const heading=shortsControls.querySelector('.shorts-heading');
  if(entering&&heading?.animate)run.headingAnimation=heading.animate([
    {opacity:0,transform:'translateX(-6px)',offset:0},
    {opacity:0,transform:'translateX(-6px)',offset:.22},
    {opacity:1,transform:'translateX(0)',offset:1}
  ],controlTiming(duration));
  const paint=t=>run.groups.forEach(g=>g.paint(entering?1-t:t));
  paint(0);
  runControlFrames({duration,easing:t=>t,paint,onFrame:id=>run.frame=id,finish:()=>{if(shortsToolbarRun===run)finishShortsToolbarTransition();}});
  if(shortsToolbarRun===run)run.timer=setTimeout(()=>{if(shortsToolbarRun===run)finishShortsToolbarTransition();},duration+100);
}

// ===== РАСКРЫТИЕ SHORTS: ДВЕ КАПСУЛЫ СХОДЯТСЯ В ЦЕНТРЕ =====
// Декоративные копии не перехватывают касания. Реальный бар сразу получает
// конечную геометрию, поэтому удержание и выбор вкладки работают и во время перехода.
let shortsNavRevealRun = null;

function captureShortsNavReveal() {
  if (reduceMotion.matches || typeof requestAnimationFrame !== 'function') return null;
  const left = controlRect(tabBar), right = controlRect(shortsSearch);
  if (!left.width || !right.width || !left.height || !right.height) return null;
  return { left, right };
}

function finishShortsNavReveal() {
  const run = shortsNavRevealRun;
  shortsNavRevealRun = null;
  if (run) {
    clearTimeout(run.timer);
    cancelAnimationFrame(run.frame);
    run.pieces.forEach(piece => piece.remove());
    run.disposeForeground?.();
  }
  if (screen.classList.contains('is-shorts-nav-revealing')) {
    screen.classList.remove('is-shorts-nav-revealing');
    if(gestureState.tabGesture?.holding&&gestureState.tabGesture.indicatorStartIndex!==undefined)followTabPointer(gestureState.tabGesture,gestureState.tabGesture.currentX);
    else syncTabIndicator();
  }
}

function compactShortsTab(){
  return Array.from(tabButtons||[]).find(tab=>tab.dataset.tab===navigation.shortsOrigin)||shortsTab;
}
function startShortsNavReveal(source){
  shortsNavRevealRun=startControlMerge({source,bar:controlRect(tabBar),finalElement:tabBar,liveForeground:true,
    edges:[{element:compactShortsTab(),inset:4,background:'#b9defe',iconHeight:'58%',color:'#075fa9'},{element:shortsSearch,inset:0,background:'transparent',iconHeight:'48%'}],
    finish:finishShortsNavReveal});
  if(!shortsNavRevealRun)finishShortsNavReveal();
}

// Пропорциональное разделение капсулы.
function captureShortsSplitSource() {
  if (reduceMotion.matches || typeof tabBar.animate !== 'function') return null;
  const rect=controlRect(tabBar);
  if (!rect.width || !rect.height) return null;
  const copy=cloneControlVisual(tabBar);
  const selection=copy.querySelector('.tab-selection');
  if(selection){
    const visible=tabSelection.getBoundingClientRect();
    const bar=tabBar.getBoundingClientRect();
    selection.style.width=visible.width+'px';
    selection.style.transform='translateX('+(visible.left-bar.left)+'px)';
    selection.style.transition='none';
  }
  return {rect,copy};
}
// The reverse mesh is a visual proxy. Commit the live search bar at its
// final opacity and indicator geometry before removing the proxy and
// restoring normal CSS transitions (including the bar's opacity fade).
function revealShortsSearchBar(removeCopies=()=>{}){
  screen.classList.add('is-shorts-search-handoff');
  screen.classList.remove('is-shorts-splitting','is-shorts-search-merging');
  try {
    syncTabIndicator();
    // Force the final styles to resolve while transitions are still disabled.
    void getComputedStyle(bottomNavigation).opacity;
    void getComputedStyle(tabSelection).transform;
  } finally {
    removeCopies();
    screen.classList.remove('is-shorts-search-handoff');
  }
}
function finishShortsSplit() {
  const run=shortsSplitRun;
  if (!run) return;
  shortsSplitRun=null;
  clearTimeout(run.timer);
  cancelAnimationFrame(run.frame||0);
  const removeCopies=()=>run.pieces.forEach(piece=>piece.remove());
  if(screen.classList.contains('is-shorts-search-merging')){
    revealShortsSearchBar(removeCopies);
    return;
  }
  removeCopies();
  screen.classList.remove('is-shorts-splitting','is-shorts-search-merging');
  syncTabIndicator();
}
function captureShortsSplitTargets(expanded=false){
  if(reduceMotion.matches)return null;
  const elements=expanded?[shortsContext,tabBar]:[tabBar,shortsContext,shortsSearch];
  const copies=expanded?[shortsContext,tabBar]:[compactShortsTab(),shortsContext,shortsSearch];
  const targets=elements.map((element,i)=>({rect:controlRect(element),copy:expanded&&i===1?(captureShortsSplitSource()?.copy||cloneControlVisual(element)):cloneControlVisual(copies[i]),shortButton:!expanded&&i===0,accent:!expanded&&i===0}));
  if(targets.some(t=>!t.rect.width||!t.rect.height))return null;
  return {targets,axis:expanded?'y':'x'};
}
function buildShortsSplit(source,destination,{host=layerController.activeControls,reverse=false,duration=CONTROL_MOTION.layout,finish=()=>{}}={}){
  if(!source||!destination)return null;
  const group=buildControlGroupMesh(source,destination.targets,{host,duration,axis:destination.axis});
  if(!group)return null;
  const run={pieces:group.pieces,frame:0,timer:null,group};
  const paint=t=>group.paint(reverse?t:1-t);
  paint(0);runControlFrames({duration,easing:t=>t,paint,onFrame:id=>run.frame=id,finish});
  return run;
}
function startShortsSplit(source,{reverseTargets=null}={}){
  const run=!reduceMotion.matches&&buildShortsSplit(source,reverseTargets||captureShortsSplitTargets(),{
    reverse:!!reverseTargets,finish:finishShortsSplit
  });
  if(!run){
    if(screen.classList.contains('is-shorts-search-merging'))revealShortsSearchBar();
    else {screen.classList.remove('is-shorts-splitting','is-shorts-search-merging');syncTabIndicator();}
    return;
  }
  shortsSplitRun=run;
  run.timer=setTimeout(()=>{if(shortsSplitRun===run)finishShortsSplit();},CONTROL_MOTION.layout+90);
}

// Маршруты завершают временные визуальные копии через единый вход.
function settleControlTransitions(){
  finishShortsToolbarTransition();finishShortsSplit();finishShortsNavReveal();
}
// SCENARIO_END
  return Object.freeze({captureToolbar, animateToolbar, animateSearchTransition, paintSearchMorph, finishSearchMorph, releaseSearchMorphDrag, animateSearchMorph, finishShortsToolbarTransition, captureShortsToolbarItem, captureShortsToolbar, startShortsToolbarTransition, captureShortsNavReveal, finishShortsNavReveal, startShortsNavReveal, captureShortsSplitSource, finishShortsSplit, captureShortsSplitTargets, buildShortsSplit, startShortsSplit, settleControlTransitions});
}
