// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createMediaPresentationController({animateWatchPip, document, expandVideoPip, finishWatchOpen, isClosingNotifications, mediaSession, minimizeVideoPip, navigation, paintWatchPip, playbackCoordinator, renderScreenState, screen, searchState, setSurfaceAccessible, tabBar, videoPip, videoPipExpand, videoPlayer, videoPreview, watchState, window}){
// SCENARIO_BEGIN
// Liquid Snake — Страница видео, геометрия переходов, жесты и мини-плеер (PiP).


// A pointer click must belong to a fresh, completed tap on the visible PiP.
// A modal transition can reveal PiP under a pointer from another surface.
function createPipActivationGate(){
  let pointer=null,completed=false;
  return Object.freeze({
    begin(id){pointer=id;completed=false;},
    end(id,valid){if(pointer!==id)return;pointer=null;completed=!!valid;},
    reset(){pointer=null;completed=false;},
    consume(detail){const allowed=detail===0||completed;completed=false;pointer=null;return allowed;}
  });
}
const pipActivation=createPipActivationGate();

// Отображение PiP определяется медиакоординатором.
function syncMediaPresentation(route=navigation.snapshot()){
  const next=playbackCoordinator.resolve(route,{
    keyboardVisible:searchState.searchKeyboardOpen||searchState.searchKeyboardProgress>0,
    covered:navigation.notificationsOpen||isClosingNotifications()
  });
  screen.dataset.mediaOwner=next.owner;
  const focused=videoPip.contains(document.activeElement);
  if(!next.pipVisible){
    if(watchState.pipDrag)finishPipDrag();
    pipActivation.reset();
  }
  setSurfaceAccessible(videoPip,next.pipVisible);
  videoPip.hidden=!next.pipVisible;
  if(next.pipVisible)layoutVideoPip();
  if(!next.pipVisible&&focused&&!route.modal&&!searchState.searchKeyboardOpen)
    tabBar.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
  return next;
}

// ===== 11. ГРАНИЦЫ И ПРИВЯЗКА МИНИ-ПЛЕЕРА =====

// Рассчитывает допустимые границы PiP, не перекрывающие плавающие панели.
function pipBounds() {
  const w = screen.clientWidth;
  const h = screen.clientHeight;
  const width = w * .4;
  const height = width * 9 / 16;
  const margin = w * (16 / 420 + .01);
  // Углы закрепления оставляют плавающие панели доступными.
  const minY = h * 59 / 910 + 4 + w * .1143 + 8;
  const maxY = Math.max(minY, h * (1 - 20 / 910 - .063) - 12 - height);
  return { width, height, minX: margin, maxX: Math.max(margin, w - width - margin),
    minY, maxY };
}

// Преобразует нормализованные координаты мини-плеера в экранный прямоугольник.
function pipRect() {
  const b = pipBounds();
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  return {
    x: watchState.pipPosition ? b.minX + watchState.pipPosition.x * (b.maxX - b.minX) : clamp(screen.clientWidth * .5519, b.minX, b.maxX),
    y: watchState.pipPosition ? b.minY + watchState.pipPosition.y * (b.maxY - b.minY) : clamp(screen.clientHeight * (1 - 20 / 910 - .063) - 12 - b.height, b.minY, b.maxY),
    width: b.width, height: b.height
  };
}

// Записывает позицию мини-плеера с учётом ограничений экрана.
function positionVideoPip(x, y) {
  const b = pipBounds();
  const clamp = value => Math.max(0, Math.min(1, value));
  watchState.pipPosition = {
    x: clamp((x - b.minX) / Math.max(1, b.maxX - b.minX)),
    y: clamp((y - b.minY) / Math.max(1, b.maxY - b.minY))
  };
  layoutVideoPip();
}

// Выбирает ближайший из четырёх углов и запускает магнитное закрепление.
function snapVideoPipToCorner() {
  const r = pipRect();
  const b = pipBounds();
  videoPip.classList.add('is-snapping');
  watchState.pipPosition = {
    x: r.x >= (b.minX + b.maxX) / 2 ? 1 : 0,
    y: r.y >= (b.minY + b.maxY) / 2 ? 1 : 0
  };
  layoutVideoPip();
}

// Применяет рассчитанные координаты мини-плеера к DOM.
function layoutVideoPip() {
  const r = pipRect();
  Object.assign(videoPip.style, { left: r.x + 'px', top: r.y + 'px', right: 'auto', bottom: 'auto' });
}


// ===== 17. ЖЕСТ СМАХИВАНИЯ ПЛЕЕРА И ЗАВЕРШЕНИЕ ПЕРЕХОДА =====

// Освобождает указатель, захваченный жестом сворачивания видео.
function releaseVideoDrag() {
  if (!watchState.videoDrag) return;
  const id = watchState.videoDrag.id;
  watchState.videoDrag = null;
  screen.classList.remove('is-video-dragging');
  if (videoPlayer.hasPointerCapture(id)) videoPlayer.releasePointerCapture(id);
}

// Восстанавливает исходный экран при недостаточном или отменённом свайпе.
function cancelVideoDrag() {
  if (!watchState.videoDrag) return;
  const dragging = watchState.videoDrag.dragging;
  releaseVideoDrag();
  if (dragging && navigation.videoOpen && !navigation.videoClosing) {
    navigation.setModalPhase('opening');renderScreenState();
    animateWatchPip(1, finishWatchOpen);
  }
}

