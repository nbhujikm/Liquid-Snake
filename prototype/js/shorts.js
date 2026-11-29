// Liquid Snake — Вертикальная лента Shorts, управление и пропорциональное разделение бара.


// Правая кнопка доступна только в компактном состоянии, когда
// настоящая пятая вкладка скрыта. В расширенном баре поиск остаётся обычной вкладкой.
function syncShortsSearchButton(covered = searching || notificationsOpen || closingNotifications) {
  const visible = screen.classList.contains('is-shorts') &&
    !screen.classList.contains('is-shorts-nav-open') && !covered;
  if (!visible && shortsSearch === document.activeElement && !searching)
    shortsTab.focus({preventScroll:true});
  shortsSearch.inert = !visible;
  shortsSearch.setAttribute('aria-hidden', String(!visible));
}

// Поиск перекрывает Shorts, но не меняет текущий ролик и навигацию.
// В поиске доступна общая навигация из пяти вкладок.
function syncShortsSearchAccess(covered) {
  const active = screen.classList.contains('is-shorts');
  const expanded = screen.classList.contains('is-shorts-nav-open');
  for (const element of [shortsPlayer, shortsControls, shortsContext]) {
    element.inert = !active || covered;
    element.setAttribute('aria-hidden', String(!active || covered));
  }
  shortsProgress.disabled = !active || covered;
  syncShortsSearchButton(covered);
  tabButtons.forEach(tab => {
    const invisible = active && !expanded && !searching && tab !== shortsTab;
    tab.inert = invisible;
    if (invisible) tab.setAttribute('aria-hidden','true');
    else tab.removeAttribute('aria-hidden');
  });
  if (active && searching) {
    shortsTab.removeAttribute('aria-expanded');
    shortsTab.removeAttribute('aria-label');
  } else if (active) {
    shortsTab.setAttribute('aria-expanded', String(expanded));
    shortsTab.setAttribute('aria-label', expanded ? 'Shorts — свернуть навигацию' : 'Shorts — раскрыть навигацию');
  }
  syncTabIndicator();
}

// ===== РАСКРЫТИЕ SHORTS: ДВЕ КАПСУЛЫ СХОДЯТСЯ В ЦЕНТРЕ =====
// Декоративные копии не перехватывают касания. Реальный бар сразу получает
// конечную геометрию, поэтому удержание и выбор вкладки работают и во время перехода.
let shortsNavRevealRun = null;

function shortsNavRevealGeometry(left, right, bar) {
  const half = bar.width / 2;
  return [
    { start: left, target: { x: bar.x, y: bar.y, width: half + .5, height: bar.height } },
    { start: right, target: { x: bar.x + half - .5, y: bar.y, width: half + .5, height: bar.height } }
  ];
}

function captureShortsNavReveal() {
  if (reduceMotion.matches || typeof tabBar.animate !== 'function') return null;
  const left = splitRect(tabBar), right = splitRect(shortsSearch);
  if (!left.width || !right.width || !left.height || !right.height) return null;
  return { left, right };
}

function finishShortsNavReveal() {
  const run = shortsNavRevealRun;
  shortsNavRevealRun = null;
  if (run) {
    clearTimeout(run.timer);
    run.animations.forEach(animation => animation.cancel());
    run.pieces.forEach(piece => piece.remove());
  }
  if (screen.classList.contains('is-shorts-nav-revealing')) {
    screen.classList.remove('is-shorts-nav-revealing');
    syncTabIndicator();
  }
}

