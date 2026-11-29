// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createGesturesController({HOLD_MS, HOLD_TOLERANCE, SWIPE_DISTANCE, TAB_HOLD_MS, TAB_TAP_MAX_MS, activateTab, beginIndicatorPickup, categoryButtons, categorySelection, clearTimeout, currentBackAction, document, followCategoryPointer, gestureMath, gestureState, highlightCategory, indicatorFromGesture, isClosingNotifications, navigation, options, performBackAction, performance, picker, positionTabIndicator, screen, searchState, searchTab, selectCategory, setExpanded, setShortsNavigation, setTimeout, stopIndicatorPickup, syncTabIndicator, tabBar, tabButtons, tabSelection, trigger, window}){
// SCENARIO_BEGIN
// Liquid Snake — Общие жесты верхней и нижней навигации и безопасных зон.

// Сбрасывает таймер удержания и состояние жеста категории.
function cancelGesture() {
  if (!gestureState.gesture) return;
  const id = gestureState.gesture.id;
  clearTimeout(gestureState.gesture.timer);
  stopIndicatorPickup(gestureState.gesture);
  const capture = gestureState.gesture.captureElement || trigger;
  gestureState.gesture = null;
  highlightCategory(-1);
  if (capture.hasPointerCapture(id)) capture.releasePointerCapture(id);
}


// Обновляет геометрию и кандидат выбора из положения нижней капсулы.
function followTabPointer(state, x) {
  // При удержании раскрывающегося Shorts используется абсолютная координата
  // пальца. Геометрия живого бара пересчитывается на каждом кадре.
  const slider=indicatorFromGesture(tabButtons,tabBar,state,x);
  tabBar.classList.add('is-selecting');
  positionTabIndicator(slider.left,slider.width);
  state.indicatorIndex=slider.index;
  tabButtons.forEach((button,i)=>button.classList.toggle('is-target',i===slider.index));
}

// После начала намеренного движения не ждём завершения плавного подвода:
// индикатор сразу следует за актуальным положением пальца.
function updateHeldTabPointer(state,x,y){
  state.currentX=x;state.currentY=y;
  if(Math.hypot(x-state.x,y-state.y)>HOLD_TOLERANCE)state.dragged=true;
  if(state.fromShortsCircle&&state.dragged&&state.indicatorPickupProgress<1){
    stopIndicatorPickup(state);state.indicatorPickupProgress=1;
  }
  followTabPointer(state,x);
}

// Определяет вкладку под указателем или ближайшую вкладку в зазоре.
function tabAt(x, y) {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !tabBar.contains(hit)) return null;
  const button = hit.closest('.tab-button[data-tab]');
  if (button) return button;
  // Узкие промежутки между кнопками тоже входят в область выбора.
  return Array.from(tabButtons).reduce((nearest, tab) => {
    const rect = tab.getBoundingClientRect();
    const distance = Math.abs(x - (rect.left + rect.width / 2));
    return !nearest || distance < nearest.distance ? { tab, distance } : nearest;
  }, null)?.tab || null;
}

// Завершает жест без возврата к старой вкладке при подтверждённом выборе.
function releaseTabGesture(restoreIndicator) {
  if (!gestureState.tabGesture) return;
  const id = gestureState.tabGesture.id;
  clearTimeout(gestureState.tabGesture.timer);
  stopIndicatorPickup(gestureState.tabGesture);
  gestureState.tabGesture = null;
  tabBar.classList.remove('is-selecting');
  tabButtons.forEach(button => button.classList.remove('is-target'));
  if (restoreIndicator) syncTabIndicator();
  if (tabBar.hasPointerCapture(id)) tabBar.releasePointerCapture(id);
}

// Отмена жеста не меняет активный раздел и возвращает капсулу на место.
function cancelTabGesture() {
  releaseTabGesture(true);
}

// Различает тап и удержание независимо от момента запуска визуального подвода.
// При тапе выбирается нажатая кнопка; при удержании — раздел под центром капсулы.
function resolveTabGesture(state,releasedTab,distance,elapsed){
  return gestureMath.resolveTabGesture(state,releasedTab,distance,elapsed,tabButtons,{tolerance:HOLD_TOLERANCE,tapMax:TAB_TAP_MAX_MS});
}

