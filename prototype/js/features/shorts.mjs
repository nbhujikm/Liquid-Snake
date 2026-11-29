import {setSurfaceAccessible} from '../dom/layers.mjs';

// Each instance owns its local state; other systems are supplied as ports.
export function createShortsFeature({document,window,performance,screen,shortsSearch,shortsTab,tabButtons,shortsPlayer,shortsControls,shortsContext,shortsProgress,shortsFill,shortsTrack,shortsFeedback,shortsFeedTrack,shortsSubscribe,shortsFilters,searchTab,navigation,isClosingNotifications,shortsFormatOrder,makeShortsTestFrame,requestAnimationFrame,cancelAnimationFrame,setTimeout,clearTimeout,state:playbackState,finishShortsSplit,finishShortsNavReveal,captureShortsNavReveal,setLayoutState,syncTabIndicator,startShortsNavReveal,renderScreenState,activateTab,finishShortsToolbarTransition,closeShortsModal}){
let shortsFrame=0,shortsPreviousTime=0,shortsSeekPointer=null,shortsFeedbackTimer=null,shortsFeedGesture=null,shortsWheelTimer=null,shortsWheelTravel=0,shortsWheelLocked=false;
const shortsClipStates=shortsFormatOrder.map(()=>({like:false,save:false}));
// Liquid Snake — Вертикальная лента Shorts, управление и пропорциональное разделение бара.


// Правая кнопка доступна только в компактном состоянии, когда
// настоящая пятая вкладка скрыта. В расширенном баре поиск остаётся обычной вкладкой.
function syncShortsSearchButton(covered = navigation.searching || navigation.notificationsOpen || isClosingNotifications()) {
  const visible = screen.classList.contains('is-shorts') &&
    !screen.classList.contains('is-shorts-nav-open') && !covered;
  if (!visible && shortsSearch === document.activeElement && !navigation.searching)
    shortsTab.focus({preventScroll:true});
  setSurfaceAccessible(shortsSearch,visible);
}

// Общая операция для обеих веток раскладки. Сначала разрешаем видимые
// вкладки, затем снимаем фокус со скрываемых — даже если focus() не сработал.
// Поиск перекрывает Shorts, но не меняет текущий ролик и навигацию.
// В поиске доступна общая навигация из четырёх вкладок.
function syncShortsSearchAccess(covered) {
  const active = screen.classList.contains('is-shorts');
  const expanded = screen.classList.contains('is-shorts-nav-open');
  for (const element of [shortsPlayer, shortsControls, shortsContext]) {
    setSurfaceAccessible(element,active&&!covered);
  }
  shortsProgress.disabled = !active || covered;
  syncShortsSearchButton(covered);
  syncTabAccessibility(active&&!expanded&&!navigation.searching);
  if (active && navigation.searching) {
    shortsTab.removeAttribute('aria-expanded');
    shortsTab.removeAttribute('aria-label');
  } else if (active) {
    shortsTab.setAttribute('aria-expanded', String(expanded));
    shortsTab.setAttribute('aria-label', expanded ? 'Shorts — свернуть навигацию' : 'Shorts — раскрыть навигацию');
  }
  syncTabIndicator();
}

// Один и тот же бар используется в свёрнутом и раскрытом положении.
function setShortsNavigation(open) {
  const active = screen.classList.contains('is-shorts');
  const expanded = active && open;
  const wasExpanded = screen.classList.contains('is-shorts-nav-open');
  if (expanded && !wasExpanded) finishShortsSplit();
  if (!expanded) finishShortsNavReveal();
  const source = expanded && !wasExpanded && !navigation.searching ? captureShortsNavReveal() : null;
  if (source) screen.classList.add('is-shorts-nav-revealing');
  setLayoutState({shortsExpanded:expanded});
  syncShortsSearchButton();
  syncTabAccessibility(active&&!expanded);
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

// Прогресс не зависит от положения или ширины контекстной капсулы.
function paintShortsProgress() {
  shortsFill.style.width = (playbackState.shortsElapsed / 30 * 100) + '%';
  shortsProgress.value = String(playbackState.shortsElapsed);
}
function tickShorts(now) {
  if (!screen.classList.contains('is-shorts')) return;
  if (screen.dataset.mediaOwner==='shorts' && shortsPreviousTime && shortsSeekPointer === null)
    playbackState.shortsElapsed = (playbackState.shortsElapsed + Math.min(.1,(now - shortsPreviousTime) / 1000)) % 30;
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
function setShortsMode(active, previous = screen.classList.contains('is-shorts')) {
  if (previous === active) return;
  if (!active) { finishShortsSplit(); finishShortsNavReveal(); }
  // Смена класса возвращает контекст под навигацию; visibility скрывается только по окончании.
  resetShortsFeedGesture();
  renderScreenState();
  setShortsNavigation(false);
  for (const element of [shortsPlayer, shortsControls, shortsContext]) {
    setSurfaceAccessible(element,active);
  }
  shortsProgress.disabled = !active;
  cancelAnimationFrame(shortsFrame);
  stopShortsSeek();
  clearTimeout(shortsFeedbackTimer);
  shortsFeedback.hidden = true;
  if (active) {
    playbackState.shortsElapsed = 0;
    paintShortsProgress();
    shortsFrame = requestAnimationFrame(tickShorts);
  }
}
function seekShorts(x) {
  const r = shortsTrack.getBoundingClientRect();
  playbackState.shortsElapsed = Math.max(0, Math.min(30, (x - r.left) / Math.max(1,r.width) * 30));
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
  shortsFeedTrack.style.transform = 'translate3d(0,calc(' + (-playbackState.shortsClipIndex*100) + '% + ' + offset + 'px),0)';
}
function renderShortsClipActions(saveOld, target) {
  for (const action of ['like','save']) {
    const button = shortsControls.querySelector('[data-shorts-action="'+action+'"]');
    if (saveOld) shortsClipStates[playbackState.shortsClipIndex][action] = button.getAttribute('aria-pressed') === 'true';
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
  const target = clampShortsIndex(playbackState.shortsClipIndex+step, shortsFormatOrder.length);
  if (target === playbackState.shortsClipIndex) { paintShortsFeed(); return false; }
  stopShortsSeek();
  renderShortsClipActions(true,target);
  playbackState.shortsClipIndex = target;
  for (const [i,slide] of Array.from(shortsFeedTrack.children).entries()) {
    slide.setAttribute('aria-hidden',String(i !== target));
  }
  playbackState.shortsElapsed = 0; shortsPreviousTime = 0; paintShortsProgress();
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
  if (!screen.classList.contains('is-shorts') || navigation.shortsModalTransitioning || screen.dataset.mediaOwner!=='shorts') return;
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
  window.addEventListener('resize',()=>{ finishShortsToolbarTransition(); finishShortsSplit(); finishShortsNavReveal(); });
}

// Подключается из app.js в исходном порядке инициализации.
function initShortsProgress() {
  shortsProgress.addEventListener('input', () => { playbackState.shortsElapsed = Number(shortsProgress.value); paintShortsProgress(); });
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
    if (action === 'back') { if(navigation.shortsModal)closeShortsModal(); return; }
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
    if (event.key !== 'Escape' || event.defaultPrevented || navigation.shortsModal || !screen.classList.contains('is-shorts')) return;
    // Escape может свернуть раскрытый бар, но не меняет корневой раздел.
    if (!navigation.searching && screen.classList.contains('is-shorts-nav-open')) setShortsNavigation(false);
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
        !screen.classList.contains('is-shorts') || navigation.shortsModalTransitioning || event.target.closest('button,input') ||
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
    const edge = (playbackState.shortsClipIndex===0 && dy>0) || (playbackState.shortsClipIndex===shortsFormatOrder.length-1 && dy<0);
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

function syncTabAccessibility(compact){return syncShortsTabAccessibility({tabButtons,shortsTab,document},compact);}
  return Object.freeze({syncShortsSearchButton, syncShortsSearchAccess, setShortsNavigation, paintShortsProgress, tickShorts, stopShortsSeek, setShortsMode, seekShorts, showShortsFeedback, clampShortsIndex, shortsSwipeStep, paintShortsFeed, renderShortsClipActions, collapseShortsNavigationForScroll, changeShortsClip, resetShortsFeedGesture, onShortsWheel, initShortsSearch, initShortsSplitResize, initShortsProgress, initShortsSubscribe, initShortsActions, initShortsFramesAndSwipe, initShortsWheelAndKeys, syncTabAccessibility});
}

export function syncShortsTabAccessibility({tabButtons,shortsTab,document},compact){
  const hidden=tab=>compact&&tab!==shortsTab;
  const focused=Array.from(tabButtons).some(tab=>hidden(tab)&&tab.contains(document.activeElement));
  tabButtons.forEach(tab=>{
    if(!hidden(tab)){tab.inert=false;tab.removeAttribute('aria-hidden');}
  });
  if(focused)shortsTab.focus({preventScroll:true});
  tabButtons.forEach(tab=>{
    if(hidden(tab))setSurfaceAccessible(tab,false);
  });
}

