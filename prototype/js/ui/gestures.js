// Liquid Snake — Общие жесты верхней и нижней навигации и безопасных зон.

// Сбрасывает таймер удержания и состояние жеста категории.
function cancelGesture() {
  if (!gesture) return;
  const id = gesture.id;
  clearTimeout(gesture.timer);
  stopIndicatorPickup(gesture);
  const capture = gesture.captureElement || trigger;
  gesture = null;
  highlightCategory(-1);
  if (capture.hasPointerCapture(id)) capture.releasePointerCapture(id);
}


// Обновляет геометрию и кандидат выбора из положения нижней капсулы.
function followTabPointer(state, x) {
  // При раскрытии круга Shorts центр выбранной вкладки сдвигается вправо.
  // Постепенно передаём управление пальцу, иначе крайняя левая вкладка
  // была бы недоступна без выхода указателя за границу экрана.
  let slider;
  if (state.fromShortsCircle && state.dragged) {
    const rects = indicatorButtonRects(tabButtons, tabBar);
    const initial = rects[state.indicatorStartIndex];
    const startCenter = initial.left + initial.width / 2;
    const origin = tabBar.getBoundingClientRect().left - tabBar.scrollLeft;
    const pointerCenter = x - origin;
    const pickupDistance = Math.max(12, screen.clientWidth * .06);
    state.shortPickup = Math.max(state.shortPickup || 0, Math.min(1, Math.abs(x - state.x) / pickupDistance));
    const center = startCenter + (pointerCenter - startCenter) * state.shortPickup;
    slider = indicatorDragGeometry(rects, center);
  } else slider = indicatorFromGesture(tabButtons, tabBar, state, x);
  tabBar.classList.add('is-selecting');
  positionTabIndicator(slider.left, slider.width);
  state.indicatorIndex = slider.index;
  tabButtons.forEach((button, i) => button.classList.toggle('is-target', i === slider.index));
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
  if (!tabGesture) return;
  const id = tabGesture.id;
  clearTimeout(tabGesture.timer);
  stopIndicatorPickup(tabGesture);
  tabGesture = null;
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
function resolveTabGesture(state, releasedTab, distance, elapsed) {
  const isTap = !state.moved && !state.dragged &&
    distance <= HOLD_TOLERANCE && elapsed < TAB_TAP_MAX_MS &&
    releasedTab === state.initial;
  if (isTap) return { kind: 'tap', target: state.initial };
  if (state.holding) return { kind: 'hold', target: tabButtons[state.indicatorIndex] };
  return { kind: 'cancel', target: null };
}


// Подключается из app.js в исходном порядке инициализации.
function initCategoryTriggerGestures() {
  trigger.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || gesture) return;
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
    gesture = state;
    trigger.setPointerCapture(event.pointerId);
    if (!state.startedExpanded) {
      state.timer = setTimeout(() => {
        if (gesture === state && !state.moved) {
          state.opened = true;
          setExpanded(true);
          // Начинаем со старой категории и плавно подводим капсулу к пальцу.
          // Список открывается от левого края, независимо от прошлой прокрутки.
          options.scrollLeft = 0;
          beginIndicatorPickup(categoryButtons, options, categorySelection, state,
            categoryIndex, followCategoryPointer, 'absolute');
        }
      }, HOLD_MS);
    }
  });

  trigger.addEventListener('pointermove', (event) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture.currentX = event.clientX;
    gesture.currentY = event.clientY;
    if (gesture.opened) {
      gesture.moved = true;
      followCategoryPointer(gesture, event.clientX);
      return;
    }
    if (Math.hypot(dx, dy) > HOLD_TOLERANCE) {
      gesture.moved = true;
      clearTimeout(gesture.timer);
    }
  });

  trigger.addEventListener('pointerup', (event) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const state = gesture;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    cancelGesture();
    if (state.opened) {
      // Отпускание без движения оставляет меню открытым для нажатий.
      if (state.moved || Math.hypot(dx, dy) > HOLD_TOLERANCE) {
        // Индекс сохранён в последнем кадре движения ДО сброса жеста.
        if (state.indicatorIndex !== undefined) selectCategory(state.indicatorIndex);
      }
      return;
    }
    if (state.startedExpanded) {
      if (!state.moved && Math.hypot(dx, dy) <= HOLD_TOLERANCE) setExpanded(false);
      return;
    }
    if (Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.4) {
      selectCategory(categoryIndex + (dx < 0 ? 1 : -1));
    }
  });

  // В уже раскрытом меню короткий тап выбирает кнопку, а удержание
  // захватывает капсулу. Свайп до распознавания удержания прокручивает список.
}