// Подключается из app.js в исходном порядке инициализации.
function initCategoryTriggerGestures() {
  trigger.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || gestureState.gesture) return;
    const state = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      startedExpanded: !options.hidden,
      opened: false,
      moved: false,
      timer: null
    };
    gestureState.gesture = state;
    trigger.setPointerCapture(event.pointerId);
    if (!state.startedExpanded) {
      state.timer = setTimeout(() => {
        if (gestureState.gesture === state && !state.moved) {
          state.opened = true;
          setExpanded(true);
          // Начинаем со старой категории и плавно подводим капсулу к пальцу.
          // Список открывается от левого края, независимо от прошлой прокрутки.
          options.scrollLeft = 0;
          beginIndicatorPickup(categoryButtons, options, categorySelection, state,
            gestureState.categoryIndex, followCategoryPointer, 'absolute');
        }
      }, HOLD_MS);
    }
  });

  trigger.addEventListener('pointermove', (event) => {
    if (!gestureState.gesture || gestureState.gesture.id !== event.pointerId) return;
    const dx = event.clientX - gestureState.gesture.x;
    const dy = event.clientY - gestureState.gesture.y;
    gestureState.gesture.currentX = event.clientX;
    gestureState.gesture.currentY = event.clientY;
    if (gestureState.gesture.opened) {
      if(Math.hypot(dx,dy)>HOLD_TOLERANCE)gestureState.gesture.moved=true;
      followCategoryPointer(gestureState.gesture, event.clientX);
      return;
    }
    if (Math.hypot(dx, dy) > HOLD_TOLERANCE) {
      gestureState.gesture.moved = true;
      clearTimeout(gestureState.gesture.timer);
    }
  });

  trigger.addEventListener('pointerup', (event) => {
    if (!gestureState.gesture || gestureState.gesture.id !== event.pointerId) return;
    const state = gestureState.gesture;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if(state.opened){
      state.currentX=event.clientX;state.currentY=event.clientY;
      if(Math.hypot(dx,dy)>HOLD_TOLERANCE)state.moved=true;
      if(state.moved)followCategoryPointer(state,event.clientX);
    }
    cancelGesture();
    if (state.opened) {
      // Неподвижное удержание только раскрывает меню.
      if(state.moved&&state.indicatorIndex!==undefined)selectCategory(state.indicatorIndex);
      return;
    }
    if (state.startedExpanded) {
      if (!state.moved && Math.hypot(dx, dy) <= HOLD_TOLERANCE) setExpanded(false);
      return;
    }
    if (Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.4) {
      selectCategory(gestureState.categoryIndex + (dx < 0 ? 1 : -1));
    } else if(!state.moved&&Math.hypot(dx,dy)<=HOLD_TOLERANCE) {
      // A tap can finish before the hold timer fires.
      setExpanded(true);
    }
  });

  // В уже раскрытом меню короткий тап выбирает кнопку, а удержание
  // захватывает капсулу. Свайп до распознавания удержания прокручивает список.
}

