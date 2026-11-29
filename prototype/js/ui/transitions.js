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

// Верхний тулбар: слияние двух капсул по той же mesh-модели, что и Shorts.
let searchToolbarMerge=null;
function captureSearchToolbarPair(){
  if(reduceMotion.matches)return null;
  const elements=[picker,notificationButton];
  const rects=elements.map(controlRect);
  if(rects.some(r=>!r.width||!r.height))return null;
  const copies=elements.map(cloneControlVisual);
  return {left:rects[0],right:rects[1],copies};
}
function finishSearchToolbarMerge(){
  const run=searchToolbarMerge;searchToolbarMerge=null;
  if(run){cancelAnimationFrame(run.frame);run.pieces.forEach(node=>node.remove());}
  screen.classList.remove('is-search-toolbar-merging','is-search-toolbar-splitting');
  searchPanel.inert=false;
}
function completeSearchToolbarMerge(){
  const opening=searchToolbarMerge?.opening;
  finishSearchToolbarMerge();
  if(opening&&navigation.searching&&!navigation.resultsShown&&searchKeyboardOpen&&!navigation.videoOpen&&!navigation.videoClosing)searchInput.focus({preventScroll:true});
}
function animateSearchToolbarPair(pair,bar,opening){
  if(!pair||!bar.width||!bar.height)return false;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.classList.add('search-toolbar-mesh');svg.setAttribute('viewBox','0 0 '+screen.clientWidth+' '+screen.clientHeight);
  svg.setAttribute('aria-hidden','true');svg.inert=true;
  const shape=document.createElementNS(ns,'path');shape.setAttribute('fill','#fff');svg.append(shape);controlLayer.append(svg);
  const copies=pair.copies;
  copies.forEach(copy=>{copy.classList.add('search-toolbar-copy');Object.assign(copy.style,{display:'flex',position:'absolute',right:'auto',maxWidth:'none',visibility:'visible',transition:'none',background:'transparent',boxShadow:'none',pointerEvents:'none'});controlLayer.append(copy);});
  const run={pieces:[svg,...copies],frame:0,opening};searchToolbarMerge=run;
  if(opening)searchPanel.inert=true;
  const mesh=createCapsuleMergeMesh();
  if(!opening)mesh.forEach(node=>node.height=1);
  screen.classList.add(opening?'is-search-toolbar-merging':'is-search-toolbar-splitting');
  function draw(t,dt){
    const p=opening?t:1-t;
    const g=capsuleMergeFrame(pair,bar,p,mesh);
    stepCapsuleMergeMesh(mesh,capsuleMergeEase((g.contact-.03)/.78),dt*CONTROL_MOTION.merge/CONTROL_MOTION.searchMerge);
    const frame=capsuleMergeFrame(pair,bar,p,mesh);
    shape.setAttribute('d',frame.path);
    copies.forEach((copy,i)=>{
      const rect=i?frame.right:frame.left;
      Object.assign(copy.style,{left:(i?rect.x+rect.width-pair.right.width:rect.x)+'px',top:rect.y+'px',width:(i?pair.right.width:pair.left.width)+'px',height:rect.height+'px',opacity:String(1-capsuleMergeEase(p/.48))});
    });
    // Не гасим оболочку до передачи реальному полю: иначе образуется пустой кадр.
    svg.style.opacity='1';
  }
  draw(0,0);
  runControlFrames({duration:CONTROL_MOTION.searchMerge,easing:t=>t,paint:draw,onFrame:id=>run.frame=id,finish:completeSearchToolbarMerge});
  return true;
}
// Если пары нет (например, в Shorts), растёт декоративная оболочка.
// Поле ввода всё равно становится видимым и активным только по завершении.
function animateSingleSearchShell(before){
  if(reduceMotion.matches)return false;
  const bar=controlRect(searchPanel);
  if(!bar.width||!bar.height)return false;
  const source=before.category||before.bell;
  const root=controlLayer.getBoundingClientRect();
  const from=source?{x:source.left-root.left,y:bar.y,width:source.width,height:bar.height}
    :{x:bar.x+bar.width-bar.height,y:bar.y,width:bar.height,height:bar.height};
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.classList.add('search-toolbar-mesh');svg.setAttribute('viewBox','0 0 '+screen.clientWidth+' '+screen.clientHeight);
  svg.setAttribute('aria-hidden','true');svg.inert=true;
  const shape=document.createElementNS(ns,'path');shape.setAttribute('fill','#fff');svg.append(shape);controlLayer.append(svg);
  const run={pieces:[svg],frame:0,opening:true};searchToolbarMerge=run;
  screen.classList.add('is-search-toolbar-merging');searchPanel.inert=true;
  const paint=p=>{const rect=Object.fromEntries(['x','y','width','height'].map(k=>[k,from[k]+(bar[k]-from[k])*p]));shape.setAttribute('d',capsulePath(rect));};
  paint(0);
  runControlFrames({duration:CONTROL_MOTION.searchMerge,paint,onFrame:id=>run.frame=id,finish:completeSearchToolbarMerge});
  return true;
}
function animateSearchTransition(before,opening,pair,fieldBefore){
  if(opening)return animateSearchToolbarPair(pair,controlRect(searchPanel),true)||animateSingleSearchShell(before);
  if(fieldBefore&&!reduceMotion.matches){
    const target=captureSearchToolbarPair();
    if(!animateSearchToolbarPair(target,fieldBefore,false)&&!picker.hidden)animateCapsule(picker,before.field,CONTROL_MOTION.searchMerge,false);
  }
  return false;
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


// ===== РАСКРЫТИЕ SHORTS: ДВЕ КАПСУЛЫ СХОДЯТСЯ В ЦЕНТРЕ =====
// Декоративные копии не перехватывают касания. Реальный бар сразу получает
// конечную геометрию, поэтому удержание и выбор вкладки работают и во время перехода.
let shortsNavRevealRun = null;

function captureShortsNavReveal() {
  if (reduceMotion.matches || typeof requestAnimationFrame !== 'function') return null;
  const left = controlRect(tabBar), right = controlRect(shortsAudio);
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
  }
  if (screen.classList.contains('is-shorts-nav-revealing')) {
    screen.classList.remove('is-shorts-nav-revealing');
    syncTabIndicator();
  }
}