// Подключается из app.js в исходном порядке инициализации.
function initCategoryOptionGestures() {
  options.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || gesture || options.hidden) return;
    if (!event.target.closest('.category-option')) return;
    suppressCategoryOptionClick = false;
    const state = { id: event.pointerId, x: event.clientX, y: event.clientY,
      currentX: event.clientX, currentY: event.clientY, opened: false, moved: false,
      captureElement: options, scrollStart: options.scrollLeft, timer: null };
    gesture = state;
    state.timer = setTimeout(() => {
      if (gesture !== state || state.moved) return;
      state.opened = true;
      suppressCategoryOptionClick = true;
      options.setPointerCapture(state.id);
      beginIndicatorPickup(categoryButtons, options, categorySelection, state,
        categoryIndex, followCategoryPointer);
    }, HOLD_MS);
  });
  options.addEventListener('pointermove', event => {
    const state = gesture;
    if (!state || state.captureElement !== options || state.id !== event.pointerId) return;
    state.currentX = event.clientX;
    state.currentY = event.clientY;
    const dx = state.currentX - state.x, dy = state.currentY - state.y;
    if (state.opened) {
      followCategoryPointer(state, state.currentX);
    } else if (Math.hypot(dx, dy) > HOLD_TOLERANCE || state.moved) {
      state.moved = true;
      clearTimeout(state.timer);
      suppressCategoryOptionClick = true;
      if (!options.hasPointerCapture(state.id)) options.setPointerCapture(state.id);
      options.scrollLeft = state.scrollStart - dx;
    }
  });
  options.addEventListener('pointerup', event => {
    const state = gesture;
    if (!state || state.captureElement !== options || state.id !== event.pointerId) return;
    const index = state.opened ? state.indicatorIndex : undefined;
    cancelGesture();
    if (index !== undefined) selectCategory(index);
  });
  options.addEventListener('pointercancel', event => {
    if (gesture?.captureElement === options && gesture.id === event.pointerId) cancelGesture();
  });
  options.addEventListener('lostpointercapture', event => {
    if (gesture?.captureElement === options && gesture.id === event.pointerId) cancelGesture();
  });
  options.addEventListener('pointerleave', () => {
    if (gesture?.captureElement === options && !gesture.opened && !gesture.moved) cancelGesture();
  });
  options.addEventListener('contextmenu', event => event.preventDefault());
  options.addEventListener('click', event => {
    if (suppressCategoryOptionClick && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressCategoryOptionClick = false;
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
      selectCategory(categoryIndex + (event.key === 'ArrowLeft' ? -1 : 1));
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
    if (!event.isPrimary || event.button !== 0 || tabGesture ||
        navigation.videoOpen || navigation.videoClosing || navigation.notificationsOpen || closingNotifications || (navigation.searching && !navigation.resultsShown && searchKeyboardOpen)) return;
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
    tabGesture = state;
    tabBar.setPointerCapture(event.pointerId);
    state.timer = setTimeout(() => {
      if (tabGesture !== state || state.moved) return;
      // Удержание меняет только визуальный индикатор, а не текущую страницу.
      state.holding = true;
      const selected = tabBar.querySelector('[aria-current="page"]');
      const index = Math.max(0, Array.from(tabButtons).indexOf(selected));
      if (state.fromShortsCircle) {
        // Сохраняем относительную точку захвата при росте круглой кнопки.
        // Неподвижное удержание оставляет выбор на Shorts, движение — меняет вкладку.
        setShortsNavigation(true);
        state.indicatorStartIndex = index;
        state.indicatorStartFraction = .5;
        state.indicatorStartX = state.x;
        state.indicatorPickupOffset = 0;
        state.indicatorPickupProgress = 1;
        state.indicatorPickupFrame = 0;
        followTabPointer(state, state.currentX);
      } else beginIndicatorPickup(tabButtons, tabBar, tabSelection, state, index, followTabPointer);
    }, TAB_HOLD_MS);
  });

  tabBar.addEventListener('pointermove', (event) => {
    if (!tabGesture || tabGesture.id !== event.pointerId) return;
    const state = tabGesture;
    state.currentX = event.clientX;
    state.currentY = event.clientY;
    if (state.holding) {
      // Даже если палец вернулся в начальную точку, состоявшееся перетаскивание
      // остаётся удержанием и не превращается в короткий тап.
      if (Math.hypot(event.clientX - state.x, event.clientY - state.y) > HOLD_TOLERANCE) {
        state.dragged = true;
        if (state.fromShortsCircle) finishShortsNavReveal();
      }
      followTabPointer(state, state.currentX);
    } else if (Math.hypot(event.clientX - state.x, event.clientY - state.y) > HOLD_TOLERANCE) {
      state.moved = true;
      clearTimeout(state.timer);
    }
  });

  tabBar.addEventListener('pointerup', (event) => {
    if (!tabGesture || tabGesture.id !== event.pointerId) return;
    const state = tabGesture;
    const distance = Math.hypot(event.clientX - state.x, event.clientY - state.y);
    const elapsed = performance.now() - state.startedAt;
    // Короткий тап по кругу может закончиться уже после начала раскрытия.
    // Не используем новую вкладку под пальцем: сохраняем исходную цель.
    const releasedTab = state.fromShortsCircle && distance <= HOLD_TOLERANCE ? state.initial : tabAt(event.clientX, event.clientY);
    const { kind, target } = resolveTabGesture(state, releasedTab, distance, elapsed);
    // Единственная точка переключения страницы для указателя — отпускание.
    // Не сбрасываем капсулу к прежней вкладке перед анимацией закрепления.
    releaseTabGesture(!target);
    if (target) {
      if (state.fromShortsCircle && kind === 'tap') setShortsNavigation(true);
      else activateTab(target, kind === 'tap' && !state.fromShortsCircle);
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