// Подключается из app.js в исходном порядке инициализации.
function initCategoryOptionGestures() {
  options.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || gestureState.gesture || options.hidden) return;
    const initial=event.target.closest('.category-option');
    if (!initial||!Array.from(categoryButtons).includes(initial)) return;
    gestureState.suppressCategoryOptionClick = false;
    const state = { id: event.pointerId, x: event.clientX, y: event.clientY,
      currentX: event.clientX, currentY: event.clientY, initial, startedAt:performance.now(),
      opened:false, holding:false, moved:false, dragged:false,
      captureElement: options, scrollStart: options.scrollLeft, timer: null };
    gestureState.gesture = state;
    state.timer = setTimeout(() => {
      if (gestureState.gesture !== state || state.moved) return;
      state.opened = state.holding = true;
      gestureState.suppressCategoryOptionClick = true;
      options.setPointerCapture(state.id);
      beginIndicatorPickup(categoryButtons, options, categorySelection, state,
        gestureState.categoryIndex, followCategoryPointer);
    }, HOLD_MS);
  });
  options.addEventListener('pointermove', event => {
    const state = gestureState.gesture;
    if (!state || state.captureElement !== options || state.id !== event.pointerId) return;
    state.currentX = event.clientX;
    state.currentY = event.clientY;
    const dx = state.currentX - state.x, dy = state.currentY - state.y;
    if (state.opened) {
      if(Math.hypot(dx,dy)>HOLD_TOLERANCE)state.dragged=true;
      followCategoryPointer(state, state.currentX);
    } else if (Math.hypot(dx, dy) > HOLD_TOLERANCE || state.moved) {
      state.moved = true;
      clearTimeout(state.timer);
      gestureState.suppressCategoryOptionClick = true;
      if (!options.hasPointerCapture(state.id)) options.setPointerCapture(state.id);
      options.scrollLeft = state.scrollStart - dx;
    }
  });
  options.addEventListener('pointerup', event => {
    const state = gestureState.gesture;
    if (!state || state.captureElement !== options || state.id !== event.pointerId) return;
    const distance=Math.hypot(event.clientX-state.x,event.clientY-state.y);
    const elapsed=performance.now()-state.startedAt;
    state.currentX=event.clientX;state.currentY=event.clientY;
    if(state.holding){
      if(distance>HOLD_TOLERANCE)state.dragged=true;
      followCategoryPointer(state,state.currentX);
    }
    const released=document.elementFromPoint(event.clientX,event.clientY)?.closest('.category-option');
    // As with the lower bar, an unmoved short tap wins even if visual
    // pickup has already started. A hold commits the magnetic candidate.
    const {target}=gestureMath.resolveTabGesture(state,released,distance,elapsed,categoryButtons,
      {tolerance:HOLD_TOLERANCE,tapMax:TAB_TAP_MAX_MS});
    cancelGesture();
    if(target){
      selectCategory(Array.from(categoryButtons).indexOf(target));
      trigger.focus({preventScroll:true});
    }
  });
  options.addEventListener('pointercancel', event => {
    if (gestureState.gesture?.captureElement === options && gestureState.gesture.id === event.pointerId) cancelGesture();
  });
  options.addEventListener('lostpointercapture', event => {
    if (gestureState.gesture?.captureElement === options && gestureState.gesture.id === event.pointerId) cancelGesture();
  });
  options.addEventListener('pointerleave', () => {
    if (gestureState.gesture?.captureElement === options && !gestureState.gesture.opened && !gestureState.gesture.moved) cancelGesture();
  });
  options.addEventListener('contextmenu', event => event.preventDefault());
  options.addEventListener('click', event => {
    if (gestureState.suppressCategoryOptionClick && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      gestureState.suppressCategoryOptionClick = false;
    }
  }, true);

  trigger.addEventListener('pointercancel', cancelGesture);
  trigger.addEventListener('lostpointercapture', cancelGesture);
  trigger.addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('blur', cancelGesture);
  trigger.addEventListener('click', (event) => {
    // Клавиатура и вспомогательные технологии используют click; жесты — pointerup.
    if (event.detail === 0) setExpanded(options.hidden);
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      selectCategory(gestureState.categoryIndex + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (!options.hidden && !picker.contains(event.target)) {
      cancelGesture();
      setExpanded(false);
    }
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initTabGestures() {
  tabBar.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || gestureState.tabGesture ||
        navigation.shortsModalTransitioning || navigation.videoOpen || navigation.videoClosing || navigation.notificationsOpen || isClosingNotifications() || (navigation.searching && !navigation.resultsShown && searchState.searchKeyboardOpen)) return;
    const target = tabAt(event.clientX, event.clientY);
    if (!target) return;
    const state = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      initial: target,
      fromShortsCircle: !navigation.searching && screen.classList.contains('is-shorts') && !screen.classList.contains('is-shorts-nav-open'),
      startedAt: performance.now(),
      holding: false,
      moved: false,
      dragged: false,
      timer: null
    };
    gestureState.tabGesture = state;
    tabBar.setPointerCapture(event.pointerId);
    state.timer = setTimeout(() => {
      if (gestureState.tabGesture !== state || state.moved) return;
      // Удержание меняет только визуальный индикатор, а не текущую страницу.
      state.holding = true;
      const selected = tabBar.querySelector('[aria-current="page"]');
      const index = Math.max(0, Array.from(tabButtons).indexOf(selected));
      if (state.fromShortsCircle) {
        // Оболочка сливается с двух краёв; реальный индикатор остаётся
        // живым и управляется тем же захваченным указателем.
        setShortsNavigation(true);
        beginIndicatorPickup(tabButtons,tabBar,tabSelection,state,index,followTabPointer,'absolute');
      } else beginIndicatorPickup(tabButtons, tabBar, tabSelection, state, index, followTabPointer);
    }, TAB_HOLD_MS);
  });

  tabBar.addEventListener('pointermove', (event) => {
    if (!gestureState.tabGesture || gestureState.tabGesture.id !== event.pointerId) return;
    const state = gestureState.tabGesture;
    state.currentX = event.clientX;
    state.currentY = event.clientY;
    if (state.holding) {
      // Отмечаем намеренное движение без задержки визуального слежения.
      updateHeldTabPointer(state,event.clientX,event.clientY);
    } else if (Math.hypot(event.clientX - state.x, event.clientY - state.y) > HOLD_TOLERANCE) {
      state.moved = true;
      clearTimeout(state.timer);
    }
  });

  tabBar.addEventListener('pointerup', (event) => {
    if (!gestureState.tabGesture || gestureState.tabGesture.id !== event.pointerId) return;
    const state = gestureState.tabGesture;
    const distance = Math.hypot(event.clientX - state.x, event.clientY - state.y);
    const elapsed = performance.now() - state.startedAt;
    // Pointerup может иметь новые координаты, даже без последнего pointermove.
    if(state.holding)updateHeldTabPointer(state,event.clientX,event.clientY);
    // Короткий тап по кругу может закончиться уже после начала раскрытия.
    // Не используем новую вкладку под пальцем: сохраняем исходную цель.
    const releasedTab = state.fromShortsCircle && distance <= HOLD_TOLERANCE ? state.initial : tabAt(event.clientX, event.clientY);
    const { kind, target } = resolveTabGesture(state, releasedTab, distance, elapsed);
    // Единственная точка переключения страницы для указателя — отпускание.
    // Не сбрасываем капсулу к прежней вкладке перед анимацией закрепления.
    releaseTabGesture(!target);
    if (target) {
      if (state.fromShortsCircle && (kind === 'tap' ||
          (navigation.shortsModal&&kind==='hold'&&!state.dragged&&distance<=HOLD_TOLERANCE))) setShortsNavigation(true);
      else {
        // A deliberate drag from the compact Shorts button back onto Shorts
        // confirms the current tab; stationary holding only reveals the bar.
        const confirmShorts = state.fromShortsCircle && kind === 'hold' &&
          state.dragged && target.dataset.tab === 'shorts';
        activateTab(target, confirmShorts || (kind === 'tap' && !state.fromShortsCircle));
      }
      // Включая повторный выбор текущего Shorts: активировать маршрут
      // недостаточно, капсула обязана закрепиться на фактической вкладке.
      syncTabIndicator();
      if (target !== searchTab) target.focus({ preventScroll: true });
    }
  });

  tabBar.addEventListener('pointercancel', cancelTabGesture);
  tabBar.addEventListener('lostpointercapture', cancelTabGesture);
  tabBar.addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('blur', cancelTabGesture);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') cancelTabGesture();
  });

  // Касания обрабатываются через pointerup; сохраняем активацию клавиатурой.
  tabButtons.forEach(button => {
    button.addEventListener('click', (event) => {
      if (event.detail === 0 && !event.pointerType) activateTab(button);
    });
  });

  // Пересчитываем капсулу при изменении размеров макета.
  syncTabIndicator();
}

