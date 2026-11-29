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
function paintSearchMorph(progress, keyboardProgress = searchKeyboardProgress) {
  searchMorphProgress = Math.max(0,Math.min(1,progress));
  searchKeyboardProgress = Math.max(0,Math.min(1,keyboardProgress));
  screen.style.setProperty('--search-keyboard-progress',String(searchKeyboardProgress));
  screen.classList.toggle('is-search-keyboard-visible',searchKeyboardProgress>0);
  renderScreenState();
  searchKeyboard.style.transform = 'translateY(' + ((1-searchKeyboardProgress)*100) + '%)';
  searchKeyboard.inert = !searchKeyboardOpen || !navigation.searching || navigation.resultsShown;
  searchKeyboard.setAttribute('aria-hidden',String(searchKeyboard.inert));
}
function finishSearchMorph(target, keyboardTarget = searchKeyboardTarget) {
  searchMorphFrame = 0;
  paintSearchMorph(target, keyboardTarget);
  bottomNavigation.inert = navigation.notificationsOpen || closingNotifications ||
    (navigation.searching && !navigation.resultsShown && searchKeyboardOpen);
}

// Освобождает захваченный указатель и очищает состояние свайпа.
function releaseSearchMorphDrag() {
  if (!searchMorphDrag) return;
  const id = searchMorphDrag.id;
  searchMorphDrag = null;
  if (searchLayer.hasPointerCapture(id)) searchLayer.releasePointerCapture(id);
}

// Продолжает анимацию от текущего прогресса до нужного состояния.
function animateSearchMorph(target, force = false) {
  const keyboardTarget = target && searchKeyboardOpen ? 1 : 0;
  if (!force && target === searchMorphTarget && keyboardTarget === searchKeyboardTarget &&
      (searchMorphFrame || (searchMorphProgress === target && searchKeyboardProgress === keyboardTarget))) return;
  releaseSearchMorphDrag();
  cancelAnimationFrame(searchMorphFrame);
  searchMorphFrame = 0;
  searchMorphTarget = target;
  searchKeyboardTarget = keyboardTarget;
  const from = searchMorphProgress, keyboardFrom = searchKeyboardProgress;
  const distance = Math.max(Math.abs(target - from), Math.abs(keyboardTarget - keyboardFrom));
  if (reduceMotion.matches || distance < .001) {
    finishSearchMorph(target, keyboardTarget);
    return;
  }
  bottomNavigation.inert = navigation.notificationsOpen || closingNotifications || (navigation.searching && !navigation.resultsShown && searchKeyboardOpen);
  paintSearchMorph(from, keyboardFrom);
  runControlFrames({duration:Math.max(80,SEARCH_MORPH_MS*distance),paint:p=>paintSearchMorph(from+(target-from)*p,keyboardFrom+(keyboardTarget-keyboardFrom)*p),onFrame:id=>{searchMorphFrame=id;},finish:()=>finishSearchMorph(target,keyboardTarget)});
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
    back:captureShortsToolbarItem(shortsControls.querySelector('.shorts-tool--back')),
    sound:captureShortsToolbarItem(shortsControls.querySelector('.shorts-tool--sound')),
    settings:captureShortsToolbarItem(shortsControls.querySelector('.shorts-tool--settings'))
  };
  return {category:captureShortsToolbarItem(picker),bell:captureShortsToolbarItem(notificationButton)};
}
function startShortsToolbarTransition(before,entering,{host=controlLayer,duration=CONTROL_MOTION.toolbar}={}){
  if(!before||reduceMotion.matches)return;
  const after=captureShortsToolbar(entering);
  if(!after)return;
  const normal=entering?before:after,shorts=entering?after:before;
  if(!normal.bell||!shorts.sound||!shorts.settings)return;
  const run={pieces:[],frame:0,timer:null,headingAnimation:null,groups:[]};shortsToolbarRun=run;
  if(normal.category&&shorts.back)run.groups.push(buildControlGroupMesh(normal.category,[shorts.back],{host,duration,toolbar:true}));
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
    if(tabGesture?.holding&&tabGesture.indicatorStartIndex!==undefined)followTabPointer(tabGesture,tabGesture.currentX);
    else syncTabIndicator();
  }
}

