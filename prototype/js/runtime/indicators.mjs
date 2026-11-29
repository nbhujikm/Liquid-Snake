// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createIndicatorsController({INDICATOR_PICKUP_MS, bottomNavigation, cancelAnimationFrame, categoryButtons, categorySelection, followTabPointer, gestureMath, gestureState, options, reduceMotion, runControlFrames, tabBar, tabSelection}){
// SCENARIO_BEGIN
// Liquid Snake — индикаторы выбора.
// Захват указателя удерживает жест на исходной кнопке.
// ===== 05. ГЕОМЕТРИЯ И ВЫБОР КАТЕГОРИЙ =====

// Координаты кнопок внутри бара, включая его горизонтальную прокрутку.
function indicatorButtonRects(...args){return gestureMath.indicatorButtonRects(...args);}
function indicatorDragGeometry(...args){return gestureMath.indicatorDragGeometry(...args);}
function indicatorPickupOffset(...args){return gestureMath.indicatorPickupOffset(...args);}
function indicatorFromGesture(...args){return gestureMath.indicatorFromGesture(...args);}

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
  const rect = categoryButtons[gestureState.categoryIndex].getBoundingClientRect();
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
  if (gestureState.gesture?.opened && gestureState.gesture.indicatorStartIndex !== undefined) {
    followCategoryPointer(gestureState.gesture, gestureState.gesture.currentX);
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
  if (gestureState.tabGesture?.holding&&gestureState.tabGesture.indicatorStartIndex!==undefined) followTabPointer(gestureState.tabGesture, gestureState.tabGesture.currentX);
  else syncTabIndicator();
}
// SCENARIO_END
  return Object.freeze({indicatorButtonRects, indicatorDragGeometry, indicatorPickupOffset, indicatorFromGesture, beginIndicatorPickup, stopIndicatorPickup, positionCategoryIndicator, syncCategoryIndicator, followCategoryPointer, highlightCategory, refreshCategoryIndicator, positionTabIndicator, syncTabIndicator, resizeTabIndicator});
}