// Подключается из app.js в исходном порядке инициализации.
function initTouchShields() {
  // Блокируем колёсико мыши в тех же зонах, что и касания.
  document.querySelectorAll('.touch-shield').forEach((shield) => {
    shield.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
  });

}

// Имитация iOS edge-back: приоритет бокового возврата над свайпом категорий.
function edgeBackCompletes(...args){return gestureMath.edgeBackCompletes(...args);}
function initEdgeBackGesture(){
  let state=null,suppressClick=false;
  function clear(){
    const old=state;state=null;
    if(old&&screen.hasPointerCapture(old.id))screen.releasePointerCapture(old.id);
  }
  screen.addEventListener('pointerdown',event=>{
    suppressClick=false;
    if(state||!event.isPrimary||event.button!==0)return;
    const rect=screen.getBoundingClientRect(),edge=event.clientX-rect.left,y=event.clientY-rect.top;
    if(edge<0||edge>Math.max(16,rect.width*.05)||y<0||y>rect.height)return;
    const action=currentBackAction();if(!action)return;
    state={id:event.pointerId,x:event.clientX,y:event.clientY,start:performance.now(),action,width:rect.width,dragging:false};
    event.stopImmediatePropagation();if(event.cancelable)event.preventDefault();screen.setPointerCapture(event.pointerId);
  },true);
  screen.addEventListener('pointermove',event=>{
    if(!state||event.pointerId!==state.id)return;
    event.stopImmediatePropagation();if(event.cancelable)event.preventDefault();
    const dx=event.clientX-state.x,dy=event.clientY-state.y;
    if(!state.dragging){
      if(dx< -10||(Math.abs(dy)>12&&Math.abs(dy)>Math.abs(dx))){suppressClick=true;clear();return;}
      if(dx>=8&&dx>=Math.abs(dy)*1.25){state.dragging=true;suppressClick=true;}
    }
  },true);
  screen.addEventListener('pointerup',event=>{
    if(!state||event.pointerId!==state.id)return;
    const s=state;event.stopImmediatePropagation();if(event.cancelable)event.preventDefault();
    suppressClick=true;clear();
    if(currentBackAction()===s.action&&edgeBackCompletes(event.clientX-s.x,event.clientY-s.y,performance.now()-s.start,s.width))performBackAction(s.action);
  },true);
  for(const name of ['pointercancel','lostpointercapture'])screen.addEventListener(name,event=>{if(state?.id===event.pointerId)clear();},true);
  screen.addEventListener('click',event=>{if(suppressClick&&event.detail!==0){suppressClick=false;event.preventDefault();event.stopImmediatePropagation();}},true);
  window.addEventListener('blur',clear);
}
// SCENARIO_END
  return Object.freeze({cancelGesture, followTabPointer, updateHeldTabPointer, tabAt, releaseTabGesture, cancelTabGesture, resolveTabGesture, initCategoryTriggerGestures, initCategoryOptionGestures, initTabGestures, initTouchShields, edgeBackCompletes, initEdgeBackGesture});
}
