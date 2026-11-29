// Liquid Snake — индикаторы выбора.
// Захват указателя удерживает жест на исходной кнопке.
// ===== 05. ГЕОМЕТРИЯ И ВЫБОР КАТЕГОРИЙ =====

// Координаты кнопок внутри бара, включая его горизонтальную прокрутку.
function indicatorButtonRects(buttons, container) {
  const origin = container.getBoundingClientRect().left - container.scrollLeft;
  return Array.from(buttons, button => {
    const rect = button.getBoundingClientRect();
    return { left: rect.left - origin, width: rect.width };
  });
}

// Общая геометрия двух индикаторов. Указатель задаёт только смещение,
// а целевой раздел определяется по центру получившейся капсулы.
function indicatorDragGeometry(rects, desiredCenter) {
  const centers = rects.map(rect => rect.left + rect.width / 2);
  const last = rects.length - 1;
  const center = Math.max(centers[0], Math.min(centers[last], desiredCenter));
  let width = rects[0].width;
  for (let i = 1; i <= last; i++) {
    if (center >= centers[i]) {
      width = rects[i].width;
    } else {
      const t = (center - centers[i - 1]) / Math.max(1e-6, centers[i] - centers[i - 1]);
      width = rects[i - 1].width + (rects[i].width - rects[i - 1].width) * t;
      break;
    }
  }
  // Ограничиваем края индикатора рамками первого и последнего разделов.
  const min = rects[0].left;
  const max = Math.max(min, rects[last].left + rects[last].width - width);
  const left = Math.max(min, Math.min(max, center - width / 2));
  const actualCenter = left + width / 2;
  let index = 0;
  for (let i = 1; i <= last; i++) {
    if (Math.abs(centers[i] - actualCenter) < Math.abs(centers[index] - actualCenter)) index = i;
  }
  return { left, width, index };
}


// Если касание внутри индикатора, сохраняем точку захвата. Если снаружи,
// центр капсулы плавно приближается к точке касания с учётом границ бара.
function indicatorPickupOffset(center, width, touchX) {
  return Math.abs(touchX - center) <= width / 2 ? 0 : touchX - center;
}

// Общий расчёт позиции: смещение пальца плюс постепенно нарастающий подвод.
function indicatorFromGesture(buttons, container, state, pointerX) {
  const rects = indicatorButtonRects(buttons, container);
  const initial = rects[state.indicatorStartIndex];
  const startCenter = initial.left + initial.width * state.indicatorStartFraction;
  if (state.indicatorAbsolutePickup) {
    // При раскрытии кнопка меню меняет ширину, поэтому точка пальца
    // пересчитывается в координаты списка на каждом кадре.
    const origin = container.getBoundingClientRect().left - container.scrollLeft;
    const targetCenter = pointerX - origin;
    return indicatorDragGeometry(rects, startCenter +
      (targetCenter - startCenter) * state.indicatorPickupProgress);
  }
  return indicatorDragGeometry(rects, startCenter + pointerX - state.indicatorStartX +
    state.indicatorPickupOffset * state.indicatorPickupProgress);
}

// Начинает захват с видимого положения капсулы. Для раскрывающейся
// кнопки категорий используем абсолютную точку пальца в растущем списке.
function beginIndicatorPickup(buttons, container, indicator, state, index, paint, approach = true) {
  const button = buttons[index].getBoundingClientRect();
  const visible = indicator.getBoundingClientRect();
  const center = visible.width ? visible.left + visible.width / 2 : button.left + button.width / 2;
  state.indicatorStartIndex = index;
  state.indicatorAbsolutePickup = approach === 'absolute';
  // Скрытый до раскрытия индикатор может ещё иметь старый CSS-переход.
  // Его логическая начальная позиция — центр активного раздела.
  state.indicatorStartFraction = state.indicatorAbsolutePickup ? .5 :
    (button.width ? (center - button.left) / button.width : .5);
  state.indicatorStartX = state.currentX;
  state.indicatorPickupOffset = approach === true ? indicatorPickupOffset(center, visible.width || button.width, state.currentX) : 0;
  state.indicatorPickupProgress = (state.indicatorAbsolutePickup || state.indicatorPickupOffset) &&
    !reduceMotion.matches ? 0 : 1;
  state.indicatorPickupFrame = 0;
  paint(state, state.currentX);
  if (state.indicatorPickupProgress === 1) return;
  runControlFrames({duration:INDICATOR_PICKUP_MS,paint:p=>{state.indicatorPickupProgress=p;paint(state,state.currentX);},onFrame:id=>{state.indicatorPickupFrame=id;}});
}