// Завершает перетаскивание и привязывает PiP к ближайшему углу.
function finishPipDrag(event) {
  if (!watchState.pipDrag || (event && event.pointerId !== watchState.pipDrag.id)) return;
  const state = watchState.pipDrag;
  watchState.pipDrag = null;
  watchState.suppressPipClick = state.moved;
  pipActivation.end(state.id,event?.type==='pointerup'&&!state.moved&&!videoPip.hidden&&!videoPip.inert&&!navigation.snapshot().modal);
  if (state.moved || event?.type === 'pointercancel' || !event) snapVideoPipToCorner();
  if (videoPipExpand.hasPointerCapture(state.id)) videoPipExpand.releasePointerCapture(state.id);
}

// Подключается из app.js в исходном порядке инициализации.
function initVideoDrag() {
  videoPlayer.addEventListener('pointerdown', event => {
    if (!navigation.videoOpen || navigation.videoClosing || navigation.videoOpening || watchState.videoMotionRunning || watchState.videoDrag ||
        !event.isPrimary || event.button !== 0) return;
    const preview = videoPreview.getBoundingClientRect();
    watchState.videoDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false,
      grabX: (event.clientX - preview.left) / Math.max(1, preview.width),
      grabY: (event.clientY - preview.top) / Math.max(1, preview.height) };
    videoPlayer.setPointerCapture(event.pointerId);
  });
  videoPlayer.addEventListener('pointermove', event => {
    const state = watchState.videoDrag;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x, dy = event.clientY - state.y;
    if (!state.dragging) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) { releaseVideoDrag(); return; }
      if (dy < 8 || dy < Math.abs(dx)) return;
      state.dragging = true;
      watchState.pipPosition = { x: 1, y: 1 };
      watchState.pipFlightOffset = { x: 0, y: 0 };
      screen.classList.add('is-video-dragging', 'is-video-motion');
    }
    const rect = screen.getBoundingClientRect();
    paintWatchPip(1 - Math.max(0, dy) / Math.max(1, screen.clientHeight * .65), {
      x: event.clientX - rect.left, y: event.clientY - rect.top,
      grabX: state.grabX, grabY: state.grabY
    });
  });
  videoPlayer.addEventListener('pointerup', event => {
    const state = watchState.videoDrag;
    if (!state || state.id !== event.pointerId) return;
    if (state.dragging && event.clientY - state.y >= screen.clientHeight * .2) {
      const dx = event.clientX - state.x;
      minimizeVideoPip(dx < -screen.clientWidth * .03 ? 0 : 1);
    } else cancelVideoDrag();
  });
  videoPlayer.addEventListener('pointercancel', cancelVideoDrag);
  videoPlayer.addEventListener('lostpointercapture', cancelVideoDrag);
  videoPlayer.addEventListener('contextmenu', event => event.preventDefault());
  window.addEventListener('blur', cancelVideoDrag);
}

// Подключается из app.js в исходном порядке инициализации.
function initPipDrag() {
  videoPipExpand.addEventListener('pointerdown', event => {
    if (videoPip.hidden || videoPip.inert || watchState.pipDrag || !event.isPrimary || event.button !== 0) return;
    // Новое перетаскивание прерывает закрепление без скачка координат.
    pipActivation.begin(event.pointerId);
    const rect = screen.getBoundingClientRect();
    const current = videoPip.getBoundingClientRect();
    videoPip.classList.remove('is-snapping');
    positionVideoPip(current.left - rect.left, current.top - rect.top);
    const r = pipRect();
    watchState.suppressPipClick = false;
    watchState.pipDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: r.x, top: r.y, moved: false };
    videoPipExpand.setPointerCapture(event.pointerId);
  });
  videoPipExpand.addEventListener('pointermove', event => {
    if (!watchState.pipDrag || watchState.pipDrag.id !== event.pointerId) return;
    const dx = event.clientX - watchState.pipDrag.x;
    const dy = event.clientY - watchState.pipDrag.y;
    if (!watchState.pipDrag.moved && Math.hypot(dx, dy) < 5) return;
    watchState.pipDrag.moved = true;
    positionVideoPip(watchState.pipDrag.left + dx, watchState.pipDrag.top + dy);
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initPipActions() {
  videoPipExpand.addEventListener('pointerup', finishPipDrag);
  videoPipExpand.addEventListener('pointercancel', finishPipDrag);
  videoPipExpand.addEventListener('lostpointercapture', finishPipDrag);
  videoPipExpand.addEventListener('contextmenu', event => event.preventDefault());
  window.addEventListener('blur', () => {finishPipDrag();pipActivation.reset();});
  videoPipExpand.addEventListener('click', event => {
    const allowed=pipActivation.consume(event.detail);
    const dragged=watchState.suppressPipClick&&event.detail!==0;
    watchState.suppressPipClick=false;
    if(!allowed||dragged||videoPip.hidden||videoPip.inert||navigation.snapshot().modal)return;
    expandVideoPip();
  });
  videoPip.querySelector('.video-pip-close').addEventListener('click', () => {
    if(videoPip.hidden||videoPip.inert)return;
    playbackCoordinator.requestPip(false);
    mediaSession.stop();
    syncMediaPresentation();
    const origin = watchState.videoOrigin;
    watchState.videoOrigin = null;
    if (origin?.isConnected && !origin.closest('[inert], [hidden]')) {
      origin.focus({ preventScroll: true });
    } else tabBar.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
  });

}
// SCENARIO_END
  return Object.freeze({createPipActivationGate, syncMediaPresentation, pipBounds, pipRect, positionVideoPip, snapVideoPipToCorner, layoutVideoPip, releaseVideoDrag, cancelVideoDrag, finishPipDrag, initVideoDrag, initPipDrag, initPipActions});
}