function startShortsNavReveal(source){
  shortsNavRevealRun=startControlMerge({source,bar:controlRect(tabBar),finalElement:tabBar,
    edges:[{element:shortsTab,inset:4,background:'#eeeeef',iconHeight:'58%'},{element:shortsAudio,inset:0,background:'transparent',iconHeight:'48%'}],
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
function startShortsSplit(source) {
  // Класс is-shorts-splitting отключает обычные переходы реальных
  // элементов. Читаем конечные размеры и строим единый переход.
  const targets=[controlRect(tabBar),controlRect(shortsContext),controlRect(shortsAudio)];
  if(targets.some(r=>!r.width||!r.height)){
    screen.classList.remove('is-shorts-splitting'); return;
  }
  const geometry=splitCapsuleGeometry(source.rect,targets);
  const run={pieces:[],animations:[],timer:null};
  shortsSplitRun=run;
  const timing=controlTiming(CONTROL_MOTION.layout,{fill:'both'});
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
    Object.assign(old.style,{left:(source.rect.x-start.x)+'px',width:source.rect.width+'px',height:source.rect.height+'px',opacity:'1',transition:'none',borderRadius:'0'});
    // Каждый сегмент несёт собственный фрагмент старого бара.
    piece.append(old);
    const next=document.createElement('div');
    next.className='shorts-split-new';
    Object.assign(next.style,{width:'100%',height:'100%',opacity:'0'});
    if(i===0){
      const button=cloneControlVisual(shortsTab);
      button.inert=true;
      Object.assign(button.style,{position:'absolute',inset:'4px',width:'auto',height:'auto',background:'#eeeef0'});
      const label=button.querySelector('span');if(label)label.style.display='none';
      const svg=button.querySelector('svg');if(svg)svg.style.height='58%';
      next.append(button);
    }else{
      const copy=cloneControlVisual(i===1?shortsContext:shortsAudio);
      Object.assign(copy.style,{position:'absolute',inset:'0',width:'100%',height:'100%',
        opacity:'1',visibility:'visible',transform:'none',transition:'none',
        background:'transparent',boxShadow:'none',pointerEvents:'none'});
      next.append(copy);
    }
    piece.append(next); controlLayer.append(piece); run.pieces.push(piece);
    run.animations.push(piece.animate([from,to],timing));
    run.animations.push(old.animate([{opacity:1,offset:0},{opacity:0,offset:.55},{opacity:0,offset:1}],timing));
    run.animations.push(next.animate([{opacity:0,offset:0},{opacity:0,offset:.25},{opacity:1,offset:.85},{opacity:1,offset:1}],timing));
  });
  const main=run.animations[0];
  main.onfinish=()=>{if(shortsSplitRun===run)finishShortsSplit();};
  run.timer=setTimeout(()=>{if(shortsSplitRun===run)finishShortsSplit();},450);
}


