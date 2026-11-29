import {GESTURE_TOKENS} from './tokens.mjs';
// Explicit geometry and gesture decisions; no global route or pointer state.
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

function resolveTabGesture(state, releasedTab, distance, elapsed,tabButtons,{tolerance=GESTURE_TOKENS.tolerance,tapMax=GESTURE_TOKENS.tapMax}={}) {
  const isTap = !state.moved && !state.dragged &&
    distance <= tolerance && elapsed < tapMax &&
    releasedTab === state.initial;
  if (isTap) return { kind: 'tap', target: state.initial };
  if (state.holding) {
    // Неподвижное удержание раскрывает бар, но само по себе не меняет раздел.
    if(state.fromShortsCircle&&!state.dragged&&distance<=tolerance)return {kind:'hold',target:state.initial};
    return { kind: 'hold', target: tabButtons[state.indicatorIndex] || state.initial };
  }
  return { kind: 'cancel', target: null };
}


function edgeBackCompletes(dx,dy,elapsed,width){
  return dx>0&&dx>=Math.abs(dy)*1.25&&(dx>=width*.25||(dx>=36&&dx/Math.max(1,elapsed)>=.5));
}

export {indicatorButtonRects, indicatorDragGeometry, indicatorPickupOffset, indicatorFromGesture, resolveTabGesture, edgeBackCompletes};