function startShortsNavReveal(source) {
  const bar = splitRect(tabBar);
  if (!bar.width || !bar.height) { finishShortsNavReveal(); return; }
  const geometry = shortsNavRevealGeometry(source.left, source.right, bar);
  const run = { pieces: [], animations: [], timer: null };
  shortsNavRevealRun = run;
  const timing = { duration: 360, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'both' };
  geometry.forEach(({start,target}, i) => {
    const piece = document.createElement('div');
    piece.className = 'shorts-nav-reveal-piece';
    piece.inert = true;
    piece.setAttribute('aria-hidden','true');
    const radius = target.height / 2 + 'px';
    const endRadius = i === 0 ? radius + ' 0 0 ' + radius : '0 ' + radius + ' ' + radius + ' 0';
    const frame = (r, borderRadius) => ({
      left:r.x+'px', top:r.y+'px', width:r.width+'px', height:r.height+'px', borderRadius
    });
    const from = frame(start, start.height / 2 + 'px');
    const to = frame(target, endRadius);
    Object.assign(piece.style,to);

    // Сохраняем исходные иконки по краям, пока капсулы растут навстречу.
    const old = cleanSplitClone(i === 0 ? shortsTab : shortsSearch);
    old.classList.add('shorts-nav-reveal-old');
    Object.assign(old.style,{
      position:'absolute', top:'0', bottom:'0', left:i===0?'0':'auto', right:i===0?'auto':'0',
      width:start.width+'px', height:'100%', opacity:'1', visibility:'visible',
      transform:'none', transition:'none', background:'transparent', boxShadow:'none', padding:'4px'
    });
    const label=old.querySelector('span'); if(label) label.style.display='none';
    const svg=old.querySelector('svg'); if(svg) svg.style.height=i===0?'58%':'48%';
    if(i===0) old.style.background='#eeeeef';

    // Две обрезанные копии конечного бара складываются в один непрерывный бар.
    // Правая копия закреплена по правой границе, левая — по левой.
    const next = cleanSplitClone(tabBar);
    next.classList.add('shorts-nav-reveal-next');
    Object.assign(next.style,{
      position:'absolute',top:'0',left:i===0?'0':'auto',right:i===0?'auto':'0',
      width:bar.width+'px',height:'100%',opacity:'0',transition:'none',
      boxShadow:'none',background:'transparent'
    });
    const selection=next.querySelector('.tab-selection');
    if(selection) selection.style.transition='none';
    piece.append(old,next);
    screen.append(piece);
    run.pieces.push(piece);
    run.animations.push(piece.animate([from,to],timing));
    run.animations.push(old.animate([{opacity:1,offset:0},{opacity:1,offset:.18},{opacity:0,offset:.58},{opacity:0,offset:1}],timing));
    run.animations.push(next.animate([{opacity:0,offset:0},{opacity:0,offset:.48},{opacity:1,offset:.9},{opacity:1,offset:1}],timing));
  });
  run.animations[0].onfinish=()=>{if(shortsNavRevealRun===run)finishShortsNavReveal();};
  run.timer=setTimeout(()=>{if(shortsNavRevealRun===run)finishShortsNavReveal();},450);
}

// Один и тот же бар используется в свёрнутом и раскрытом положении.
function setShortsNavigation(open) {
  const active = screen.classList.contains('is-shorts');
  const expanded = active && open;
  const wasExpanded = screen.classList.contains('is-shorts-nav-open');
  if (expanded && !wasExpanded) finishShortsSplit();
  if (!expanded) finishShortsNavReveal();
  const source = expanded && !wasExpanded && !searching ? captureShortsNavReveal() : null;
  if (source) screen.classList.add('is-shorts-nav-revealing');
  screen.classList.toggle('is-shorts-nav-open', expanded);
  syncShortsSearchButton();
  tabButtons.forEach(tab => {
    const invisible = active && !expanded && tab !== shortsTab;
    if (invisible && tab.contains(document.activeElement)) shortsTab.focus({preventScroll:true});
    tab.inert = invisible;
    if (invisible) tab.setAttribute('aria-hidden','true');
    else tab.removeAttribute('aria-hidden');
  });
  if (active) {
    shortsTab.setAttribute('aria-expanded', String(expanded));
    shortsTab.setAttribute('aria-label', expanded ? 'Shorts — свернуть навигацию' : 'Shorts — раскрыть навигацию');
  } else {
    shortsTab.removeAttribute('aria-expanded');
    shortsTab.removeAttribute('aria-label');
  }
  syncTabIndicator();
  if (source) startShortsNavReveal(source);
}

// ===== ПРОПОРЦИОНАЛЬНОЕ РАЗДЕЛЕНИЕ БАРА ПРИ ВХОДЕ В SHORTS =====
// Сумма ширин сегментов в первом кадре равна исходной ширине бара.
// Доли определены реальными конечными размерами, а не количеством вкладок.
function shortsSplitGeometry(source, targets) {
  const total = targets.reduce((sum,r)=>sum+r.width,0);
  let x = source.x;
  return targets.map((target,i)=>{
    const width = i===targets.length-1 ? source.x+source.width-x : source.width*target.width/total;
    const start = {x,y:source.y,width,height:source.height};
    x += width;
    return {start,target};
  });
}

