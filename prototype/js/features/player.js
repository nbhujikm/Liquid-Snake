// Liquid Snake — Страница видео, геометрия переходов, жесты и мини-плеер (PiP).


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
    x: pipPosition ? b.minX + pipPosition.x * (b.maxX - b.minX) : clamp(screen.clientWidth * .5519, b.minX, b.maxX),
    y: pipPosition ? b.minY + pipPosition.y * (b.maxY - b.minY) : clamp(screen.clientHeight * (1 - 20 / 910 - .063) - 12 - b.height, b.minY, b.maxY),
    width: b.width, height: b.height
  };
}

// Записывает позицию мини-плеера с учётом ограничений экрана.
function positionVideoPip(x, y) {
  const b = pipBounds();
  const clamp = value => Math.max(0, Math.min(1, value));
  pipPosition = {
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
  pipPosition = {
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

// ===== 12. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ВИДЕОПЕРЕХОДОВ =====

// Общая кривая плавного разгона и торможения с фиксированным коэффициентом.
function watchEase(t) {
  return watchFlightEase(t, .56);
}

// Запоминает состояния фоновых элементов и временно блокирует ввод.
function lockWatchSource() {
  videoUnderlying = Array.from(screen.children).flatMap(el=>el===controlLayer?Array.from(controlLayer.children):[el])
    .filter(el => el !== videoModal && el !== videoPip && !el.matches('.system-home-indicator'))
    .map(el => [el, el.inert, el.style.translate]);
  videoUnderlying.forEach(([el]) => { el.inert = true; });
}

// Смещает фон при резервном иерархическом переходе.
function paintWatchSource(progress) {
  const x = -screen.clientWidth * .25 * progress;
  videoUnderlying.forEach(([el]) => { el.style.translate = x + 'px 0px'; });
}

// Восстанавливает смещения и при необходимости исходную доступность фона.
function restoreWatchSource(unlock = false) {
  videoUnderlying.forEach(([el, inert, translate]) => {
    el.style.translate = translate;
    if (unlock) el.inert = inert;
  });
  if (unlock) videoUnderlying = [];
}

// Очищает временные стили, классы, копии вкладок и геометрию после перехода.
function resetWatchVisuals() {
  screen.classList.remove('is-watch-detaching', 'is-watch-under-toolbar',
    'is-watch-pip-flight', 'is-video-dragging', 'is-watch-bar-morph', 'is-watch-under-bottom', 'is-watch-no-bar');
  for (const property of ['left', 'top', 'right', 'bottom', 'width', 'height',
    'border-radius', 'box-shadow', 'transform']) videoModal.style.removeProperty(property);
  videoDetails.style.opacity = '';
  videoDetails.style.padding = '';
  videoModal.style.removeProperty('--watch-dim');
  videoModal.style.removeProperty('--watch-blur');
  pipSurface = null;
  pipCurrentRect = null;
  for (const property of ['left', 'top', 'width', 'height', 'border-radius', 'box-shadow', '--watch-bar-content-opacity'])
    videoDetails.style.removeProperty(property);
  if (watchMorphTabs) watchMorphTabs.remove();
  watchMorphTabs = null;
  videoPreview.querySelector('svg').style.cssText = '';
  videoPreview.querySelector('.video-player-duration').style.cssText = '';
  pipFlightOffset = { x: 0, y: 0 };
  videoPlayer.style.left = '';
  videoPlayer.style.top = '';
  videoPlayer.style.width = '';
  videoPlayer.style.paddingTop = '';
  videoPlayer.style.borderRadius = '';
  videoPlayer.style.boxShadow = '';
  videoPreview.style.height = '';
  if (watchOpeningSource) watchOpeningSource.style.visibility = watchSourceVisibility;
  watchOpeningSource = null;
  watchOpeningGeometry = null;
  watchMode = '';
}

// Проверяет доступность общего бара перед морфингом.
function measureWatchBarRect() {
  // Бар доступен на главной и в результатах, но не в подсказках и уведомлениях.
  if ((searching && !resultsShown) || notificationsOpen || closingNotifications || bottomNavigation.hidden ||
      getComputedStyle(bottomNavigation).display === 'none') return null;
  const bar = measureBottomBar();
  return bar.width && bar.height ? bar : null;
}

// Изменяет размытие до 18 px и затемнение до 42% по прогрессу.
function paintWatchBackdrop(progress) {
  const p = Math.max(0, Math.min(1, progress));
  videoModal.style.setProperty('--watch-dim', String(.42 * p));
  videoModal.style.setProperty('--watch-blur', (18 * p) + 'px');
}

// ===== 13. РАСЧЁТ ОТДЕЛЕНИЯ ПЛЕЕРА И РАСШИРЕНИЯ БАРА =====

// Измеряет исходное превью, перекрытия кнопок и бар; кэширует тайминг перехода.
function measureWatchDetach() {
  const rect = screen.getBoundingClientRect();
  const thumb = watchOpeningSource.getBoundingClientRect();
  const w = screen.clientWidth;
  const buttons = searching ? [searchPanel, notificationButton] :
    [picker, notificationButton];
  let escapeY = thumb.top - rect.top;
  let underToolbar = false;
  for (const button of buttons) {
    const style = getComputedStyle(button), box = button.getBoundingClientRect();
    if (button.hidden || style.display === 'none' || style.visibility === 'hidden' ||
        Number(style.opacity) === 0 || !box.width || !box.height) continue;
    if (thumb.left < box.right && thumb.right > box.left &&
        thumb.top < box.bottom && thumb.bottom > box.top) {
      underToolbar = true;
      escapeY = Math.max(escapeY, box.bottom - rect.top + 4);
    }
  }
  // Освобождаем все видимые капсулы на пути, включая расположенные ниже первой.
  if (underToolbar) {
    for (const button of buttons) {
      const style = getComputedStyle(button), box = button.getBoundingClientRect();
      if (button.hidden || style.display === 'none' || style.visibility === 'hidden' ||
          Number(style.opacity) === 0 || !box.width || !box.height) continue;
      if (thumb.left < box.right && thumb.right > box.left)
        escapeY = Math.max(escapeY, box.bottom - rect.top + 4);
    }
  }
  const bar = measureWatchBarRect();
  watchOpeningGeometry = {
    x: thumb.left - rect.left, y: thumb.top - rect.top,
    width: thumb.width, height: thumb.height, w, h: screen.clientHeight,
    safe: w * 59 / 420, escapeY, underToolbar, bar
  };
  watchOpeningGeometry.timing = watchBarTiming(watchOpeningGeometry);
}

// Большое расстояние требует более сильного разгона; время растёт медленнее расстояния.
// Определяет время и интенсивность разгона по расстоянию до верхней границы.
function watchDetachTiming(g) {
  const clamp = value => Math.max(0, Math.min(1, value));
  const start = g.underToolbar ? g.escapeY : g.y;
  const distance = Math.abs(start - g.safe);
  const range = Math.max(1, g.h * .8);
  const fraction = clamp(distance / range);
  const ascent = VIDEO_ASCENT_MIN_MS + VIDEO_ASCENT_EXTRA_MS * fraction;
  const escape = g.underToolbar
    ? 90 + 65 * clamp(Math.abs(g.escapeY - g.y) / Math.max(1, g.h * .3))
    : 0;
  return { duration: ascent + escape, split: escape / (ascent + escape),
    bias: .60 + .18 * fraction };
}

// Кривая Безье шестой степени: нулевая скорость и ускорение на концах.
// Вычисляет кривую Безье шестой степени с нулевой скоростью на концах.
function watchFlightEase(t, bias) {
  const u = Math.max(0, Math.min(1, t)), v = 1 - u;
  return 20 * v**3 * u**3 * bias + 15 * v**2 * u**4 + 6 * v * u**5 + u**6;
}

// Возвращает прямоугольник плеера; при перекрытии сначала освобождает верхние кнопки.
function watchDetachGeometry(g, progress, timing = watchDetachTiming(g)) {
  const t = Math.max(0, Math.min(1, progress));
  const split = timing.split;
  const lerp = (a, b, p) => a + (b - a) * p;
  if (split && t < split) {
    return { x: g.x, y: lerp(g.y, g.escapeY, watchFlightEase(t / split, .58)),
      width: g.width, height: g.height, safe: 0, under: true };
  }
  const p = watchFlightEase((t - split) / (1 - split), timing.bias);
  return { x: lerp(g.x, 0, p), y: lerp(g.underToolbar ? g.escapeY : g.y, g.safe, p),
    width: lerp(g.width, g.w, p), height: lerp(g.height, g.w * 9 / 16, p),
    safe: g.safe * p, under: false };
}

// Бар начинает расширяться после освобождения его верхнего края.
// Однократно находит момент освобождения бара двоичным поиском и рассчитывает длительность.
function watchBarTiming(g) {
  const flight = watchDetachTiming(g);
  if (!g.bar) return { flight: flight.duration, flightTiming: flight, start: 0, duration: 0, total: flight.duration, bias: .56 };
  const clamp = v => Math.max(0, Math.min(1, v));
  const top = g.bar.y, startBottom = g.y + g.height;
  let start = g.underToolbar ? flight.duration * flight.split : 0;
  const bottomAt = ms => {
    const r = watchDetachGeometry(g, ms / flight.duration, flight);
    return r.y + r.height;
  };
  if (bottomAt(start) > top - 4) {
    let lo = start, hi = flight.duration;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bottomAt(mid) <= top - 4) hi = mid; else lo = mid;
    }
    start = hi;
  }
  const gap = Math.max(0, top - startBottom);
  const fraction = clamp(gap / Math.max(1, g.h * .65));
  // Чем дальше плеер, тем быстрее расширение; время самого плеера сохраняется.
  const duration = Math.max(flight.duration - start, 310 - 120 * fraction);
  return { flight: flight.duration, flightTiming: flight, start, duration, total: start + duration,
    bias: .48 + .30 * fraction };
}

// Вычисляет положение плеера и расширяемой контекстной области без пересечения.
function watchBarGeometry(g, elapsed, timing = watchBarTiming(g)) {
  const player = watchDetachGeometry(g, elapsed / timing.flight, timing.flightTiming);
  if (!g.bar) return { player, active: false, underBottom: false, timing };
  const bar = g.bar, clamp = v => Math.max(0, Math.min(1, v));
  const p = watchFlightEase(clamp((elapsed - timing.start) / timing.duration), timing.bias);
  const active = elapsed >= timing.start;
  const targetTop = g.safe + g.w * 9 / 16;
  // Движущаяся граница не позволяет контекстной области пересечь плеер.
  const boundary = Math.max(targetTop, player.y + player.height);
  const y = bar.y + (boundary - bar.y) * p;
  const bottom = bar.y + bar.height + (g.h - bar.y - bar.height) * p;
  return { player, active, underBottom: !active && player.y + player.height > bar.y - 4,
    p, x: bar.x * (1 - p), y, width: bar.width + (g.w - bar.width) * p,
    height: Math.max(0, bottom - y), radius: bar.height / 2 * (1 - p), timing };
}

// ===== 14. ОТРИСОВКА ПЕРЕХОДА ПО КАДРАМ =====

// Превращает нижнюю капсулу в контекстную страницу и обратно.
function paintWatchBar(r, g) {
  screen.classList.toggle('is-watch-under-bottom', r.underBottom);
  screen.classList.toggle('is-watch-bar-morph', r.active);
  if (!r.active) {
    if (watchMorphTabs) watchMorphTabs.style.visibility = 'hidden';
    return;
  }
  if (!watchMorphTabs) {
    watchMorphTabs = cloneControlVisual(bottomNavigation.querySelector('.tab-bar'));
    watchMorphTabs.classList.add('watch-morph-tabs');
    watchMorphTabs.inert = true;
    watchMorphTabs.setAttribute('aria-hidden', 'true');
    videoModal.appendChild(watchMorphTabs);
  }
  Object.assign(videoDetails.style, {
    left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px',
    borderRadius: r.radius + 'px',
    boxShadow: '0 4px 16px rgba(0,0,0,' + (.12 * (1 - r.p)) + ')'
  });
  videoDetails.style.setProperty('--watch-bar-content-opacity',
    String(Math.max(0, Math.min(1, (r.p - .18) / .65))));
  const bar = g.bar;
  Object.assign(watchMorphTabs.style, {
    visibility: 'visible', left: r.x + 'px', top: r.y + 'px',
    width: r.width + 'px', height: bar.height + 'px',
    borderRadius: r.radius + 'px',
    opacity: String(Math.max(0, 1 - r.p * 3.5))
  });
}

// Отрисовывает один кадр подъёма плеера, морфинга бара и эффектов фона.
function paintWatchDetach(progress) {
  watchMode = 'detach';
  watchProgress = Math.max(0, Math.min(1, progress));
  const g = watchOpeningGeometry;
  const morph = watchBarGeometry(g, watchProgress * g.timing.total, g.timing);
  const r = morph.player;
  screen.classList.add('is-watch-detaching');
  screen.classList.toggle('is-watch-under-toolbar', r.under);
  videoModal.style.transform = '';
  Object.assign(videoPlayer.style, {
    left: r.x + 'px', top: (r.y - r.safe) + 'px',
    width: r.width + 'px', paddingTop: r.safe + 'px'
  });
  videoPreview.style.height = r.height + 'px';
  paintWatchBar(morph, g);
  paintWatchBackdrop(watchEase(watchProgress));
}

// Резервный горизонтальный переход без исходного превью.
// Резервный переход, если исходное превью недоступно.
function paintWatchPush(progress) {
  watchMode = 'push';
  watchProgress = Math.max(0, Math.min(1, progress));
  videoModal.style.transform = 'translateX(' + ((1 - watchProgress) * screen.clientWidth) + 'px)';
  paintWatchSource(watchProgress);
}

// Управляет временем requestAnimationFrame, отменой и завершением анимации.
function animateWatch(paint, target, duration, finish, easing = watchEase) {
  cancelAnimationFrame(videoFrame);
  videoMotionRunning = true;
  const from = watchProgress;
  const length = Math.max(80, duration * Math.abs(target - from));
  if (reduceMotion.matches || Math.abs(target - from) < .001) {
    paint(target); videoMotionRunning = false; finish(); return;
  }
  const start = performance.now();
  function step(now) {
    const t = Math.max(0, Math.min(1, (now - start) / length));
    paint(from + (target - from) * easing(t));
    if (t < 1) videoFrame = requestAnimationFrame(step);
    else { videoFrame = 0; videoMotionRunning = false; finish(); }
  }
  videoFrame = requestAnimationFrame(step);
}

// Фиксирует конечное состояние страницы и выполняет отложенное закрытие.
function finishWatchOpen() {
  resetWatchVisuals();
  restoreWatchSource();
  watchProgress = 1;
  videoOpening = false;
  screen.classList.remove('is-video-motion');
  videoModal.focus({ preventScroll: true });
  if (videoCloseRequested) {
    videoCloseRequested = false;
    closeVideo();
  }
}

// ===== 15. ЗАПОЛНЕНИЕ И ОТКРЫТИЕ СТРАНИЦЫ ВИДЕО =====

// Подбирает три локальные рекомендации с приоритетом темы и канала.
function renderWatchRecommendations(video) {
  const list = videoDetails.querySelector('.watch-recommendation-list');
  list.replaceChildren();
  const source = homeVideoSamples.find(sample => sample.title === video.title);
  const category = video.category ?? source?.category;
  const alternatives = homeVideoSamples.filter(sample => sample.title !== video.title);
  const related = alternatives.filter(sample => category !== undefined && sample.category === category);
  const sameChannel = alternatives.filter(sample => sample.channel === video.channel && !related.includes(sample));
  const other = alternatives.filter(sample => !related.includes(sample) && !sameChannel.includes(sample));
  for (const sample of [...related, ...sameChannel, ...other].slice(0, 3)) {
    const card = createVideoCard(sample);
    // Рекомендации пока демонстрационные, без навигации.
    card.removeAttribute('role');
    card.removeAttribute('tabindex');
    card.removeAttribute('aria-label');
    // Клонирование убирает обработчики активации карточки.
    list.appendChild(card.cloneNode(true));
  }
}

// Заполняет страницу выбранным видео, блокирует фон и запускает общий переход.
function openVideo(video, origin) {
  if (videoOpen || videoClosing || closingNotifications) return;
  if (searchMorphFrame && searchMorphTarget === 0) {
    cancelAnimationFrame(searchMorphFrame);
    finishSearchMorph(0);
  }
  finishShortsSplit(); finishShortsNavReveal();
  cancelCategorySwipe();
  videoPip.hidden = true;
  resetWatchVisuals();
  watchBarProfile = null;
  cancelGesture();
  cancelTabGesture();
  setExpanded(false, false);
  videoOrigin = origin;
  videoModal.querySelector('.video-modal-title').textContent = video.title;
  videoModal.querySelector('.video-modal-meta').textContent = video.meta;
  videoModal.querySelector('.video-modal-channel-name').textContent = video.channel;
  videoModal.querySelector('.video-modal-avatar').textContent = video.initials;
  videoModal.querySelector('.video-player-duration').textContent = video.duration;
  const colors = video.colors || homePalettes[0];
  videoPreview.style.setProperty('--preview-bg', colors[0]);
  videoPreview.style.setProperty('--preview-end', colors[1]);
  videoPreview.style.setProperty('--preview-ink', colors[2]);
  videoPip.style.setProperty('--preview-bg', colors[0]);
  videoPip.style.setProperty('--preview-end', colors[1]);
  videoPip.style.setProperty('--preview-ink', colors[2]);
  videoPip.querySelector('.video-pip-duration').textContent = video.duration;
  videoPipExpand.setAttribute('aria-label', 'Развернуть: ' + video.title);
  renderWatchRecommendations(video);
  videoDetails.scrollTop = 0;
  lockWatchSource();
  videoOpen = true;
  videoOpening = true;
  videoModal.inert = false;
  videoModal.setAttribute('aria-hidden', 'false');
  screen.classList.add('is-video-open', 'is-video-motion');
  watchOpeningSource = origin?.querySelector('.home-thumbnail') || null;
  if (watchOpeningSource) {
    measureWatchDetach();
    if (watchOpeningGeometry.bar) {
      const timing = watchOpeningGeometry.timing;
      watchBarProfile = { start: timing.start / timing.total, bias: timing.bias };
    }
    watchSourceVisibility = watchOpeningSource.style.visibility;
    watchOpeningSource.style.visibility = 'hidden';
    paintWatchDetach(0);
    animateWatch(paintWatchDetach, 1, watchOpeningGeometry.timing.total,
      finishWatchOpen, t => t);
  } else {
    paintWatchPush(0);
    animateWatch(paintWatchPush, 1, VIDEO_PUSH_MS, finishWatchOpen);
  }
}

// Плеер уменьшается к PiP, а точка захвата следует за указателем.
// ===== 16. СВОРАЧИВАНИЕ В PIP И ОБРАТНОЕ ПРЕОБРАЗОВАНИЕ БАРА =====

// Рассчитывает прямоугольник при перетаскивании и сохраняет точку захвата.
function pipFlightGeometry(w, h, dock, progress, offset, point = null) {
  const p = Math.max(0, Math.min(1, progress)), q = 1 - p;
  const width = w * p + dock.width * q, height = h * p + dock.height * q;
  const safe = w * 59 / 420 * p, previewHeight = width * 9 / 16;
  const baseX = dock.x * q, baseY = dock.y * q;
  let x = baseX + offset.x, y = baseY + offset.y;
  if (point) {
    x = Math.max(0, Math.min(w - width, point.x - point.grabX * width));
    y = Math.max(0, Math.min(h - height, point.y - safe - point.grabY * previewHeight));
  }
  return { x, y, width, height, safe, previewHeight, p, q,
    offset: { x: x - baseX, y: y - baseY } };
}

// Воспроизводит кривую морфинга бара в обратном направлении.
function pipBarGeometry(g, player, progress, profile) {
  const p = Math.max(0, Math.min(1, progress));
  if (!g.bar) return { active: false, underBottom: false };
  const bar = g.bar;
  const start = profile?.start ?? 0, bias = profile?.bias ?? .56;
  // При свайпе вниз кривая расширения бара воспроизводится обратно.
  const phase = watchFlightEase((p - start) / Math.max(.001, 1 - start), bias);
  const targetTop = g.safe + g.w * 9 / 16;
  const desiredTop = bar.y + (targetTop - bar.y) * phase;
  const playerBottom = player.y + player.safe + player.previewHeight;
  // При отклонении жеста удерживаем контекст ниже плеера, пока позволяет пространство.
  const y = Math.min(bar.y, Math.max(desiredTop, playerBottom));
  const bottom = bar.y + bar.height + (g.h - bar.y - bar.height) * phase;
  return { active: phase > 0, underBottom: false, p: phase,
    x: bar.x * (1 - phase), y, width: bar.width + (g.w - bar.width) * phase,
    height: Math.max(0, bottom - y), radius: bar.height / 2 * (1 - phase) };
}

// Измеряет экран и доступный бар перед сворачиванием или раскрытием PiP.
function measurePipSurface() {
  const w = screen.clientWidth, h = screen.clientHeight;
  pipSurface = { w, h, safe: w * 59 / 420, bar: measureWatchBarRect() };
}

// Отрисовывает независимое движение плеера, контекста и эффектов фона.
function paintWatchPip(progress, point = null) {
  watchMode = 'pip';
  watchProgress = Math.max(0, Math.min(1, progress));
  if (!pipSurface) measurePipSurface();
  const g = pipSurface, w = g.w, h = g.h;
  const r = pipFlightGeometry(w, h, pipRect(), watchProgress, pipFlightOffset, point);
  pipFlightOffset = r.offset;
  pipCurrentRect = r;
  screen.classList.add('is-watch-pip-flight');
  screen.classList.toggle('is-watch-no-bar', !g.bar);
  // Прозрачная поверхность остаётся размером с экран; движутся плеер и бар.
  Object.assign(videoPlayer.style, {
    left: r.x + 'px', top: r.y + 'px',
    width: r.width + 'px', paddingTop: r.safe + 'px',
    borderRadius: (12 * r.q) + 'px',
    boxShadow: '0 4px 16px rgba(0,0,0,' + (.16 * r.q) + ')'
  });
  videoPreview.style.height = r.previewHeight + 'px';
  const icon = videoPreview.querySelector('svg');
  icon.style.width = icon.style.height = (w * .13 * r.p + w * .052 * r.q) + 'px';
  Object.assign(videoPreview.querySelector('.video-player-duration').style, {
    right: (4 + 4 * r.p) + 'px', bottom: (4 + 4 * r.p) + 'px',
    borderRadius: (3 + 2 * r.p) + 'px',
    padding: (2 + r.p) + 'px ' + (3 + 3 * r.p) + 'px',
    fontSize: (Math.max(7, Math.min(9, w * .019)) * r.q + Math.max(9, Math.min(12, w * .028)) * r.p) + 'px',
    lineHeight: String(1 + .4 * r.p)
  });
  const morph = pipBarGeometry(g, r, watchProgress, watchBarProfile);
  paintWatchBar(morph, g);
  if (!g.bar) {
    videoDetails.style.top = (g.safe + w * 9 / 16) + 'px';
    videoDetails.style.opacity = String(watchProgress);
  }
  paintWatchBackdrop(watchEase(watchProgress));
}

// Плавно устраняет смещение от жеста и доводит переход до цели.
function animateWatchPip(target, finish) {
  const offset = { ...pipFlightOffset }, from = watchProgress;
  // Доводим размер до цели и устраняем смещение, вызванное жестом.
  const paint = p => {
    const fraction = Math.abs(target - from) < .001 ? 1 :
      Math.max(0, Math.min(1, (p - from) / (target - from)));
    pipFlightOffset = { x: offset.x * (1 - fraction), y: offset.y * (1 - fraction) };
    paintWatchPip(p);
  };
  animateWatch(paint, target, VIDEO_PIP_MS, finish);
}

// ===== 17. ЖЕСТ СМАХИВАНИЯ ПЛЕЕРА И ЗАВЕРШЕНИЕ ПЕРЕХОДА =====

// Освобождает указатель, захваченный жестом сворачивания видео.
function releaseVideoDrag() {
  if (!videoDrag) return;
  const id = videoDrag.id;
  videoDrag = null;
  screen.classList.remove('is-video-dragging');
  if (videoPlayer.hasPointerCapture(id)) videoPlayer.releasePointerCapture(id);
}

// Восстанавливает исходный экран при недостаточном или отменённом свайпе.
function cancelVideoDrag() {
  if (!videoDrag) return;
  const dragging = videoDrag.dragging;
  releaseVideoDrag();
  if (dragging && videoOpen && !videoClosing) {
    videoOpening = true;
    animateWatchPip(1, finishWatchOpen);
  }
}

// Выбирает нижний угол и завершает обратную анимацию в мини-плеер.
function minimizeVideoPip(dockX = 1) {
  if (!videoOpen || videoClosing || videoOpening) return;
  const p = watchMode === 'pip' ? watchProgress : 1;
  const current = watchMode === 'pip' && pipCurrentRect
    ? pipCurrentRect : { x: 0, y: 0 };
  videoPip.classList.remove('is-snapping');
  pipPosition = { x: dockX === 0 ? 0 : 1, y: 1 };
  const dock = pipRect();
  pipFlightOffset = {
    x: current.x - dock.x * (1 - p),
    y: current.y - dock.y * (1 - p)
  };
  releaseVideoDrag();
  videoOpen = false;
  videoClosing = true;
  screen.classList.add('is-video-closing', 'is-video-motion');
  screen.classList.remove('is-video-open');
  // После освобождения указателя отключаем интерактивность страницы видео.
  videoModal.inert = true;
  videoModal.setAttribute('aria-hidden', 'true');
  paintWatchPip(p);
  animateWatchPip(0, finishWatchClose);
}



// Атомарно заменяет анимируемый плеер на PiP и восстанавливает фон.
function finishWatchClose() {
  // В одном кадре восстанавливаем исходную страницу и показываем PiP.
  videoModal.style.visibility = 'hidden';
  screen.classList.remove('is-video-closing', 'is-video-motion');
  resetWatchVisuals();
  restoreWatchSource(true);
  videoClosing = false;
  videoModal.style.visibility = '';
  layoutVideoPip();
  videoPip.hidden = false;
  videoPipExpand.focus({ preventScroll: true });
}

// Закрывает видео через PiP; при открытии откладывает команду до конца перехода.
function closeVideo() {
  if (!videoOpen || videoClosing) return;
  if (videoOpening) { videoCloseRequested = true; return; }
  minimizeVideoPip();
}



// ===== 18. РАСКРЫТИЕ, ПЕРЕТАСКИВАНИЕ И ЗАКРЫТИЕ PIP =====

// Раскрывает мини-плеер из текущего угла с обратным морфингом бара.
function expandVideoPip() {
  if (videoPip.hidden || videoOpen || videoClosing || closingNotifications) return;
  if (searching && !resultsShown && searchKeyboardOpen) {
    searchKeyboardOpen = false;
    searchInput.blur();
    cancelAnimationFrame(searchMorphFrame);
    searchMorphTarget = 1;
    searchKeyboardTarget = 0;
    paintSearchMorph(1, 0);
    finishSearchMorph(1, 0);
  } else if (searchMorphFrame && searchMorphTarget === 0) {
    cancelAnimationFrame(searchMorphFrame);
    finishSearchMorph(0, 0);
  }
  finishShortsSplit(); finishShortsNavReveal();
  cancelCategorySwipe();
  cancelGesture();
  cancelTabGesture();
  const rect = screen.getBoundingClientRect();
  const current = videoPip.getBoundingClientRect();
  videoPip.classList.remove('is-snapping');
  positionVideoPip(current.left - rect.left, current.top - rect.top);
  videoPip.hidden = true;
  resetWatchVisuals();
  lockWatchSource();
  videoOpen = true;
  videoOpening = true;
  videoModal.inert = false;
  videoModal.setAttribute('aria-hidden', 'false');
  screen.classList.add('is-video-motion', 'is-video-open');
  // Раскрытие использует ту же обратимую геометрию.
  paintWatchPip(0);
  animateWatchPip(1, finishWatchOpen);
}


// Завершает перетаскивание и привязывает PiP к ближайшему углу.
function finishPipDrag(event) {
  if (!pipDrag || (event && event.pointerId !== pipDrag.id)) return;
  const state = pipDrag;
  pipDrag = null;
  suppressPipClick = state.moved;
  if (state.moved || event?.type === 'pointercancel' || !event) snapVideoPipToCorner();
  if (videoPipExpand.hasPointerCapture(state.id)) videoPipExpand.releasePointerCapture(state.id);
}

// Подключается из app.js в исходном порядке инициализации.
function initVideoDrag() {
  videoPlayer.addEventListener('pointerdown', event => {
    if (!videoOpen || videoClosing || videoOpening || videoMotionRunning || videoDrag ||
        !event.isPrimary || event.button !== 0) return;
    const preview = videoPreview.getBoundingClientRect();
    videoDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false,
      grabX: (event.clientX - preview.left) / Math.max(1, preview.width),
      grabY: (event.clientY - preview.top) / Math.max(1, preview.height) };
    videoPlayer.setPointerCapture(event.pointerId);
  });
  videoPlayer.addEventListener('pointermove', event => {
    const state = videoDrag;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x, dy = event.clientY - state.y;
    if (!state.dragging) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) { releaseVideoDrag(); return; }
      if (dy < 8 || dy < Math.abs(dx)) return;
      state.dragging = true;
      pipPosition = { x: 1, y: 1 };
      pipFlightOffset = { x: 0, y: 0 };
      screen.classList.add('is-video-dragging', 'is-video-motion');
    }
    const rect = screen.getBoundingClientRect();
    paintWatchPip(1 - Math.max(0, dy) / Math.max(1, screen.clientHeight * .65), {
      x: event.clientX - rect.left, y: event.clientY - rect.top,
      grabX: state.grabX, grabY: state.grabY
    });
  });
  videoPlayer.addEventListener('pointerup', event => {
    const state = videoDrag;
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
function initVideoResize() {
  window.addEventListener('resize', () => {
    layoutVideoPip();
    if (watchMode === 'detach' && watchOpeningSource) {
      measureWatchDetach();
      paintWatchDetach(watchProgress);
    } else if (watchMode === 'push') paintWatchPush(watchProgress);
    else if (watchMode === 'pip') { measurePipSurface(); paintWatchPip(watchProgress); }
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initPipDrag() {
  videoPipExpand.addEventListener('pointerdown', event => {
    if (videoPip.hidden || pipDrag || !event.isPrimary || event.button !== 0) return;
    // Новое перетаскивание прерывает закрепление без скачка координат.
    const rect = screen.getBoundingClientRect();
    const current = videoPip.getBoundingClientRect();
    videoPip.classList.remove('is-snapping');
    positionVideoPip(current.left - rect.left, current.top - rect.top);
    const r = pipRect();
    suppressPipClick = false;
    pipDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: r.x, top: r.y, moved: false };
    videoPipExpand.setPointerCapture(event.pointerId);
  });
  videoPipExpand.addEventListener('pointermove', event => {
    if (!pipDrag || pipDrag.id !== event.pointerId) return;
    const dx = event.clientX - pipDrag.x;
    const dy = event.clientY - pipDrag.y;
    if (!pipDrag.moved && Math.hypot(dx, dy) < 5) return;
    pipDrag.moved = true;
    positionVideoPip(pipDrag.left + dx, pipDrag.top + dy);
  });
}

// Подключается из app.js в исходном порядке инициализации.
function initPipActions() {
  videoPipExpand.addEventListener('pointerup', finishPipDrag);
  videoPipExpand.addEventListener('pointercancel', finishPipDrag);
  videoPipExpand.addEventListener('lostpointercapture', finishPipDrag);
  videoPipExpand.addEventListener('contextmenu', event => event.preventDefault());
  window.addEventListener('blur', () => finishPipDrag());
  videoPipExpand.addEventListener('click', event => {
    if (suppressPipClick && event.detail !== 0) {
      suppressPipClick = false;
      return;
    }
    suppressPipClick = false;
    expandVideoPip();
  });
  videoPip.querySelector('.video-pip-close').addEventListener('click', () => {
    videoPip.hidden = true;
    const origin = videoOrigin;
    videoOrigin = null;
    if (origin?.isConnected && !origin.closest('[inert], [hidden]')) {
      origin.focus({ preventScroll: true });
    } else tabBar.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
  });

}
