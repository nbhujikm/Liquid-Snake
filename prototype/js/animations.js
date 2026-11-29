// Liquid Snake — Общая геометрия капсул и индикаторов, анимации верхнего тулбара.

// Перед сменой состояния снимаем фактическую геометрию видимых капсул.
// ===== 04. ПРЕОБРАЗОВАНИЯ ВЕРХНИХ КАПСУЛ =====

// Снимает текущие координаты, ширину, цвет и тень видимой капсулы перед переходом.
function captureCapsule(element) {
  if (!element || !element.getClientRects().length) return null;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const style = getComputedStyle(element);
  return { left: rect.left, width: rect.width, backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
}

// Останавливает предыдущие анимации капсулы перед новым переходом.
function stopCapsule(element) {
  const running = toolbarAnimations.get(element);
  if (!running) return;
  running.forEach(animation => animation.cancel());
  toolbarAnimations.delete(element);
}

// Анимирует реальные размеры и положение капсулы через Web Animations API.
function animateCapsule(element, from, duration = TOOLBAR_MS, fadeContent = true) {
  stopCapsule(element);
  const to = captureCapsule(element);
  if (!to || reduceMotion.matches || !element.animate) return;
  const origin = screen.getBoundingClientRect().left;
  // Абсолютные координаты не растягивают текст и не сдвигают весь тулбар.
  const start = from || { ...to, left: to.left + to.width / 2 - to.width * .4, width: to.width * .8 };
  const keyframe = (state) => ({
    left: (state.left - origin) + 'px',
    right: 'auto',
    width: state.width + 'px',
    transform: 'none',
    backgroundColor: state.backgroundColor,
    boxShadow: state.boxShadow
  });
  const timing = { duration, easing: 'cubic-bezier(.4, 0, .2, 1)' };
  const shell = element.animate([keyframe(start), keyframe(to)], timing);
  const animations = [shell];
  if (fadeContent) {
    Array.from(element.children).forEach(child => {
      if (!child.getClientRects().length) return;
      animations.push(child.animate([
        { opacity: 0, offset: 0 },
        { opacity: .25, offset: .28 },
        { opacity: 1, offset: 1 }
      ], timing));
    });
  }
  toolbarAnimations.set(element, animations);
  shell.onfinish = () => {
    if (toolbarAnimations.get(element) === animations) toolbarAnimations.delete(element);
  };
}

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
  if (notificationsOpen) {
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
  const start = performance.now();
  function step(now) {
    const t = Math.max(0, Math.min(1, (now - start) / INDICATOR_PICKUP_MS));
    // Плавный разгон и торможение без скачка, даже если палец уже движется.
    state.indicatorPickupProgress = watchEase(t);
    paint(state, state.currentX);
    state.indicatorPickupFrame = t < 1 ? requestAnimationFrame(step) : 0;
  }
  state.indicatorPickupFrame = requestAnimationFrame(step);
}

// При отпускании или отмене жеста останавливаем подвод на текущем кадре.
function stopIndicatorPickup(state) {
  cancelAnimationFrame(state.indicatorPickupFrame || 0);
  state.indicatorPickupFrame = 0;
}

// Устанавливает положение и ширину капсулы выбора.

// Измеряет общий бар относительно экрана для перехода обычного видео.
function measureBottomBar() {
  const rect = screen.getBoundingClientRect();
  const nav = bottomNavigation.querySelector('.tab-bar').getBoundingClientRect();
  return { x: nav.left - rect.left, y: nav.top - rect.top, width: nav.width, height: nav.height };
}


// ===== УПРУГИЙ МЕШ СЛИЯНИЯ КАПСУЛ =====
// Девять узлов поперечного контура соединены пружинами. У каждого узла
// собственные смещение и скорость; соседние узлы передают деформацию.
// Это лёгкая двумерная модель упругого контура, а не симуляция жидкости.
function createCapsuleMergeMesh() {
  return Array.from({length:9},()=>({height:0,velocity:0}));
}

function stepCapsuleMergeMesh(mesh, target, elapsed) {
  // Малый фиксированный шаг не даёт пружинам разлететься на редких кадрах.
  const steps=Math.max(1,Math.ceil(elapsed/.004));
  const dt=elapsed/steps;
  for(let step=0;step<steps;step++){
    const heights=mesh.map(node=>node.height);
    mesh.forEach((node,i)=>{
      const t=i/(mesh.length-1);
      const profile=Math.pow(Math.abs(2*t-1),2);
      const desired=target+(1-target)*profile;
      const neighbor=(heights[Math.max(0,i-1)]+heights[Math.min(mesh.length-1,i+1)])/2;
      const force=560*(desired-node.height)+180*(neighbor-node.height)-33*node.velocity;
      node.velocity+=force*dt;
      node.height+=node.velocity*dt;
      if(node.height<0 || node.height>1.045){
        node.height=Math.max(0,Math.min(1.045,node.height));
        node.velocity=0;
      }
    });
  }
}

function capsulePath(r) {
  const radius=Math.min(r.width,r.height)/2, x=r.x,y=r.y,w=r.width,h=r.height;
  return 'M '+(x+radius)+' '+y+' H '+(x+w-radius)+
    ' A '+radius+' '+radius+' 0 0 1 '+(x+w-radius)+' '+(y+h)+
    ' H '+(x+radius)+' A '+radius+' '+radius+' 0 0 1 '+(x+radius)+' '+y+' Z';
}

function capsuleMergeEase(t) {
  t=Math.max(0,Math.min(1,t));
  return t*t*(3-2*t);
}

// Скруглённые торцы существуют в каждом кадре. Меш создаёт только
// дополнительную перемычку и не заменяет внутренние торцы прямыми гранями.
function capsuleMergeFrame(source, bar, progress, mesh) {
  const p=capsuleMergeEase(progress/.72);
  const r=bar.height/2, cy=bar.y+r;
  // В конце капсулы перекрываются на один радиус: внешние края остаются
  // закреплёнными, а внутренние дуги плавно поглощаются общим силуэтом.
  const width=bar.width/2+r;
  const lerp=(a,b,t)=>a+(b-a)*t;
  const left={x:lerp(source.left.x,bar.x,p),y:lerp(source.left.y,bar.y,p),
    width:lerp(source.left.width,width,p),height:lerp(source.left.height,bar.height,p)};
  const rightWidth=lerp(source.right.width,width,p);
  const right={x:lerp(source.right.x+source.right.width,bar.x+bar.width,p)-rightWidth,
    y:lerp(source.right.y,bar.y,p),width:rightWidth,height:lerp(source.right.height,bar.height,p)};
  const gap=right.x-left.x-left.width;
  const contact=capsuleMergeEase((r*.42-gap)/(r*1.65));
  let path=capsulePath(left)+' '+capsulePath(right);
  if(contact>0 && progress<1){
    const mid=(left.x+left.width+right.x)/2;
    const lx=Math.min(left.x+left.width-left.height/2,mid-r*.12);
    const rx=Math.max(right.x+right.height/2,mid+r*.12);
    // Привязка к центрам внутренних скруглений, плавный сплайн между
    // узлами. Внешние точки скрыты внутри самих капсул.
    const nodes=mesh.map((node,i)=>{
      const t=i/(mesh.length-1);
      const edge=Math.pow(Math.abs(2*t-1),2);
      const h=r*Math.min(1.025,Math.max(.002,node.height*contact+edge*(1-contact)*.30));
      return {x:lerp(lx,rx,t),h};
    });
    const top=nodes.map(n=>({x:n.x,y:cy-n.h}));
    const bottom=nodes.slice().reverse().map(n=>({x:n.x,y:cy+n.h}));
    function curve(points){
      let d='';
      for(let i=0;i<points.length-1;i++){
        const a=points[i],b=points[i+1];
        const prev=points[Math.max(0,i-1)],next=points[Math.min(points.length-1,i+2)];
        d+=' C '+(a.x+(b.x-prev.x)/6)+' '+(a.y+(b.y-prev.y)/6)+' '+
          (b.x-(next.x-a.x)/6)+' '+(b.y-(next.y-a.y)/6)+' '+b.x+' '+b.y;
      }
      return d;
    }
    path+=' M '+top[0].x+' '+top[0].y+curve(top)+' L '+bottom[0].x+' '+bottom[0].y+curve(bottom)+' Z';
  }
  // Последний кадр точно совпадает с реальным баром: без скачка размеров.
  if(progress>=1)path=capsulePath(bar);
  return {left,right,gap,contact,path,settle:capsuleMergeEase((progress-.82)/.18)};
}