function splitRect(element) {
  const r=element.getBoundingClientRect(), root=screen.getBoundingClientRect();
  return {x:r.left-root.left,y:r.top-root.top,width:r.width,height:r.height};
}
// Декоративные копии не участвуют в обработке касаний и не дублируют ID.
function cleanSplitClone(element) {
  const copy=element.cloneNode(true);
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach(node=>{
    const old=node.id, fresh='split-'+old;
    node.id=fresh;
    copy.querySelectorAll('[fill]').forEach(child=>{
      if(child.getAttribute('fill')==='url(#'+old+')')child.setAttribute('fill','url(#'+fresh+')');
    });
  });
  copy.querySelectorAll('[aria-controls]').forEach(node=>node.removeAttribute('aria-controls'));
  copy.removeAttribute('aria-controls');
  copy.inert=true; copy.setAttribute('aria-hidden','true');
  return copy;
}
function captureShortsSplitSource() {
  if (reduceMotion.matches || typeof tabBar.animate !== 'function') return null;
  const rect=splitRect(tabBar);
  if (!rect.width || !rect.height) return null;
  const copy=cleanSplitClone(tabBar);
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
  const targets=[splitRect(tabBar),splitRect(shortsContext),splitRect(shortsSearch)];
  if(targets.some(r=>!r.width||!r.height)){
    screen.classList.remove('is-shorts-splitting'); return;
  }
  const geometry=shortsSplitGeometry(source.rect,targets);
  const run={pieces:[],animations:[],timer:null};
  shortsSplitRun=run;
  const timing={duration:360,easing:'cubic-bezier(.4,0,.2,1)',fill:'both'};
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
    const old=cleanSplitClone(source.copy);
    old.classList.add('shorts-split-old');
    Object.assign(old.style,{left:(source.rect.x-start.x)+'px',width:source.rect.width+'px',height:source.rect.height+'px',opacity:'1',transition:'none',borderRadius:'0'});
    // Каждый сегмент несёт собственный фрагмент старого бара.
    piece.append(old);
    const next=document.createElement('div');
    next.className='shorts-split-new';
    Object.assign(next.style,{width:'100%',height:'100%',opacity:'0'});
    if(i===0){
      const button=cleanSplitClone(shortsTab);
      button.inert=true;
      Object.assign(button.style,{position:'absolute',inset:'4px',width:'auto',height:'auto',background:'#eeeef0'});
      const label=button.querySelector('span');if(label)label.style.display='none';
      const svg=button.querySelector('svg');if(svg)svg.style.height='58%';
      next.append(button);
    }else{
      const copy=cleanSplitClone(i===1?shortsContext:shortsSearch);
      Object.assign(copy.style,{position:'absolute',inset:'0',width:'100%',height:'100%',
        opacity:'1',visibility:'visible',transform:'none',transition:'none',
        background:'transparent',boxShadow:'none',pointerEvents:'none'});
      next.append(copy);
    }
    piece.append(next); screen.append(piece); run.pieces.push(piece);
    run.animations.push(piece.animate([from,to],timing));
    run.animations.push(old.animate([{opacity:1,offset:0},{opacity:0,offset:.55},{opacity:0,offset:1}],timing));
    run.animations.push(next.animate([{opacity:0,offset:0},{opacity:0,offset:.25},{opacity:1,offset:.85},{opacity:1,offset:1}],timing));
  });
  const main=run.animations[0];
  main.onfinish=()=>{if(shortsSplitRun===run)finishShortsSplit();};
  run.timer=setTimeout(()=>{if(shortsSplitRun===run)finishShortsSplit();},450);
}