// При отпускании или отмене жеста останавливаем подвод на текущем кадре.
function stopIndicatorPickup(state) {
  cancelAnimationFrame(state.indicatorPickupFrame || 0);
  state.indicatorPickupFrame = 0;
}

// Устанавливает положение и ширину капсулы выбора.


function positionCategoryIndicator(left, width) {
  categorySelection.style.width = width + 'px';
  categorySelection.style.transform = 'translateX(' + left + 'px)';
}

// Выравнивает индикатор по активной категории.
function syncCategoryIndicator() {
  if (options.hidden) return;
  const rect = categoryButtons[categoryIndex].getBoundingClientRect();
  const origin = options.getBoundingClientRect().left - options.scrollLeft;
  positionCategoryIndicator(rect.left - origin, rect.width);
}

// При удержании курсор перемещает капсулу относительно её исходной позиции.
function followCategoryPointer(state, x) {
  if (options.hidden) return;
  const slider = indicatorFromGesture(categoryButtons, options, state, x);
  options.classList.add('is-selecting');
  positionCategoryIndicator(slider.left, slider.width);
  state.indicatorIndex = slider.index;
  categoryButtons.forEach((button, i) => button.classList.toggle('is-target', i === slider.index));

  // Не прокручиваем список к старой крайней категории во время подвода:
  // это сместило бы точку назначения под неподвижным пальцем.
  if (state.indicatorAbsolutePickup && state.indicatorPickupProgress < 1) return;
  // Если длинное меню не помещается, прокручиваем его вслед за индикатором.
  const visibleLeft = options.scrollLeft;
  const visibleRight = visibleLeft + options.clientWidth;
  if (slider.left < visibleLeft) options.scrollLeft = slider.left;
  else if (slider.left + slider.width > visibleRight) {
    options.scrollLeft = slider.left + slider.width - options.clientWidth;
  }
}

// Снимает промежуточное выделение и возвращает капсулу к активной категории.
function highlightCategory(index) {
  options.classList.remove('is-selecting');
  categoryButtons.forEach((button, i) => button.classList.toggle('is-target', i === index));
  syncCategoryIndicator();
}

// Пересчитывает индикатор при изменении размера или прокрутке меню.
function refreshCategoryIndicator() {
  if (options.hidden) return;
  if (gesture?.opened && gesture.indicatorStartIndex !== undefined) {
    followCategoryPointer(gesture, gesture.currentX);
  } else {
    syncCategoryIndicator();
  }
}



function positionTabIndicator(left, width) {
  tabSelection.style.width = width + 'px';
  tabSelection.style.transform = 'translateX(' + left + 'px)';
}

// Совмещает капсулу выбора с активной вкладкой.
function syncTabIndicator() {
  const selected = tabBar.querySelector('[aria-current="page"]');
  if (!selected) return;
  const origin=tabBar.getBoundingClientRect().left-tabBar.scrollLeft;
  const rect=selected.getBoundingClientRect();
  positionTabIndicator(rect.left-origin,rect.width);
}


// Пересчитывает индикатор при изменении размеров экрана.
function resizeTabIndicator() {
  // При изменении размеров бара индикатор повторяет фактическую геометрию
  // каждый кадр, без дополнительного запаздывающего CSS-перехода.
  const resizing = bottomNavigation.getAnimations().some(a =>
    a.playState === 'running' && ['width','height','left'].includes(a.transitionProperty));
  bottomNavigation.classList.toggle('is-nav-resizing', resizing);
  if (tabGesture?.holding&&tabGesture.indicatorStartIndex!==undefined) followTabPointer(tabGesture, tabGesture.currentX);
  else syncTabIndicator();
}