function startShortsNavReveal(source){
  shortsNavRevealRun=startControlMerge({source,bar:controlRect(tabBar),finalElement:tabBar,liveForeground:true,
    edges:[{element:shortsTab,inset:4,background:'#eeeeef',iconHeight:'58%'},{element:shortsSearch,inset:0,background:'transparent',iconHeight:'48%'}],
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
function finishShortsSplit() {
  const run=shortsSplitRun;
  if (!run) return;
  shortsSplitRun=null;
  clearTimeout(run.timer);
  cancelAnimationFrame(run.frame||0);
  run.pieces.forEach(piece=>piece.remove());
  screen.classList.remove('is-shorts-splitting');
  syncTabIndicator();
}
function captureShortsSplitTargets(expanded=false){
  const elements=expanded?[shortsContext,tabBar]:[tabBar,shortsContext,shortsSearch];
  const copies=expanded?[shortsContext,tabBar]:[shortsTab,shortsContext,shortsSearch];
  const targets=elements.map((element,i)=>({rect:controlRect(element),copy:expanded&&i===1?(captureShortsSplitSource()?.copy||cloneControlVisual(element)):cloneControlVisual(copies[i]),shortButton:!expanded&&i===0}));
  if(targets.some(t=>!t.rect.width||!t.rect.height))return null;
  return {targets,axis:expanded?'y':'x'};
}
function buildShortsSplit(source,destination,{host=controlLayer,reverse=false,duration=CONTROL_MOTION.layout,finish=()=>{}}={}){
  if(!source||!destination)return null;
  const group=buildControlGroupMesh(source,destination.targets,{host,duration,axis:destination.axis});
  if(!group)return null;
  const run={pieces:group.pieces,frame:0,timer:null,group};
  const paint=t=>group.paint(reverse?t:1-t);
  paint(0);runControlFrames({duration,easing:t=>t,paint,onFrame:id=>run.frame=id,finish});
  return run;
}
function startShortsSplit(source){
  const run=buildShortsSplit(source,captureShortsSplitTargets(),{finish:finishShortsSplit});
  if(!run){screen.classList.remove('is-shorts-splitting');return;}
  shortsSplitRun=run;
  run.timer=setTimeout(()=>{if(shortsSplitRun===run)finishShortsSplit();},CONTROL_MOTION.layout+90);
}

/* Поисковая выдача остаётся на content-layer. Zoom — временная инертная
   копия, ниже верхних кнопок, PiP и модальных плееров. */
let searchResultZoom=null;
function searchResultRect(element){
  const r=element.getBoundingClientRect(),s=screen.getBoundingClientRect();
  return {x:r.left-s.left,y:r.top-s.top,width:r.width,height:r.height};
}
function captureSearchResultBar(){
  const compactShorts=navigation.root==='shorts'&&!navigation.searching&&!layoutState.shortsExpanded;
  const element=compactShorts?shortsSearch:tabBar;
  const rect=searchResultRect(element);
  if(!rect.width||!rect.height)return null;
  const copy=cloneControlVisual(element);
  const selection=copy.querySelector('.tab-selection');
  if(selection){
    const r=searchResultRect(tabSelection);
    selection.style.width=r.width+'px';
    selection.style.transform='translateX('+(r.x-rect.x)+'px)';
    selection.style.transition='none';
  }
  // Геометрия берётся с настоящего бара, а не с нового маршрута.
  // При выходе из клавиатуры он измеряется даже под клавиатурой.
  return {rect,copy,compactShorts};
}
function finishSearchResultZoom(){
  const run=searchResultZoom;searchResultZoom=null;
  if(run){
    cancelAnimationFrame(run.frame||0);
    // Реальная поверхность и бар уже имеют конечную раскладку.
    screen.style.setProperty('--search-results-bar-opacity','1');
    run.zoom.dispose();
  }
  screen.classList.remove('is-search-results-zoom','is-search-results-zoom-shorts');
  screen.style.removeProperty('--search-results-bar-opacity');
  if(run)syncTabIndicator();
}
function prepareSearchResultZoom(opening){
  finishSearchResultZoom();
  if(reduceMotion.matches)return null;
  const bar=opening?captureSearchResultBar():null;
  if(opening&&!bar)return null;
  const plan={opening,bar,scrollTop:searchResults.scrollTop};
  // Отключаем переходы ширины/высоты до смены маршрута, чтобы сразу
  // измерить конечный прямоугольник при обратном преобразовании.
  screen.classList.add('is-search-results-zoom');
  screen.style.setProperty('--search-results-bar-opacity','0');
  return plan;
}
function startSearchResultZoom(plan){
  if(!plan)return;
  const bar=plan.opening?plan.bar:captureSearchResultBar(),page=searchResultRect(searchResultsPage);
  if(!bar||!page.width||!page.height){finishSearchResultZoom();return;}
  screen.classList.toggle('is-search-results-zoom-shorts',!plan.opening&&bar.compactShorts);
  // Временная оболочка сама не управляет реальным баром: его foreground
  // возвращается в конце раскрытия выдачи, не меняя слой или маршрут.
  const zoom=createLayerZoom({source:null,destination:searchResultsPage,host:screen,sourceCopy:bar.copy});
  zoom.shell.classList.add('search-results-zoom-shell');
  // Контент не перевёрстывается во время увеличения. В точке передачи
  // скролл и ширина совпадают с настоящим списком.
  Object.assign(zoom.content.style,{width:page.width+'px',height:page.height+'px'});
  zoom.content.style.setProperty('visibility','visible','important');
  Object.assign(zoom.visual.style,{width:bar.rect.width+'px',left:'0',top:'0',visibility:'visible',background:'transparent',transition:'none'});
  const cloneList=zoom.content.querySelector('.search-results');
  const scroll=plan.opening?searchResults.scrollTop:plan.scrollTop;
  if(cloneList)cloneList.scrollTop=scroll;
  const run={zoom,frame:0};searchResultZoom=run;
  function paint(progress){
    const p=plan.opening?progress:1-progress,r=searchResultZoomGeometry(bar.rect,page,p);
    zoom.paint(r,{sourceOpacity:r.tabsOpacity,contentOpacity:r.contentOpacity,sourceHeight:bar.rect.height,
      shadow:'0 4px 16px rgba(0,0,0,'+(.12*(1-p))+')'});
    if(cloneList)cloneList.scrollTop=scroll;
    // Финальный настоящий бар проявляется поверх уже раскрытой выдачи.
    // При закрытии его точное изображение несёт копия до handoff.
    const opacity=plan.opening?capsuleMergeEase((p-.78)/.22):0;
    screen.style.setProperty('--search-results-bar-opacity',String(opacity));
  }
  paint(0);
  runControlFrames({duration:SEARCH_MORPH_MS,paint,onFrame:id=>run.frame=id,
    finish:()=>{if(searchResultZoom===run){
      finishSearchResultZoom();
      if(navigation.searching&&navigation.resultsShown&&!navigation.snapshot().modal)searchTab.focus({preventScroll:true});
      else if(!navigation.searching&&!navigation.snapshot().modal)tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
    }}});
}