// Прогресс не зависит от положения или ширины контекстной капсулы.
function paintShortsProgress() {
  shortsFill.style.width = (shortsElapsed / 30 * 100) + '%';
  shortsProgress.value = String(shortsElapsed);
}
function tickShorts(now) {
  if (!screen.classList.contains('is-shorts')) return;
  if (!searching && shortsPreviousTime && shortsSeekPointer === null)
    shortsElapsed = (shortsElapsed + Math.min(.1,(now - shortsPreviousTime) / 1000)) % 30;
  shortsPreviousTime = now;
  paintShortsProgress();
  shortsFrame = requestAnimationFrame(tickShorts);
}
function stopShortsSeek() {
  const pointer = shortsSeekPointer;
  shortsSeekPointer = null;
  if (pointer !== null && shortsProgress.hasPointerCapture(pointer)) shortsProgress.releasePointerCapture(pointer);
  screen.classList.remove('is-shorts-scrubbing');
  shortsPreviousTime = 0;
}
function setShortsMode(active) {
  const previous = screen.classList.contains('is-shorts');
  if (previous === active) return;
  if (!active) { finishShortsSplit(); finishShortsNavReveal(); }
  // Смена класса возвращает контекст под навигацию; visibility скрывается только по окончании.
  resetShortsFeedGesture();
  screen.classList.toggle('is-shorts', active);
  setShortsNavigation(false);
  for (const element of [shortsPlayer, shortsControls, shortsContext]) {
    element.inert = !active;
    element.setAttribute('aria-hidden', String(!active));
  }
  shortsProgress.disabled = !active;
  cancelAnimationFrame(shortsFrame);
  stopShortsSeek();
  clearTimeout(shortsFeedbackTimer);
  shortsFeedback.hidden = true;
  if (active) {
    shortsElapsed = 0;
    paintShortsProgress();
    shortsFrame = requestAnimationFrame(tickShorts);
  }
}
function seekShorts(x) {
  const r = shortsTrack.getBoundingClientRect();
  shortsElapsed = Math.max(0, Math.min(30, (x - r.left) / Math.max(1,r.width) * 30));
  paintShortsProgress();
}


// Локальные состояния кнопок из черновика. Сетевой слой пока не подключён.
function showShortsFeedback(message) {
  clearTimeout(shortsFeedbackTimer);
  shortsFeedback.textContent = message;
  shortsFeedback.hidden = false;
  shortsFeedbackTimer = setTimeout(() => shortsFeedback.hidden = true, 1600);
}

// ===== ВЕРТИКАЛЬНАЯ ЛЕНТА SHORTS =====
// Все шесть изображений сохраняют свои пропорции; двигаются полноэкранные
// страницы, а не сами видеокадры. Навигация и контекст закреплены отдельно.
function clampShortsIndex(index, count) {
  return Math.max(0,Math.min(count-1,index));
}
function shortsSwipeStep(dx, dy, elapsed, height) {
  if (Math.abs(dy) <= Math.abs(dx) || Math.abs(dy)<24) return 0;
  const distance = Math.abs(dy);
  return distance >= Math.min(100,height*.14) || distance/Math.max(1,elapsed) >= .5
    ? (dy<0 ? 1 : -1) : 0;
}
function paintShortsFeed(offset = 0) {
  shortsFeedTrack.style.transform = 'translate3d(0,calc(' + (-shortsClipIndex*100) + '% + ' + offset + 'px),0)';
}
function renderShortsClipActions(saveOld, target) {
  for (const action of ['like','save']) {
    const button = shortsControls.querySelector('[data-shorts-action="'+action+'"]');
    if (saveOld) shortsClipStates[shortsClipIndex][action] = button.getAttribute('aria-pressed') === 'true';
    const active = shortsClipStates[target][action];
    button.setAttribute('aria-pressed',String(active));
    button.querySelector('strong').textContent = String((action === 'like' ? 962 : 89) + Number(active));
    button.setAttribute('aria-label',action === 'like' ? (active ? 'Убрать лайк' : 'Поставить лайк') : (active ? 'Убрать из сохранённых' : 'Сохранить'));
  }
}
// При осознанной прокрутке возвращаем разделённую навигацию.
// Не трогаем её при тапах, перемотке и горизонтальных жестах.
function collapseShortsNavigationForScroll() {
  if (screen.classList.contains('is-shorts') && screen.classList.contains('is-shorts-nav-open'))
    setShortsNavigation(false);
}
function changeShortsClip(step) {
  if (step) collapseShortsNavigationForScroll();
  const target = clampShortsIndex(shortsClipIndex+step, shortsFormatOrder.length);
  if (target === shortsClipIndex) { paintShortsFeed(); return false; }
  stopShortsSeek();
  renderShortsClipActions(true,target);
  shortsClipIndex = target;
  for (const [i,slide] of Array.from(shortsFeedTrack.children).entries()) {
    slide.setAttribute('aria-hidden',String(i !== target));
  }
  shortsElapsed = 0; shortsPreviousTime = 0; paintShortsProgress();
  clearTimeout(shortsFeedbackTimer); shortsFeedback.hidden = true;
  paintShortsFeed();
  return true;
}
function resetShortsFeedGesture() {
  const state = shortsFeedGesture;
  shortsFeedGesture = null;
  if (state && shortsPlayer.hasPointerCapture(state.id)) shortsPlayer.releasePointerCapture(state.id);
  shortsFeedTrack.classList.remove('is-dragging');
  paintShortsFeed();
  clearTimeout(shortsWheelTimer);
  shortsWheelTimer = null; shortsWheelTravel = 0; shortsWheelLocked = false;
}

