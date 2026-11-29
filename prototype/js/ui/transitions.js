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
  const groups=[];
  if(normal.category&&shorts.back)groups.push({single:normal.category,targets:[shorts.back]});
  else if(shorts.back)groups.push({single:null,targets:[shorts.back]});
  groups.push({single:normal.bell,targets:[shorts.sound,shorts.settings]});
  const run={pieces:[],frame:0,timer:null,headingAnimation:null};shortsToolbarRun=run;
  groups.forEach(group=>{
    group.pieces=group.targets.map(target=>{
      const piece=document.createElement('div');piece.className='shorts-toolbar-piece';piece.inert=true;
      piece.setAttribute('aria-hidden','true');
      const outgoing=group.single?cloneControlVisual(group.single.copy):null;
      const incoming=cloneControlVisual(target.copy);
      if(outgoing)piece.append(outgoing);
      piece.append(incoming);
      host.append(piece);run.pieces.push(piece);
      return {piece,outgoing,incoming,target};
    });
  });
  screen.classList.add('is-shorts-toolbar-transition');
  const heading=shortsControls.querySelector('.shorts-heading');
  if(entering&&heading?.animate)run.headingAnimation=heading.animate([
    {opacity:0,transform:'translateX(-6px)',offset:0},
    {opacity:0,transform:'translateX(-6px)',offset:.22},
    {opacity:1,transform:'translateX(0)',offset:1}
  ],controlTiming(CONTROL_MOTION.toolbar));
  function paint(t){
    const p=entering?t:1-t;
    groups.forEach(group=>{
      if(!group.single){
        const {piece,incoming,target}=group.pieces[0],r=target.rect;
        const size=.7+.3*p;
        Object.assign(piece.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',
          borderRadius:r.height/2+'px',background:target.background,opacity:String(p),transform:'scale('+size+')'});
        return;
      }
      const frames=capsuleGroupFrame(group.single.rect,group.targets.map(target=>target.rect),p);
      frames.forEach((frame,i)=>{
        const {piece,outgoing,incoming,target}=group.pieces[i],r=frame.rect;
        Object.assign(piece.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',
          borderRadius:frame.radii.map(v=>v+'px').join(' '),background:group.single.background,
          boxShadow:'0 4px 16px rgba(0,0,0,'+(.12*Math.min(1,p*2))+')'});
        const oldOpacity=1-capsuleMergeEase(p/.6),newOpacity=capsuleMergeEase((p-.25)/.65);
        Object.assign(outgoing.style,{left:(group.single.rect.x-frame.start.x)+'px',
          top:(r.height-group.single.rect.height)/2+'px'});
        outgoing.style.setProperty('opacity',String(oldOpacity),'important');
        Object.assign(incoming.style,{left:(r.width-target.rect.width)/2+'px',top:(r.height-target.rect.height)/2+'px'});
        incoming.style.setProperty('opacity',String(newOpacity),'important');
      });
    });
  }
  paint(0);
  runControlFrames({duration,paint,onFrame:id=>run.frame=id,
    finish:()=>{if(shortsToolbarRun===run)finishShortsToolbarTransition();}});
  run.timer=setTimeout(()=>{if(shortsToolbarRun===run)finishShortsToolbarTransition();},duration+100);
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
  run.animations.forEach(animation=>animation.cancel());
  run.pieces.forEach(piece=>piece.remove());
  screen.classList.remove('is-shorts-splitting');
  syncTabIndicator();
}
function captureShortsSplitTargets(){
  const targets=[controlRect(tabBar),controlRect(shortsContext),controlRect(shortsSearch)];
  if(targets.some(r=>!r.width||!r.height))return null;
  return {targets,copies:[shortsTab,shortsContext,shortsSearch].map(cloneControlVisual)};
}
// Общие ключевые кадры. direction:reverse разворачивает также easing
// и моменты появления контента, а не только геометрию.
function buildShortsSplit(source,destination,{host=controlLayer,reverse=false,duration=CONTROL_MOTION.layout}={}){
  if(!source||!destination)return null;
  const geometry=splitCapsuleGeometry(source.rect,destination.targets);
  const run={pieces:[],animations:[],timer:null};
  const timing=controlTiming(duration,{fill:'both',direction:reverse?'reverse':'normal'});
  geometry.forEach(({start,target},i)=>{
    const piece=document.createElement('div');
    piece.className='shorts-split-piece';
    piece.setAttribute('aria-hidden','true'); piece.inert=true;
    const radius=source.rect.height/2+'px';
    const initialRadius=i===0?radius+' 0 0 '+radius:i===2?'0 '+radius+' '+radius+' 0':'0';
    const frame=(r,borderRadius,shadow)=>({left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',borderRadius,boxShadow:shadow});
    const from=frame(start,initialRadius,'0 0 0 rgba(0,0,0,0)');
    const to=frame(target,target.height/2+'px','0 4px 16px rgba(0,0,0,.12)');
    Object.assign(piece.style,to);
    const old=cloneControlVisual(source.copy);
    old.classList.add('shorts-split-old');
    Object.assign(old.style,{left:(source.rect.x-start.x)+'px',width:source.rect.width+'px',height:source.rect.height+'px',opacity:'1',visibility:'visible',transition:'none',borderRadius:'0'});
    // Каждый сегмент несёт собственный фрагмент старого бара.
    piece.append(old);
    const next=document.createElement('div');
    next.className='shorts-split-new';
    Object.assign(next.style,{width:'100%',height:'100%',opacity:'0'});
    if(i===0){
      const button=cloneControlVisual(destination.copies[0]);
      button.inert=true;
      Object.assign(button.style,{position:'absolute',inset:'4px',width:'auto',height:'auto',background:'#eeeef0'});
      const label=button.querySelector('span');if(label)label.style.display='none';
      const svg=button.querySelector('svg');if(svg)svg.style.height='58%';
      next.append(button);
    }else{
      const copy=cloneControlVisual(destination.copies[i]);
      Object.assign(copy.style,{position:'absolute',inset:'0',width:'100%',height:'100%',
        opacity:'1',visibility:'visible',transform:'none',transition:'none',
        background:'transparent',boxShadow:'none',pointerEvents:'none'});
      next.append(copy);
    }
    piece.append(next); host.append(piece); run.pieces.push(piece);
    run.animations.push(piece.animate([from,to],timing));
    run.animations.push(old.animate([{opacity:1,offset:0},{opacity:0,offset:.55},{opacity:0,offset:1}],timing));
    run.animations.push(next.animate([{opacity:0,offset:0},{opacity:0,offset:.25},{opacity:1,offset:.85},{opacity:1,offset:1}],timing));
  });
  const clock=document.timeline?.currentTime;
  if(clock!=null)run.animations.forEach(animation=>{animation.startTime=clock;});
  return run;
}
function startShortsSplit(source){
  const run=buildShortsSplit(source,captureShortsSplitTargets());
  if(!run){screen.classList.remove('is-shorts-splitting');return;}
  shortsSplitRun=run;
  run.animations[0].onfinish=()=>{if(shortsSplitRun===run)finishShortsSplit();};
  run.timer=setTimeout(()=>{if(shortsSplitRun===run)finishShortsSplit();},CONTROL_MOTION.layout+90);
}