// Колесо мыши и трекпад: одна страница за серию импульсов одного жеста.
function onShortsWheel(event) {
  if (!screen.classList.contains('is-shorts') || searching) return;
  event.preventDefault();
  if (shortsFeedGesture) return;
  clearTimeout(shortsWheelTimer);
  shortsWheelTimer=setTimeout(()=>{shortsWheelTravel=0;shortsWheelLocked=false;},180);
  if (shortsWheelLocked || Math.abs(event.deltaX)>Math.abs(event.deltaY)) return;
  const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?screen.clientHeight:1);
  shortsWheelTravel+=delta;
  if (Math.abs(shortsWheelTravel)>=35) {
    shortsWheelLocked=true;
    changeShortsClip(Math.sign(shortsWheelTravel));
  }
}

// Подключается из app.js в исходном порядке инициализации.
function initShortsSearch() {
  shortsSearch.addEventListener('click', () => {
    if (!shortsSearch.inert) activateTab(searchTab);
  });

}

// Подключается из app.js в исходном порядке инициализации.
function initShortsSplitResize() {
  window.addEventListener('resize',()=>{ finishShortsSplit(); finishShortsNavReveal(); });
}

// Подключается из app.js в исходном порядке инициализации.
function initShortsProgress() {
  shortsProgress.addEventListener('input', () => { shortsElapsed = Number(shortsProgress.value); paintShortsProgress(); });
  shortsProgress.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || shortsSeekPointer !== null || !screen.classList.contains('is-shorts')) return;
    event.preventDefault();
    shortsSeekPointer = event.pointerId;
    shortsProgress.setPointerCapture(event.pointerId);
    screen.classList.add('is-shorts-scrubbing');
    seekShorts(event.clientX);
  });
  shortsProgress.addEventListener('pointermove', event => { if (shortsSeekPointer === event.pointerId) seekShorts(event.clientX); });
  shortsProgress.addEventListener('pointerup', event => { if (shortsSeekPointer === event.pointerId) { seekShorts(event.clientX); stopShortsSeek(); } });
  for (const eventName of ['pointercancel','lostpointercapture']) shortsProgress.addEventListener(eventName, event => {
    if (shortsSeekPointer === event.pointerId) stopShortsSeek();
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initShortsSubscribe() {
  shortsSubscribe.addEventListener('click', () => {
    const active = shortsSubscribe.getAttribute('aria-pressed') !== 'true';
    shortsSubscribe.setAttribute('aria-pressed',String(active));
    shortsSubscribe.textContent = active ? 'Вы подписаны' : 'Подписаться';
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initShortsActions() {
  shortsFilters.forEach(button => button.addEventListener('click', () => {
    const active = button.getAttribute('aria-pressed') !== 'true';
    shortsFilters.forEach(item => item.setAttribute('aria-pressed',String(item === button && active)));
    showShortsFeedback(active ? button.textContent.trim() + ' — тестовая категория' : 'Все Shorts');
  }));
  shortsControls.querySelectorAll('[data-shorts-action]').forEach(button => button.addEventListener('click', () => {
    const action = button.dataset.shortsAction;
    if (action === 'back') { activateTab(shortsHomeTab); return; }
    if (['like','save','sound'].includes(action)) {
      const active = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed',String(active));
      if (action === 'sound') {
        button.setAttribute('aria-label',active ? 'Включить звук' : 'Выключить звук');
        button.querySelector('svg').innerHTML = active
          ? '<path d="M3 9h4l5-4v14l-5-4H3zM16 9l5 6m0-6-5 6"/>'
          : '<path d="M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/>';
      } else {
        button.querySelector('strong').textContent = String((action === 'like' ? 962 : 89) + Number(active));
        button.setAttribute('aria-label', action === 'like' ? (active ? 'Убрать лайк' : 'Поставить лайк') : (active ? 'Убрать из сохранённых' : 'Сохранить'));
      }
      return;
    }
    showShortsFeedback({comments:'Комментарии — пока заглушка',share:'Поделиться — заглушка',remix:'Ремикс — заглушка',settings:'Настройки Shorts — заглушка'}[action]);
  }));
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !screen.classList.contains('is-shorts')) return;
    if (screen.classList.contains('is-shorts-nav-open')) setShortsNavigation(false);
    else activateTab(shortsHomeTab);
  });

}

// Подключается из app.js в исходном порядке инициализации.
function initShortsFramesAndSwipe() {
  shortsFormatOrder.forEach((format,i) => {
    const slide = document.createElement('div');
    slide.className = 'shorts-feed-slide';
    slide.setAttribute('aria-hidden',String(i !== 0));
    const image = document.createElement('img');
    image.className = 'shorts-test-frame';
    image.src = makeShortsTestFrame(format);
    image.alt = 'Тестовый видеокадр '+format;
    image.draggable = false;
    slide.appendChild(image);
    shortsFeedTrack.appendChild(slide);
  });
  paintShortsFeed();

  shortsPlayer.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || shortsFeedGesture ||
        !screen.classList.contains('is-shorts') || event.target.closest('button,input') ||
        shortsSeekPointer !== null) return;
    shortsFeedGesture = {id:event.pointerId,x:event.clientX,y:event.clientY,start:performance.now(),dragging:false};
    shortsPlayer.setPointerCapture(event.pointerId);
  });
  shortsPlayer.addEventListener('pointermove', event => {
    const s = shortsFeedGesture;
    if (!s || s.id !== event.pointerId) return;
    const dx=event.clientX-s.x,dy=event.clientY-s.y;
    if (!s.dragging) {
      if (Math.abs(dx)>10 && Math.abs(dx)>=Math.abs(dy)) { resetShortsFeedGesture(); return; }
      if (Math.abs(dy)<8 || Math.abs(dy)<=Math.abs(dx)) return;
      s.dragging = true;
      shortsFeedTrack.classList.add('is-dragging');
      // Сворачиваем уже в начале вертикального свайпа, пока кадр следует за пальцем.
      collapseShortsNavigationForScroll();
    }
    const edge = (shortsClipIndex===0 && dy>0) || (shortsClipIndex===shortsFormatOrder.length-1 && dy<0);
    const offset = Math.max(-screen.clientHeight,Math.min(screen.clientHeight,dy));
    paintShortsFeed(edge ? offset*.23 : offset);
  });
  shortsPlayer.addEventListener('pointerup', event => {
    const s=shortsFeedGesture;
    if (!s || s.id!==event.pointerId) return;
    const dx=event.clientX-s.x,dy=event.clientY-s.y;
    const step=s.dragging ? shortsSwipeStep(dx,dy,performance.now()-s.start,screen.clientHeight) : 0;
    shortsFeedGesture=null;
    shortsFeedTrack.classList.remove('is-dragging');
    // Сначала фиксируем последний кадр перетаскивания, затем доводим страницу.
    void shortsFeedTrack.offsetHeight;
    changeShortsClip(step);
    if (shortsPlayer.hasPointerCapture(s.id)) shortsPlayer.releasePointerCapture(s.id);
  });
  for (const name of ['pointercancel','lostpointercapture']) shortsPlayer.addEventListener(name,event => {
    if (shortsFeedGesture?.id===event.pointerId) resetShortsFeedGesture();
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initShortsWheelAndKeys() {
  shortsPlayer.addEventListener('wheel',onShortsWheel,{passive:false});
  shortsControls.addEventListener('wheel',onShortsWheel,{passive:false});
  shortsPlayer.addEventListener('keydown',event=>{
    if (event.target!==shortsPlayer || !['ArrowDown','ArrowUp','PageDown','PageUp'].includes(event.key)) return;
    event.preventDefault();
    changeShortsClip(['ArrowDown','PageDown'].includes(event.key)?1:-1);
  });
  window.addEventListener('blur',resetShortsFeedGesture);
}
