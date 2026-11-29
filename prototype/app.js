// Liquid Snake — логика прототипа.
// HTML и CSS остаются независимыми; сборщик и сетевые зависимости не нужны.
// CSS-классы is-* переключают визуальные состояния; прогресс анимаций лежит в диапазоне 0..1.
// Порядок инициализации сохранён: обработчики вызываются после загрузки DOM.

// ===== 01. ССЫЛКИ НА DOM, СОСТОЯНИЕ И ТЕСТОВЫЕ ЗАПРОСЫ =====

const feed = document.querySelector('.content-area');
let nextVideoNumber = 1;

const tabButtons = document.querySelectorAll('.tab-button[data-tab]');
const sectionPanel = document.querySelector('.section-panel');
const sectionTitle = document.querySelector('#section-title');

const picker = document.querySelector('.category-picker');
const trigger = picker.querySelector('.category-trigger');
const options = picker.querySelector('.category-options');
const categoryButtons = Array.from(options.querySelectorAll('.category-option'));
const categorySelection = options.querySelector('.category-selection');
const screen = document.querySelector('.screen');
const searchButton = document.querySelector('.search-button');
const searchLayer = document.querySelector('.search-layer');
const notificationButton = document.querySelector('.notifications-button');
const notificationsLayer = document.querySelector('.notifications-layer');
const notificationsList = notificationsLayer.querySelector('.notifications-list');
let newestFirst = true;
const notificationsBack = document.querySelector('.notifications-back');
const notificationsHeading = document.querySelector('.notifications-heading');
const bottomNavigation = document.querySelector('.bottom-navigation');
const searchPanel = document.querySelector('.search-panel');
const searchInput = searchPanel.querySelector('input');
const searchBack = document.querySelector('.search-back');
const searchFilterPanel = document.querySelector('.search-filter-panel');
const searchSuggestions = searchLayer.querySelector('.search-suggestions');
const searchKeyboard = document.querySelector('.search-keyboard');
const keyboardRows = searchKeyboard.querySelector('.keyboard-rows');
const keyboardHide = searchKeyboard.querySelector('.keyboard-hide');
const searchResultsPage = document.querySelector('.search-results-page');
const searchResults = searchResultsPage.querySelector('.search-results');
let resultsShown = false;
let searchMorphProgress = 0, searchMorphTarget = 0, searchMorphFrame = 0;
let searchMorphTabs = null, searchMorphDrag = null, suppressSearchMorphClick = false;
let searchMorphBarRect = null;
// Два независимых прогресса: раскрытие бара и появление клавиатуры.
let searchKeyboardOpen = false, searchKeyboardProgress = 0, searchKeyboardTarget = 0;
let keyboardLanguage = 'ru', keyboardSwipe = null, suppressKeyboardClick = false;
const sampleQueries = ['iOS обзор', 'Liquid Glass', 'SwiftUI уроки', 'разработка приложений для iPhone',
  'дизайн мобильных приложений', 'анимации интерфейса', 'настройка iPhone', 'новые функции iOS'];

// ===== 02. ПОИСКОВЫЕ ПОДСКАЗКИ И ВЫДАЧА =====

// Фильтрует локальные запросы и формирует кнопки подсказок; API пока нет.
function renderSuggestions() {
  const query = searchInput.value.trim();
  const matching = sampleQueries.filter(item => item.toLowerCase().includes(query.toLowerCase()));
  const candidates = query
    ? [query, ...matching, query + ' обзор', query + ' для начинающих', query + ' советы', query + ' на практике']
    : sampleQueries;
  const unique = [...new Map(candidates.map(item => [item.toLowerCase(), item])).values()].slice(0, 8);
  searchSuggestions.replaceChildren();
  unique.forEach(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'search-suggestion';
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.2 15.2 5 5"/></svg><span></span>';
    button.querySelector('span').textContent = item;
    button.addEventListener('click', () => submitSearch(item));
    searchSuggestions.appendChild(button);
  });
  searchSuggestions.scrollTop = 0;
}

// Возвращает поиск к списку подсказок и обновляет содержимое.
function showSuggestions() {
  const before = resultsShown && searching ? captureCapsule(searchPanel) : null;
  if (resultsShown && searching) searchKeyboardOpen = true;
  resultsShown = false;
  screen.classList.remove('has-search-results');
  searchBack.inert = true;
  searchFilterPanel.hidden = true;
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  syncSortButton();
  syncSearchSurfaces();
  renderSuggestions();
}

// Формирует тестовые результаты, сворачивает подсказки и открывает страницу выдачи.
function submitSearch(value) {
  const query = value.trim();
  if (!searching || !query) return;
  const before = !resultsShown ? captureCapsule(searchPanel) : null;
  searchInput.value = query;
  searchKeyboardOpen = false;
  searchInput.blur();
  // Тестовые заголовки основаны на запросе; сетевых запросов нет.
  renderSearchVideos(query);
  resultsShown = true;
  screen.classList.add('has-search-results');
  syncSearchSurfaces();
  searchBack.inert = false;
  searchFilterPanel.hidden = true;
  if (before) animateCapsule(searchPanel, before, TOOLBAR_MS, false);
  syncSortButton();
  searchResults.scrollTop = 0;
}

searchInput.addEventListener('input', showSuggestions);
// Повторное касание поля после скрытия клавиатуры возвращает компактный список.
searchInput.addEventListener('focus', reopenSearchKeyboard);
searchInput.addEventListener('click', reopenSearchKeyboard);
searchInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    submitSearch(searchInput.value);
  }
});
// ===== 03. СОСТОЯНИЕ НАВИГАЦИИ И ОБЩИЕ НАСТРОЙКИ ЖЕСТОВ =====

const HOLD_MS = 50; // Задержка активации верхнего слайдера, мс.
const HOLD_TOLERANCE = 10;
const SWIPE_DISTANCE = 35;
let categoryIndex = 0;
let gesture = null;
let notificationsOpen = false;
let searching = false;
let closingNotifications = false;
let closeTimer = null;
const TOOLBAR_MS = 280;
const toolbarAnimations = new Map();
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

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
    search: captureCapsule(searchButton),
    field: captureCapsule(searchPanel),
    resultsBack: searching && resultsShown ? captureCapsule(searchBack) : null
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

let mergeGhost = null;

// Удаляет временную декоративную копию капсулы и её анимации.
function clearMergeGhost() {
  if (!mergeGhost) return;
  mergeGhost.getAnimations().forEach(animation => animation.cancel());
  mergeGhost.remove();
  mergeGhost = null;
}

// Перекрытие двух половин сохраняет общую форму поля при разделении.
// Делит прямоугольник поля на две перекрывающиеся капсулы.
function fieldHalves(field) {
  const overlap = Math.min(field.width * .3, screen.clientWidth * .05715);
  const half = (field.width + overlap) / 2;
  return [
    { ...field, width: half },
    { ...field, left: field.left + field.width - half, width: half }
  ];
}

// Рисует временную вторую половину при объединении двух верхних кнопок.
function animateMergeGhost(source, from, field) {
  if (!source || !from || !field || reduceMotion.matches || !searchPanel.animate) return;
  const ghost = document.createElement('div');
  ghost.className = 'search-merge-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  if (source.firstElementChild) ghost.appendChild(source.firstElementChild.cloneNode(true));
  screen.appendChild(ghost);
  mergeGhost = ghost;
  const origin = screen.getBoundingClientRect().left;
  const target = fieldHalves(field)[1];
  const frame = (state, opacity, offset) => ({
    left: (state.left - origin) + 'px',
    width: state.width + 'px',
    backgroundColor: state.backgroundColor,
    boxShadow: state.boxShadow,
    opacity, offset
  });
  const timing = { duration: TOOLBAR_MS, easing: 'cubic-bezier(.4, 0, .2, 1)' };
  const shell = ghost.animate([
    frame(from, 1, 0),
    frame(target, 1, .7),
    frame(target, 0, 1)
  ], timing);
  if (ghost.firstElementChild) {
    ghost.firstElementChild.animate([{ opacity: 1 }, { opacity: 0 }], { duration: TOOLBAR_MS * .55, fill: 'forwards' });
  }
  shell.onfinish = () => {
    if (mergeGhost === ghost) mergeGhost = null;
    ghost.remove();
  };
}

// Объединяет верхние кнопки в поле поиска или разделяет поле обратно.
function animateSearchTransition(before, opening) {
  clearMergeGhost();
  if (opening) {
    const left = before.category || before.back;
    const right = before.bell || before.heading;
    const field = captureCapsule(searchPanel);
    animateCapsule(searchPanel, left || right);
    if (left && right) {
      animateMergeGhost(notificationsOpen ? notificationsHeading : notificationButton, right, field);
    }
  } else if (before.field) {
    const leftElement = notificationsOpen ? notificationsBack : picker;
    const rightElement = notificationsOpen ? notificationsHeading : notificationButton;
    const leftVisible = captureCapsule(leftElement);
    const [left, right] = fieldHalves(before.field);
    if (leftVisible) animateCapsule(leftElement, before.resultsBack || left);
    animateCapsule(rightElement, before.resultsBack ? before.field : (leftVisible ? right : before.field));
  }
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

// Подвод капсулы начинается после распознавания удержания, а не при коротком тапе.
const INDICATOR_PICKUP_MS = 160;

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
  return indicatorDragGeometry(rects, startCenter + pointerX - state.indicatorStartX +
    state.indicatorPickupOffset * state.indicatorPickupProgress);
}

// Начинает захват с видимого положения капсулы. Для кнопки раскрытия
// категорий подвод не нужен: она находится вне списка разделов.
function beginIndicatorPickup(buttons, container, indicator, state, index, paint, approach = true) {
  const button = buttons[index].getBoundingClientRect();
  const visible = indicator.getBoundingClientRect();
  const center = visible.width ? visible.left + visible.width / 2 : button.left + button.width / 2;
  state.indicatorStartIndex = index;
  state.indicatorStartFraction = button.width ? (center - button.left) / button.width : .5;
  state.indicatorStartX = state.currentX;
  state.indicatorPickupOffset = approach ? indicatorPickupOffset(center, visible.width || button.width, state.currentX) : 0;
  state.indicatorPickupProgress = state.indicatorPickupOffset && !reduceMotion.matches ? 0 : 1;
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

options.addEventListener('scroll', refreshCategoryIndicator, { passive: true });
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(refreshCategoryIndicator).observe(options);
} else {
  window.addEventListener('resize', refreshCategoryIndicator);
}

// Раскрывает и сворачивает меню категорий, обновляет доступность.
function setExpanded(expanded, animate = true) {
  const changed = expanded === options.hidden;
  const before = changed && animate ? captureCapsule(picker) : null;
  highlightCategory(-1);
  picker.classList.toggle('is-expanded', expanded);
  trigger.setAttribute('aria-expanded', String(expanded));
  trigger.setAttribute('aria-label', expanded ? 'Свернуть разделы' : 'Разделы: ' + categoryButtons[categoryIndex].textContent);
  options.hidden = !expanded;
  if (expanded) {
    syncCategoryIndicator();
  }
  if (before) animateCapsule(picker, before, 180, false);
}

// Выбирает категорию и заново наполняет главную ленту.
function selectCategory(index) {
  cancelCategorySwipe();
  const before = captureCapsule(picker);
  const next = Math.max(0, Math.min(categoryButtons.length - 1, index));
  if (next !== categoryIndex) {
    categoryIndex = next;
    categoryButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === next)));
    trigger.querySelector('span').textContent = categoryButtons[next].textContent;
    feed.replaceChildren();
    nextVideoNumber = 1;
    appendVideos(6);
    feed.scrollTop = 0;
    resetFeedNavigation();
  }
  setExpanded(false, false);
  if (before) animateCapsule(picker, before, 180, false);
}

categoryButtons.forEach((button, index) => {
  button.addEventListener('click', () => {
    selectCategory(index);
    trigger.focus({ preventScroll: true });
  });
});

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

// ===== 06. ПРЕОБРАЗОВАНИЕ НИЖНЕГО БАРА В ПОДСКАЗКИ =====

const SEARCH_MORPH_MS = 280;
// Чистый расчёт прямоугольника, скругления и прозрачности поисковой поверхности.
function searchMorphGeometry(w, h, bar, progress, keyboardProgress = 0) {
  const p = Math.max(0, Math.min(1, progress));
  const k = Math.max(0, Math.min(1, keyboardProgress));
  const mix = (a, b) => a + (b - a) * p;
  const top = w * 59 / 420 + 4 + w * .1143 + 20;
  const inset = w * .025;
  const radius = w * .055;
  const keyboardHeight = h * .34;
  const bottomGap = h * 20 / 910 + 4;
  const gapAboveKeyboard = w * .02;
  // Нижняя граница панели следует за верхней границей выезжающей клавиатуры.
  // При скрытой клавиатуре остаётся отступ от края экрана.
  const bottom = mix(bar.y + bar.height, h - bottomGap) -
    (keyboardHeight + gapAboveKeyboard - bottomGap) * k;
  const y = mix(bar.y, top) - (keyboardHeight + gapAboveKeyboard - bottomGap) * Math.max(0, k - p);
  return { x: mix(bar.x, inset), y, width: mix(bar.width, w - 2 * inset),
    height: Math.max(0, bottom - y), topRadius: mix(bar.height / 2, radius),
    bottomRadius: mix(bar.height / 2, radius),
    contentOpacity: Math.max(0, Math.min(1, (p - .16) / .68)),
    tabsOpacity: Math.max(0, 1 - p * 3.5), keyboardProgress: k };
}

// Измеряет общий бар относительно экрана; используется обоими морфингами.
function measureBottomBar() {
  const rect = screen.getBoundingClientRect();
  const nav = bottomNavigation.querySelector('.tab-bar').getBoundingClientRect();
  return { x: nav.left - rect.left, y: nav.top - rect.top, width: nav.width, height: nav.height };
}

// Применяет рассчитанную геометрию к подсказкам и декоративной копии вкладок.
function paintSearchMorph(progress, keyboardProgress = searchKeyboardProgress) {
  searchMorphProgress = Math.max(0, Math.min(1, progress));
  searchKeyboardProgress = Math.max(0, Math.min(1, keyboardProgress));
  const bar = searchMorphBarRect ??= measureBottomBar();
  const r = searchMorphGeometry(screen.clientWidth, screen.clientHeight, bar,
    searchMorphProgress, searchKeyboardProgress);
  // Оба элемента отрисовываются в одном кадре, поэтому не пересекаются.
  screen.classList.toggle('is-search-keyboard-visible', searchKeyboardProgress > 0);
  searchKeyboard.style.transform = 'translateY(' + ((1 - searchKeyboardProgress) * 100) + '%)';
  searchKeyboard.inert = !searchKeyboardOpen || !searching || resultsShown;
  searchKeyboard.setAttribute('aria-hidden', String(searchKeyboard.inert));
  if (!searchMorphTabs) {
    searchMorphTabs = bottomNavigation.querySelector('.tab-bar').cloneNode(true);
    searchMorphTabs.classList.add('search-morph-tabs');
    searchMorphTabs.inert = true;
    searchMorphTabs.setAttribute('aria-hidden', 'true');
    searchLayer.appendChild(searchMorphTabs);
  }
  screen.classList.add('is-search-bar-morph');
  Object.assign(searchLayer.style, {
    left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px',
    borderRadius: r.topRadius + 'px ' + r.topRadius + 'px ' + r.bottomRadius + 'px ' + r.bottomRadius + 'px',
    boxShadow: '0 4px 16px rgba(0,0,0,' + (.12) + ')'
  });
  searchLayer.style.setProperty('--search-morph-content-opacity', String(r.contentOpacity));
  Object.assign(searchMorphTabs.style, { height: bar.height + 'px', opacity: String(r.tabsOpacity) });
}

// Завершает переход, удаляет временную копию и возвращает доступность навигации.
function finishSearchMorph(target, keyboardTarget = searchKeyboardTarget) {
  searchMorphFrame = 0;
  searchMorphProgress = target;
  searchKeyboardProgress = keyboardTarget;
  if (!keyboardTarget) {
    screen.classList.remove('is-search-keyboard-visible');
    searchKeyboard.style.transform = '';
    searchKeyboard.inert = true;
    searchKeyboard.setAttribute('aria-hidden', 'true');
  }
  if (!target) {
    searchKeyboardProgress = 0;
    searchKeyboardTarget = 0;
    screen.classList.remove('is-search-keyboard-visible');
    searchKeyboard.style.transform = '';
    searchKeyboard.inert = true;
    searchKeyboard.setAttribute('aria-hidden', 'true');
    screen.classList.remove('is-search-bar-morph');
    searchMorphTabs?.remove();
    searchMorphTabs = null;
    searchMorphBarRect = null;
    searchLayer.style.cssText = '';
  }
  bottomNavigation.inert = notificationsOpen || closingNotifications ||
    (searching && !resultsShown);
}

// Освобождает захваченный указатель и очищает состояние свайпа.
function releaseSearchMorphDrag() {
  if (!searchMorphDrag) return;
  const id = searchMorphDrag.id;
  searchMorphDrag = null;
  if (searchLayer.hasPointerCapture(id)) searchLayer.releasePointerCapture(id);
}

// Продолжает анимацию от текущего прогресса до нужного состояния.
function animateSearchMorph(target, force = false) {
  const keyboardTarget = target && searchKeyboardOpen ? 1 : 0;
  if (!force && target === searchMorphTarget && keyboardTarget === searchKeyboardTarget &&
      (searchMorphFrame || (searchMorphProgress === target && searchKeyboardProgress === keyboardTarget))) return;
  releaseSearchMorphDrag();
  cancelAnimationFrame(searchMorphFrame);
  searchMorphFrame = 0;
  searchMorphTarget = target;
  searchKeyboardTarget = keyboardTarget;
  const from = searchMorphProgress, keyboardFrom = searchKeyboardProgress;
  const distance = Math.max(Math.abs(target - from), Math.abs(keyboardTarget - keyboardFrom));
  if (reduceMotion.matches || distance < .001) {
    if (target) paintSearchMorph(target, keyboardTarget);
    finishSearchMorph(target, keyboardTarget);
    return;
  }
  bottomNavigation.inert = true;
  paintSearchMorph(from, keyboardFrom);
  const start = performance.now(), duration = Math.max(80, SEARCH_MORPH_MS * distance);
  function step(now) {
    const t = Math.max(0, Math.min(1, (now - start) / duration));
    const p = watchEase(t);
    paintSearchMorph(from + (target - from) * p, keyboardFrom + (keyboardTarget - keyboardFrom) * p);
    if (t < 1) searchMorphFrame = requestAnimationFrame(step);
    else finishSearchMorph(target, keyboardTarget);
  }
  searchMorphFrame = requestAnimationFrame(step);
}

// Клавиатура скрывается, но запрос и список подсказок остаются на месте.
function hideSearchKeyboard() {
  if (!searching || resultsShown || !searchKeyboardOpen) return;
  searchKeyboardOpen = false;
  searchInput.blur();
  animateSearchMorph(1, true);
}

// Нажатие поля ввода снова раскрывает клавиатуру и уменьшает панель.
function reopenSearchKeyboard() {
  if (!searching || searchKeyboardOpen) return;
  searchKeyboardOpen = true;
  if (resultsShown) showSuggestions();
  else animateSearchMorph(1, true);
}

// Клавиатура прототипа: русская и английская раскладки; физическая
// клавиатура компьютера также работает через обычное поле input.
function renderSearchKeyboard() {
  const rows = keyboardLanguage === 'ru'
    ? ['йцукенгшщзх', 'фывапролджэ', 'ячсмитьбю']
    : ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
  keyboardRows.replaceChildren();
  function addRow(keys) {
    const row = document.createElement('div');
    row.className = 'keyboard-row';
    keys.forEach(([key, label, special]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'keyboard-key' + (special ? ' is-special' : '');
      button.dataset.key = key;
      button.textContent = label;
      if (key === 'backspace') button.setAttribute('aria-label', 'Удалить символ');
      if (key === 'space') button.setAttribute('aria-label', 'Пробел');
      row.appendChild(button);
    });
    keyboardRows.appendChild(row);
  }
  rows.forEach((letters, index) => {
    const keys = Array.from(letters, letter => [letter, letter, false]);
    if (index === rows.length - 1) keys.push(['backspace', '⌫', true]);
    addRow(keys);
  });
  addRow([['language', keyboardLanguage === 'ru' ? 'EN' : 'РУ', true],
    ['space', 'Пробел', false], ['submit', 'Поиск', true]]);
}

// Сохраняем фокус и позицию курсора при касании виртуальных клавиш.
searchKeyboard.addEventListener('pointerdown', event => {
  if (event.target.closest('button')) event.preventDefault();
  suppressKeyboardClick = false;
  keyboardSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
searchKeyboard.addEventListener('pointermove', event => {
  if (!keyboardSwipe || keyboardSwipe.id !== event.pointerId) return;
  const dy = event.clientY - keyboardSwipe.y;
  if (dy > 12 && dy > Math.abs(event.clientX - keyboardSwipe.x)) {
    suppressKeyboardClick = true;
    if (!searchKeyboard.hasPointerCapture(event.pointerId)) searchKeyboard.setPointerCapture(event.pointerId);
  }
});
searchKeyboard.addEventListener('pointerup', event => {
  if (!keyboardSwipe || keyboardSwipe.id !== event.pointerId) return;
  const dy = event.clientY - keyboardSwipe.y;
  keyboardSwipe = null;
  if (dy >= screen.clientHeight * .06 && suppressKeyboardClick) hideSearchKeyboard();
});
searchKeyboard.addEventListener('pointercancel', () => { keyboardSwipe = null; });
searchKeyboard.addEventListener('lostpointercapture', () => { keyboardSwipe = null; });
searchKeyboard.addEventListener('click', event => {
  if (suppressKeyboardClick && event.detail !== 0) {
    suppressKeyboardClick = false;
    event.preventDefault();
    return;
  }
  if (!searchKeyboardOpen || !searching || resultsShown) return;
  if (event.target.closest('.keyboard-hide')) { hideSearchKeyboard(); return; }
  const key = event.target.closest('[data-key]')?.dataset.key;
  if (!key) return;
  if (key === 'language') {
    keyboardLanguage = keyboardLanguage === 'ru' ? 'en' : 'ru';
    renderSearchKeyboard();
    return;
  }
  if (key === 'submit') { submitSearch(searchInput.value); return; }
  searchInput.focus({ preventScroll: true });
  const start = searchInput.selectionStart ?? searchInput.value.length;
  const end = searchInput.selectionEnd ?? start;
  if (key === 'backspace') {
    searchInput.setRangeText('', start === end ? Math.max(0, start - 1) : start, end, 'end');
  } else {
    searchInput.setRangeText(key === 'space' ? ' ' : key, start, end, 'end');
  }
  showSuggestions();
});
renderSearchKeyboard();

// Свайп вниз с верхней позиции списка сворачивает поверхность; остальные жесты прокручивают список.
searchLayer.addEventListener('pointerdown', event => {
  if (!searching || resultsShown || searchMorphFrame || searchMorphDrag ||
      !event.isPrimary || event.button !== 0) return;
  suppressSearchMorphClick = false;
  searchMorphDrag = { id: event.pointerId, x: event.clientX, y: event.clientY,
    scroll: searchSuggestions.scrollTop, mode: '', start: performance.now(),
    keyboardStart: searchKeyboardProgress };
});
searchLayer.addEventListener('pointermove', event => {
  const state = searchMorphDrag;
  if (!state || state.id !== event.pointerId) return;
  const dx = event.clientX - state.x, dy = event.clientY - state.y;
  if (!state.mode) {
    if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) { releaseSearchMorphDrag(); return; }
    if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx)) return;
    state.mode = dy > 0 && state.scroll <= 1 ? 'dismiss' : 'scroll';
    suppressSearchMorphClick = true;
    searchLayer.setPointerCapture(event.pointerId);
  }
  if (event.cancelable) event.preventDefault();
  if (state.mode === 'scroll') {
    searchSuggestions.scrollTop = state.scroll - dy;
    return;
  }
  const bar = searchMorphBarRect ??= measureBottomBar();
  const full = searchMorphGeometry(screen.clientWidth, screen.clientHeight, bar, 1, state.keyboardStart);
  const progress = Math.max(0, 1 - Math.max(0, dy) / Math.max(1, bar.y - full.y));
  paintSearchMorph(progress, state.keyboardStart * progress);
});
searchLayer.addEventListener('pointerup', event => {
  const state = searchMorphDrag;
  if (!state || state.id !== event.pointerId) return;
  const dy = event.clientY - state.y;
  const dismiss = state.mode === 'dismiss';
  const complete = dismiss && (dy >= screen.clientHeight * .2 ||
    (dy >= 40 && dy / Math.max(1, performance.now() - state.start) >= .55));
  releaseSearchMorphDrag();
  if (complete) setSearching(false);
  else if (dismiss) animateSearchMorph(1, true);
});
// При отмене смахивания возвращает окно в раскрытое состояние.
function cancelSearchMorphDrag() {
  if (!searchMorphDrag) return;
  const dismiss = searchMorphDrag.mode === 'dismiss';
  releaseSearchMorphDrag();
  if (dismiss && searching && !resultsShown) animateSearchMorph(1, true);
}
searchLayer.addEventListener('pointercancel', cancelSearchMorphDrag);
searchLayer.addEventListener('lostpointercapture', cancelSearchMorphDrag);
searchLayer.addEventListener('pointerleave', () => {
  if (searchMorphDrag && !searchMorphDrag.mode) releaseSearchMorphDrag();
});
searchLayer.addEventListener('click', event => {
  if (suppressSearchMorphClick && event.detail !== 0) {
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressSearchMorphClick = false;
  }
}, true);
window.addEventListener('blur', cancelSearchMorphDrag);
window.addEventListener('resize', () => {
  searchMorphBarRect = null;
  if (screen.classList.contains('is-search-bar-morph')) paintSearchMorph(searchMorphProgress);
});

// ===== 07. СОСТОЯНИЯ СТРАНИЦ, ПОИСК И УВЕДОМЛЕНИЯ =====

// Синхронизирует видимость, inert и состояние морфинга подсказок и результатов.
function syncSearchSurfaces() {
  const suggestionsOpen = searching && !resultsShown;
  const pageOpen = searching && resultsShown;
  searchLayer.inert = !suggestionsOpen;
  searchLayer.setAttribute('aria-hidden', String(!suggestionsOpen));
  searchResultsPage.inert = !pageOpen;
  searchResultsPage.setAttribute('aria-hidden', String(!pageOpen));
  if (!pageOpen && searching) cancelTabGesture();
  bottomNavigation.inert = notificationsOpen || closingNotifications || suggestionsOpen || Boolean(searchMorphFrame);
  animateSearchMorph(suggestionsOpen ? 1 : 0);
}

// Обновляет CSS-классы экрана и блокирует фоновые интерактивные области.
function syncPages() {
  const covered = notificationsOpen || searching || closingNotifications;
  if (covered) {
    cancelTabGesture();
    cancelCategorySwipe();
  }
  screen.classList.toggle('has-overlay', covered);
  screen.classList.toggle('is-searching', searching);
  screen.classList.toggle('is-notifying', notificationsOpen);
  searchPanel.hidden = !searching;
  searchBack.inert = !searching || !resultsShown;
  if (!searching) searchFilterPanel.hidden = true;
  syncSearchSurfaces();
  [feed, sectionPanel, picker].forEach((element) => {
    element.inert = covered;
  });
  // Верхние кнопки независимы от сдвига страницы.
  notificationsBack.hidden = !notificationsOpen || searching;
  notificationsHeading.hidden = !notificationsOpen || searching;
  searchButton.inert = closingNotifications;
  notificationsLayer.inert = !notificationsOpen || searching;
  notificationsLayer.setAttribute('aria-hidden', String(!notificationsOpen || searching));
  notificationButton.inert = covered;
  notificationButton.setAttribute('aria-expanded', String(notificationsOpen));
  searchButton.setAttribute('aria-expanded', String(searching));
  syncSortButton();
}

// Включает или выключает поиск и запускает переход верхних капсул.
function setSearching(active) {
  if (closingNotifications || searching === active) return;
  const before = captureToolbar();
  cancelGesture();
  setExpanded(false, false);
  clearSearchBackGesture();
  searching = active;
  searchKeyboardOpen = active;
  if (active) showSuggestions();
  syncPages();
  animateSearchTransition(before, active);
  if (active) {
    searchInput.focus({ preventScroll: true });
  } else {
    searchInput.value = '';
    searchButton.focus({ preventScroll: true });
  }
}

// Управляет открытием, закрытием и завершением перехода уведомлений.
function setNotifications(open) {
  if (searching || closingNotifications || notificationsOpen === open) return;
  clearMergeGhost();
  const before = captureToolbar();
  cancelGesture();
  setExpanded(false, false);
  notificationsOpen = open;
  if (!open) {
    closingNotifications = true;
    syncPages();
    animateToolbar(before);
    const finish = () => {
      if (!closingNotifications) return;
      clearTimeout(closeTimer);
      closingNotifications = false;
      syncPages();
      notificationButton.focus({ preventScroll: true });
    };
    closeTimer = setTimeout(finish, 300);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
  } else {
    syncPages();
    animateToolbar(before);
    notificationsBack.focus({ preventScroll: true });
  }
}

// Назначает правой верхней кнопке соответствующую роль и ARIA-атрибуты.
function syncSortButton() {
  const sorting = notificationsOpen && !searching;
  const filtering = searching && resultsShown;
  screen.classList.toggle('sort-oldest', !newestFirst);
  if (filtering) {
    searchButton.setAttribute('aria-label', 'Фильтры');
    searchButton.setAttribute('aria-controls', 'search-filter-panel');
    searchButton.setAttribute('aria-expanded', String(!searchFilterPanel.hidden));
    searchButton.removeAttribute('title');
    return;
  }
  searchButton.setAttribute('aria-label', sorting
    ? (newestFirst ? 'Сортировка: сначала новые. Показать старые первыми' : 'Сортировка: сначала старые. Показать новые первыми')
    : (searching ? 'Отменить поиск' : 'Поиск'));
  searchButton.setAttribute('aria-controls', sorting ? 'notifications-list' : 'search-layer search-panel');
  if (sorting) {
    searchButton.removeAttribute('aria-expanded');
    searchButton.title = newestFirst ? 'Сначала новые' : 'Сначала старые';
  } else {
    searchButton.setAttribute('aria-expanded', String(searching));
    searchButton.removeAttribute('title');
  }
}

// Меняет порядок локальных уведомлений и прокручивает список вверх.
function toggleNotificationSort() {
  if (!notificationsOpen || searching || closingNotifications) return;
  newestFirst = !newestFirst;
  const cards = Array.from(notificationsList.children);
  cards.sort((a, b) => newestFirst
    ? Number(b.dataset.order) - Number(a.dataset.order)
    : Number(a.dataset.order) - Number(b.dataset.order));
  notificationsList.append(...cards);
  notificationsList.scrollTop = 0;
  syncSortButton();
}

searchButton.addEventListener('click', () => {
  if (notificationsOpen && !searching) toggleNotificationSort();
  else if (searching && resultsShown) {
    searchFilterPanel.hidden = !searchFilterPanel.hidden;
    syncSortButton();
  } else setSearching(!searching);
});
searchBack.addEventListener('click', () => {
  if (!searching || !resultsShown) return;
  setSearching(false);
});
document.addEventListener('pointerdown', event => {
  if (!searchFilterPanel.hidden && !searchFilterPanel.contains(event.target) &&
      !searchButton.contains(event.target)) {
    searchFilterPanel.hidden = true;
    syncSortButton();
  }
});
notificationButton.addEventListener('click', () => setNotifications(true));
notificationsBack.addEventListener('click', () => setNotifications(false));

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
        // После раскрытия захватываем текущую категорию без подвода к кнопке меню.
        beginIndicatorPickup(categoryButtons, options, categorySelection, state,
          categoryIndex, followCategoryPointer, false);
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
let suppressCategoryOptionClick = false;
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
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (videoOpen || videoClosing)) {
    event.preventDefault();
    if (videoOpen) closeVideo();
    return;
  }
  if (event.key === 'Escape' && !videoPip.hidden &&
      videoPip.contains(document.activeElement)) {
    event.preventDefault();
    videoPip.querySelector('.video-pip-close').click();
    return;
  }
  if (event.key === 'Escape' && (searching || notificationsOpen)) {
    event.preventDefault();
    if (searching && !searchFilterPanel.hidden) {
      searchFilterPanel.hidden = true;
      syncSortButton();
      searchButton.focus({ preventScroll: true });
    } else if (searching) setSearching(false);
    else setNotifications(false);
    return;
  }
  if (event.key === 'Escape' && !options.hidden) {
    cancelGesture();
    setExpanded(false);
    trigger.focus({ preventScroll: true });
  }
});

// ===== 08. НИЖНЯЯ НАВИГАЦИЯ: НАЖАТИЕ И УДЕРЖАНИЕ =====

// Переключает корневой раздел и закрывает поиск при выборе вкладки.
function activateTab(button, toggleCurrent = true) {
  if (!button || notificationsOpen || closingNotifications || (searching && !resultsShown)) return;
  // Выбор корневой вкладки закрывает поиск.
  if (searching) setSearching(false);
  cancelCategorySwipe();
  const isHome = button.dataset.tab === 'home';
  const isShorts = button.dataset.tab === 'shorts';
  // Повторное нажатие на текущую кнопку раскрывает/сворачивает навигацию,
  // но удержание на той же вкладке не закрывает только что раскрытый бар.
  if (isShorts && screen.classList.contains('is-shorts')) {
    if (toggleCurrent) setShortsNavigation(!screen.classList.contains('is-shorts-nav-open'));
    return;
  }

  // При явной смене раздела начинаем с полной навигации.
  resetFeedNavigation();
  tabButtons.forEach((tab) => tab.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');

  cancelGesture();
  setExpanded(false);
  picker.hidden = !isHome;
  feed.hidden = !isHome;
  sectionPanel.hidden = isHome || isShorts;
  setShortsMode(isShorts);
  if (!isHome && !isShorts) {
    sectionTitle.textContent = button.getAttribute('aria-label') || button.textContent.trim();
  }
  syncTabIndicator();
}

const tabBar = bottomNavigation.querySelector('.tab-bar');
const tabSelection = tabBar.querySelector('.tab-selection');
const TAB_HOLD_MS = HOLD_MS; // Визуальная активация слайдера через 50 мс.
const TAB_TAP_MAX_MS = 180; // Неподвижный короткий тап, даже если подвод уже начался.
let tabGesture = null;

// Задаёт ширину и позицию нижнего индикатора.
function positionTabIndicator(left, width) {
  tabSelection.style.width = width + 'px';
  tabSelection.style.transform = 'translateX(' + left + 'px)';
}

// Совмещает капсулу выбора с активной вкладкой.
function syncTabIndicator() {
  const selected = tabBar.querySelector('[aria-current="page"]');
  if (!selected) return;
  const barRect = tabBar.getBoundingClientRect();
  const rect = selected.getBoundingClientRect();
  positionTabIndicator(rect.left - barRect.left, rect.width);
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

tabBar.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0 || tabGesture ||
      notificationsOpen || closingNotifications || (searching && !resultsShown)) return;
  const target = tabAt(event.clientX, event.clientY);
  if (!target) return;
  const state = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    currentX: event.clientX,
    currentY: event.clientY,
    initial: target,
    fromShortsCircle: screen.classList.contains('is-shorts') && !screen.classList.contains('is-shorts-nav-open'),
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
    if (Math.hypot(event.clientX - state.x, event.clientY - state.y) > HOLD_TOLERANCE) state.dragged = true;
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
    target.focus({ preventScroll: true });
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
// Пересчитывает индикатор при изменении размеров экрана.
function resizeTabIndicator() {
  // При изменении размеров бара индикатор повторяет фактическую геометрию
  // каждый кадр, без дополнительного запаздывающего CSS-перехода.
  const resizing = bottomNavigation.getAnimations().some(a =>
    a.playState === 'running' && ['width','height','left'].includes(a.transitionProperty));
  bottomNavigation.classList.toggle('is-nav-resizing', resizing);
  if (tabGesture?.holding) followTabPointer(tabGesture, tabGesture.currentX);
  else syncTabIndicator();
}
bottomNavigation.addEventListener('transitionend', event => {
  if (event.target === bottomNavigation && ['width','height','left'].includes(event.propertyName)) resizeTabIndicator();
});
bottomNavigation.addEventListener('transitioncancel', event => {
  if (event.target === bottomNavigation && ['width','height','left'].includes(event.propertyName)) resizeTabIndicator();
});
if (typeof ResizeObserver !== 'undefined') {
  const tabResizeObserver = new ResizeObserver(resizeTabIndicator);
  tabResizeObserver.observe(tabBar);
} else {
  window.addEventListener('resize', resizeTabIndicator);
}

// Жест возврата в левой безопасной зоне результатов поиска.
// ===== 09. ИЕРАРХИЧЕСКИЙ ВОЗВРАТ ИЗ РЕЗУЛЬТАТОВ ПОИСКА =====

const searchBackEdge = screen.querySelector('.touch-shield--left');
let searchBackGesture = null;

// Сбрасывает интерактивный горизонтальный возврат из результатов.
function clearSearchBackGesture() {
  if (!searchBackGesture) return;
  const id = searchBackGesture.id;
  searchBackGesture = null;
  screen.classList.remove('is-search-back-dragging');
  screen.style.removeProperty('--search-back-drag-x');
  if (searchBackEdge.hasPointerCapture(id)) searchBackEdge.releasePointerCapture(id);
}

searchBackEdge.addEventListener('pointerdown', event => {
  if (!searching || !resultsShown || !searchFilterPanel.hidden ||
      searchBackGesture || !event.isPrimary || event.button !== 0) return;
  // Жест доступен после завершения иерархического перехода.
  if (searchResultsPage.getAnimations().some(animation => animation.playState === 'running')) return;
  searchBackGesture = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
  searchBackEdge.setPointerCapture(event.pointerId);
});

searchBackEdge.addEventListener('pointermove', event => {
  const state = searchBackGesture;
  if (!state || state.id !== event.pointerId) return;
  const dx = event.clientX - state.x;
  const dy = event.clientY - state.y;
  if (!state.dragging) {
    if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
      clearSearchBackGesture();
      return;
    }
    if (dx < 8 || dx < Math.abs(dy)) return;
    state.dragging = true;
    screen.classList.add('is-search-back-dragging');
  }
  screen.style.setProperty('--search-back-drag-x', Math.max(0, Math.min(screen.clientWidth, dx)) + 'px');
});

searchBackEdge.addEventListener('pointerup', event => {
  const state = searchBackGesture;
  if (!state || state.id !== event.pointerId) return;
  const complete = state.dragging && event.clientX - state.x >= screen.clientWidth * .35;
  if (complete) setSearching(false);
  else clearSearchBackGesture();
});

searchBackEdge.addEventListener('pointercancel', clearSearchBackGesture);
searchBackEdge.addEventListener('lostpointercapture', clearSearchBackGesture);
window.addEventListener('blur', clearSearchBackGesture);

// Блокируем колёсико мыши в тех же зонах, что и касания.
document.querySelectorAll('.touch-shield').forEach((shield) => {
  shield.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
});

// Исходная страница и её прокрутка сохраняются при открытии видео.
// ===== 10. СОСТОЯНИЯ ВИДЕО И PIP =====

const videoModal = document.querySelector('.video-modal');
const videoPlayer = videoModal.querySelector('.video-player');
const videoPreview = videoModal.querySelector('.video-player-preview');
const videoDetails = videoModal.querySelector('.video-modal-content');
const videoPip = document.querySelector('.video-pip');
const videoPipExpand = videoPip.querySelector('.video-pip-expand');
const VIDEO_PUSH_MS = 320;
const VIDEO_ASCENT_MIN_MS = 180;
const VIDEO_ASCENT_EXTRA_MS = 140;
const VIDEO_PIP_MS = 280;
let videoOpen = false, videoClosing = false, videoOpening = false;
let videoOrigin = null, videoUnderlying = [];
let videoFrame = 0, videoMotionRunning = false, videoCloseRequested = false;
let watchMode = '', watchProgress = 1;
let pipPosition = null, pipDrag = null, suppressPipClick = false;
let watchOpeningSource = null, watchSourceVisibility = '', watchOpeningGeometry = null;
let watchMorphTabs = null;
let pipSurface = null, pipCurrentRect = null, watchBarProfile = null;
let videoDrag = null, pipFlightOffset = { x: 0, y: 0 };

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
  videoUnderlying = Array.from(screen.children)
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
  const buttons = searching ? [searchBack, searchPanel, searchButton] :
    [picker, notificationButton, searchButton];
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
    watchMorphTabs = bottomNavigation.querySelector('.tab-bar').cloneNode(true);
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
  cancelCategorySwipe();
  videoPip.hidden = true;
  resetWatchVisuals();
  watchBarProfile = null;
  cancelGesture();
  cancelTabGesture();
  clearSearchBackGesture();
  setExpanded(false, false);
  if (searching) {
    searchFilterPanel.hidden = true;
    syncSortButton();
  }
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

window.addEventListener('resize', () => {
  layoutVideoPip();
  if (watchMode === 'detach' && watchOpeningSource) {
    measureWatchDetach();
    paintWatchDetach(watchProgress);
  } else if (watchMode === 'push') paintWatchPush(watchProgress);
  else if (watchMode === 'pip') { measurePipSurface(); paintWatchPip(watchProgress); }
});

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
  cancelCategorySwipe();
  cancelGesture();
  cancelTabGesture();
  clearSearchBackGesture();
  if (searching) {
    searchFilterPanel.hidden = true;
    syncSortButton();
  }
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
// Завершает перетаскивание и привязывает PiP к ближайшему углу.
function finishPipDrag(event) {
  if (!pipDrag || (event && event.pointerId !== pipDrag.id)) return;
  const state = pipDrag;
  pipDrag = null;
  suppressPipClick = state.moved;
  if (state.moved || event?.type === 'pointercancel' || !event) snapVideoPipToCorner();
  if (videoPipExpand.hasPointerCapture(state.id)) videoPipExpand.releasePointerCapture(state.id);
}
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
  } else searchButton.focus({ preventScroll: true });
});

// ===== 19. ОБЩИЙ КОНСТРУКТОР КАРТОЧЕК И ЛОКАЛЬНЫЕ ДАННЫЕ =====

// Добавляет открытие видео мышью, касанием и клавиатурой.
function bindVideoCard(card, getVideo) {
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.addEventListener('click', () => openVideo(getVideo(), card));
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openVideo(getVideo(), card);
    }
  });
}

// Вымышленные метаданные для четырёх категорий.
const homeVideoSamples = [
  { label: 'iOS', title: 'Обзор iOS: что нового в интерфейсе', channel: 'Tech Review', initials: 'TR', views: '124 тыс.', age: '2 дня назад', duration: '12:48', category: 0, palette: 0 },
  { label: 'Liquid Glass', title: 'Как устроен Liquid Glass', channel: 'Design Notes', initials: 'DN', views: '86 тыс.', age: '4 дня назад', duration: '18:24', category: 0, palette: 1 },
  { label: 'Музыкальная сессия', title: 'Музыка для спокойного вечера', channel: 'Music Lab', initials: 'ML', views: '53 тыс.', age: '1 день назад', duration: '48:36', category: 1, palette: 2 },
  { label: 'Игровой обзор', title: 'Что интересного в мире игр', channel: 'Game Space', initials: 'GS', views: '42 тыс.', age: '5 часов назад', duration: '22:15', category: 2, palette: 3 },
  { label: 'Новости технологий', title: 'Главные события недели в мире технологий', channel: 'Tech Review', initials: 'TR', views: '98 тыс.', age: '3 часа назад', duration: '10:32', category: 3, palette: 0 },
  { label: 'SwiftUI', title: 'Создаём интерфейс приложения для iPhone', channel: 'Code Lab', initials: 'CL', views: '17 тыс.', age: 'неделю назад', duration: '24:16', category: 0, palette: 1 },
  { label: 'Live Session', title: 'Новая студийная запись', channel: 'Music Lab', initials: 'ML', views: '28 тыс.', age: '2 дня назад', duration: '36:08', category: 1, palette: 3 },
  { label: 'Геймплей', title: 'Первое знакомство с новой игрой', channel: 'Game Space', initials: 'GS', views: '63 тыс.', age: 'вчера', duration: '32:10', category: 2, palette: 2 },
  { label: 'Дайджест', title: 'Самое важное за сегодня', channel: 'News Desk', initials: 'ND', views: '75 тыс.', age: '1 час назад', duration: '08:42', category: 3, palette: 1 }
];

const homePalettes = [
  ['#dceeff', '#a9cee9', '#254f75'],
  ['#e8e2f7', '#c9c4ec', '#51426e'],
  ['#dceee5', '#a9cfbd', '#285e4a'],
  ['#f3e6d7', '#e2c4a5', '#704e35']
];

// Общий конструктор обеспечивает одинаковый вид карточек.
// Общий конструктор превью, заголовка, канала и метаданных.
function createVideoCard(video) {
  const card = document.createElement('article');
  card.className = 'video-card';
  const colors = homePalettes[video.palette];
  card.style.setProperty('--preview-bg', colors[0]);
  card.style.setProperty('--preview-end', colors[1]);
  card.style.setProperty('--preview-ink', colors[2]);
  card.innerHTML = '<div class="home-thumbnail" aria-hidden="true"><div class="home-thumbnail-label"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="4"/><path d="m10 8 6 4-6 4z"/></svg><span></span></div><span class="home-duration"></span></div><div class="home-video-info"><div class="home-avatar" aria-hidden="true"></div><div class="home-video-copy"><h2></h2><p></p></div></div>';
  card.querySelector('.home-thumbnail-label span').textContent = video.label;
  card.querySelector('.home-duration').textContent = video.duration;
  card.querySelector('.home-avatar').textContent = video.initials;
  card.querySelector('h2').textContent = video.title;
  card.querySelector('p').textContent = video.channel + ' · ' + video.views + ' просмотров · ' + video.age;
  card.setAttribute('aria-label', video.title + ', ' + video.duration);
  bindVideoCard(card, () => ({
    title: video.title, channel: video.channel, initials: video.initials,
    meta: video.views + ' просмотров · ' + video.age,
    duration: video.duration, colors, category: video.category
  }));
  return card;
}

const searchVideoSamples = [
  { channel: 'Tech Review', initials: 'TR', views: '124 тыс.', age: '2 дня назад', duration: '12:48', palette: 0 },
  { channel: 'Design Notes', initials: 'DN', views: '86 тыс.', age: '4 дня назад', duration: '18:24', palette: 1 },
  { channel: 'Liquid Studio', initials: 'LS', views: '42 тыс.', age: 'неделю назад', duration: '24:16', palette: 2 },
  { channel: 'Code Lab', initials: 'CL', views: '17 тыс.', age: '2 недели назад', duration: '16:32', palette: 3 },
  { channel: 'Tech Review', initials: 'TR', views: '63 тыс.', age: 'месяц назад', duration: '09:45', palette: 0 },
  { channel: 'Design Notes', initials: 'DN', views: '28 тыс.', age: 'месяц назад', duration: '21:08', palette: 1 },
  { channel: 'Code Lab', initials: 'CL', views: '12 тыс.', age: 'месяц назад', duration: '14:52', palette: 2 },
  { channel: 'Liquid Studio', initials: 'LS', views: '39 тыс.', age: '2 месяца назад', duration: '26:30', palette: 3 }
];

// Создаёт тестовые результаты, используя запрос в заголовках карточек.
function renderSearchVideos(query) {
  const titles = ['Обзор', 'Что нужно знать', 'Подробный разбор', 'Основы', 'Советы', 'На практике', 'Частые вопросы', 'Руководство'];
  const batch = document.createDocumentFragment();
  searchVideoSamples.forEach((sample, index) => {
    const card = createVideoCard({
      ...sample,
      title: query + ' — ' + titles[index],
      label: titles[index]
    });
    batch.appendChild(card);
  });
  searchResults.replaceChildren(batch);
}

// Добавляет следующую порцию роликов выбранной категории.
function appendVideos(count = 3) {
  const samples = categoryIndex === 0 ? homeVideoSamples
    : homeVideoSamples.filter(video => video.category === categoryIndex);
  const batch = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const video = samples[(nextVideoNumber - 1) % samples.length];
    batch.appendChild(createVideoCard(video));
    nextVideoNumber++;
  }
  feed.appendChild(batch);
}

// Интерактивные горизонтальные переходы между категориями.
// ===== 20. ГОРИЗОНТАЛЬНЫЕ ПЕРЕХОДЫ МЕЖДУ КАТЕГОРИЯМИ =====

const CATEGORY_PAGE_MS = 220;
let categorySwipe = null;
let categorySwipeAnimations = [];
let suppressCategoryClick = false;

// Проверяет, разрешён ли свайп по главной ленте.
function categorySwipeAvailable() {
  return !feed.hidden && !feed.inert && !searching && !notificationsOpen &&
    !closingNotifications && !videoOpen && !videoClosing && options.hidden;
}

// Удаляет временную соседнюю страницу и отменяет анимации перехода.
function cancelCategorySwipe() {
  const state = categorySwipe;
  categorySwipe = null;
  categorySwipeAnimations.forEach(animation => animation.cancel());
  categorySwipeAnimations = [];
  state?.page?.remove();
  feed.style.transform = '';
  screen.classList.remove('is-category-swiping');
  if (state && screen.hasPointerCapture(state.id)) screen.releasePointerCapture(state.id);
}

// Создаёт временную ленту соседней категории для интерактивного перехода.
function buildCategorySwipePage(index) {
  const page = document.createElement('div');
  page.className = 'content-area category-swipe-page';
  page.setAttribute('aria-hidden', 'true');
  page.inert = true;
  const samples = index === 0 ? homeVideoSamples : homeVideoSamples.filter(video => video.category === index);
  for (let i = 0; i < 6; i++) page.appendChild(createVideoCard(samples[i % samples.length]));
  screen.appendChild(page);
  return page;
}

// Сдвигает обе ленты вслед за пальцем; на границе использует сопротивление.
function paintCategorySwipe(state, dx) {
  const width = Math.max(1, screen.clientWidth);
  const direction = dx < 0 ? 1 : -1;
  const index = categoryIndex + direction;
  const valid = index >= 0 && index < categoryButtons.length;
  if (state.index !== index) {
    state.page?.remove();
    state.page = valid ? buildCategorySwipePage(index) : null;
    state.index = index;
  }
  state.direction = direction;
  state.offset = valid ? Math.max(-width, Math.min(width, dx))
    : Math.sign(dx) * Math.min(width * .12, Math.abs(dx) * .22);
  feed.style.transform = 'translateX(' + state.offset + 'px)';
  if (state.page) state.page.style.transform = 'translateX(' + (direction * width + state.offset) + 'px)';
}

// Завершает переход к соседней категории или возвращает исходную.
function settleCategorySwipe(state, complete) {
  if (categorySwipe !== state) return;
  state.settling = true;
  const width = screen.clientWidth;
  const from = state.offset || 0;
  const to = complete ? -state.direction * width : 0;
  const finish = () => {
    if (categorySwipe !== state) return;
    const index = state.index;
    cancelCategorySwipe();
    if (complete) selectCategory(index);
  };
  if (reduceMotion.matches || !feed.animate || Math.abs(to - from) < 1) {
    finish();
    return;
  }
  const timing = { duration: CATEGORY_PAGE_MS, easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'forwards' };
  const outgoing = feed.animate([
    { transform: 'translateX(' + from + 'px)' },
    { transform: 'translateX(' + to + 'px)' }
  ], timing);
  categorySwipeAnimations.push(outgoing);
  if (state.page) {
    categorySwipeAnimations.push(state.page.animate([
      { transform: 'translateX(' + (state.direction * width + from) + 'px)' },
      { transform: 'translateX(' + (state.direction * width + to) + 'px)' }
    ], timing));
  }
  outgoing.onfinish = finish;
}

screen.addEventListener('pointerdown', event => {
  // Жест начинается на ленте или боковой зоне, но не на кнопках.
  if (!event.isPrimary || event.button !== 0 || !categorySwipeAvailable()) return;
  const hit = event.target;
  if (!feed.contains(hit) && !hit.closest('.touch-shield--left, .touch-shield--right')) return;
  if (categorySwipe?.settling) return;
  if (categorySwipe) return;
  suppressCategoryClick = false;
  categorySwipe = { id: event.pointerId, x: event.clientX, y: event.clientY,
    start: performance.now(), dragging: false, settling: false, page: null, index: categoryIndex, offset: 0 };
});

screen.addEventListener('pointermove', event => {
  const state = categorySwipe;
  if (!state || state.id !== event.pointerId || state.settling) return;
  const dx = event.clientX - state.x;
  const dy = event.clientY - state.y;
  if (!state.dragging) {
    if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
      cancelCategorySwipe();
      return;
    }
    if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
    state.dragging = true;
    suppressCategoryClick = true;
    screen.classList.add('is-category-swiping');
    screen.setPointerCapture(event.pointerId);
  }
  if (event.cancelable) event.preventDefault();
  paintCategorySwipe(state, dx);
});

screen.addEventListener('pointerup', event => {
  const state = categorySwipe;
  if (!state || state.id !== event.pointerId || state.settling) return;
  if (!state.dragging) { cancelCategorySwipe(); return; }
  const dx = event.clientX - state.x;
  const distance = Math.abs(dx);
  const width = screen.clientWidth;
  const speed = distance / Math.max(1, performance.now() - state.start);
  paintCategorySwipe(state, dx);
  const complete = !!state.page && (distance >= width * .25 || (distance >= 35 && speed >= .5));
  settleCategorySwipe(state, complete);
});

// Отменяет активный горизонтальный жест при потере указателя.
function abortCategoryPointer(event) {
  const state = categorySwipe;
  if (!state || state.settling || (event && state.id !== event.pointerId)) return;
  if (state.dragging) settleCategorySwipe(state, false);
  else cancelCategorySwipe();
}
screen.addEventListener('pointercancel', abortCategoryPointer);
screen.addEventListener('lostpointercapture', abortCategoryPointer);
screen.addEventListener('pointerleave', event => {
  if (categorySwipe && !categorySwipe.dragging && !categorySwipe.settling) abortCategoryPointer(event);
});
window.addEventListener('blur', () => cancelCategorySwipe());
window.addEventListener('resize', () => cancelCategorySwipe());
screen.addEventListener('click', event => {
  if (suppressCategoryClick && event.detail !== 0) {
    suppressCategoryClick = false;
    if (feed.contains(event.target) || event.target === screen) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
}, true);
// Новое касание не относится к синтетическому click после свайпа.
screen.addEventListener('pointerdown', () => { suppressCategoryClick = false; }, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') cancelCategorySwipe();
});

// Начальная лента и подгрузка используют общий конструктор.
appendVideos(6);

// ===== АДАПТИВНЫЙ НИЖНИЙ БАР ГЛАВНОЙ ЛЕНТЫ =====
// Положительное изменение scrollTop означает движение контента вверх.
// Небольшой накопительный порог не даёт бару дрожать от микропрокрутки.
const FEED_NAV_THRESHOLD = 12;
let feedNavLastY = Math.max(0, feed.scrollTop), feedNavTravel = 0;
function resetFeedNavigation() {
  screen.classList.remove('is-feed-nav-compact');
  feedNavLastY = Math.max(0, feed.scrollTop);
  feedNavTravel = 0;
}
function nextFeedNavState(state, y, enabled) {
  const delta = y - state.lastY;
  if (!enabled) return { ...state, lastY: y, travel: 0 };
  if (y <= 1) return { compact: false, lastY: y, travel: 0 };
  if (!delta) return state;
  const travel = Math.sign(delta) === Math.sign(state.travel) ? state.travel + delta : delta;
  if (Math.abs(travel) < FEED_NAV_THRESHOLD)
    return { ...state, lastY: y, travel };
  return { compact: travel > 0, lastY: y, travel: 0 };
}
function updateFeedNavigation() {
  const y = Math.max(0, feed.scrollTop);
  const enabled = !feed.hidden && !searching && !notificationsOpen && !closingNotifications &&
    !videoOpen && !videoClosing && !tabGesture && !categorySwipe?.dragging;
  const next = nextFeedNavState({
    compact: screen.classList.contains('is-feed-nav-compact'),
    lastY: feedNavLastY, travel: feedNavTravel
  }, y, enabled);
  feedNavLastY = next.lastY;
  feedNavTravel = next.travel;
  if (enabled) screen.classList.toggle('is-feed-nav-compact', next.compact);
}

feed.addEventListener('scroll', () => {
  updateFeedNavigation();
  if (feed.hidden || categorySwipe?.dragging) return;
  const remaining = feed.scrollHeight - feed.scrollTop - feed.clientHeight;

  // Добавляем следующую порцию до достижения конца списка.
  if (remaining <= feed.clientHeight / 3) {
    appendVideos();
  }
}, { passive: true });


// ===== SHORTS: КОНТЕКСТ РОЛИКА И ОБЩИЙ КОНТРОЛЛЕР НАВИГАЦИИ =====
const shortsPlayer = screen.querySelector('.shorts-player');
const shortsContext = screen.querySelector('.shorts-context');
const shortsProgress = shortsContext.querySelector('.shorts-progress-hit');
const shortsTrack = shortsContext.querySelector('.shorts-progress-track');
const shortsFill = shortsContext.querySelector('.shorts-progress-fill');
const shortsTab = Array.from(tabButtons).find(tab => tab.dataset.tab === 'shorts');
const shortsHomeTab = Array.from(tabButtons).find(tab => tab.dataset.tab === 'home');
const shortsFeedback = shortsPlayer.querySelector('.shorts-feedback');
const shortsDescription = shortsContext.querySelector('.shorts-description');
const shortsIdentity = shortsContext.querySelector('.shorts-channel-identity');
const shortsDescriptionClose = shortsContext.querySelector('.shorts-description-close');
const SHORTS_DESCRIPTION_HOLD_MS = 350;
let shortsDescriptionGesture = null;
let shortsNavigationBeforeDescription = false;
const SHORTS_DESCRIPTION_SWIPE = 44;
let shortsElapsed = 0, shortsFrame = 0, shortsPreviousTime = 0, shortsSeekPointer = null, shortsFeedbackTimer = null;

// Долгое касание контекстной панели переключает описание. Нажатия на
// подписку, перемотка и прокрутка текста обрабатываются независимо.
function setShortsDescription(open) {
  const expanded = Boolean(open && screen.classList.contains('is-shorts'));
  const wasOpen = screen.classList.contains('is-shorts-description-open');
  if (expanded === wasOpen) return;
  if (!expanded && shortsDescription.contains(document.activeElement))
    shortsIdentity.focus({preventScroll:true});
  if (expanded) {
    shortsNavigationBeforeDescription = screen.classList.contains('is-shorts-nav-open');
    // Объединение происходит с круглой кнопкой, а не с полным баром.
    if (shortsNavigationBeforeDescription) setShortsNavigation(false);
    if (bottomNavigation.contains(document.activeElement)) shortsIdentity.focus({preventScroll:true});
  }
  screen.classList.toggle('is-shorts-description-open', expanded);
  bottomNavigation.inert = expanded || notificationsOpen || closingNotifications || (searching && !resultsShown);
  if (!expanded && shortsNavigationBeforeDescription && screen.classList.contains('is-shorts'))
    setShortsNavigation(true);
  if (!expanded) shortsNavigationBeforeDescription = false;
  shortsDescription.inert = !expanded;
  shortsDescription.setAttribute('aria-hidden', String(!expanded));
  shortsIdentity.setAttribute('aria-expanded', String(expanded));
  if (expanded) shortsDescription.scrollTop = 0;
}
function toggleShortsDescription() {
  setShortsDescription(!screen.classList.contains('is-shorts-description-open'));
}
function clearShortsDescriptionGesture() {
  const state = shortsDescriptionGesture;
  if (!state) return;
  shortsDescriptionGesture = null;
  clearTimeout(state.timer);
  shortsContext.classList.remove('is-description-dragging');
  void shortsContext.offsetHeight;
  shortsContext.style.transform = '';
  if (shortsContext.hasPointerCapture(state.id)) shortsContext.releasePointerCapture(state.id);
}
// Свайп вниз начинает закрытие только при прокрутке описания до верхнего края.
function descriptionSwipeMode(open, insideText, scrollTop, dx, dy) {
  if (Math.abs(dy) <= HOLD_TOLERANCE || Math.abs(dy) <= Math.abs(dx)) return 'pending';
  if (open && dy > 0 && (!insideText || scrollTop <= 1)) return 'dismiss';
  return open && insideText ? 'scroll' : 'cancel';
}
shortsContext.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || shortsDescriptionGesture ||
      !screen.classList.contains('is-shorts') || shortsSeekPointer !== null ||
      event.target.closest('.shorts-subscribe,.shorts-progress,.shorts-description-close')) return;
  const open = screen.classList.contains('is-shorts-description-open');
  const insideText = Boolean(event.target.closest('.shorts-description'));
  const state = {id:event.pointerId, x:event.clientX, y:event.clientY, lastY:event.clientY,
    open, insideText, scrollTop:shortsDescription.scrollTop, mode:'pending', timer:null};
  shortsDescriptionGesture = state;
  shortsContext.setPointerCapture(state.id);
  if (!insideText) state.timer = setTimeout(() => {
    if (shortsDescriptionGesture !== state || state.mode !== 'pending') return;
    state.mode = 'held';
    toggleShortsDescription();
  }, SHORTS_DESCRIPTION_HOLD_MS);
});
shortsContext.addEventListener('pointermove', event => {
  const state = shortsDescriptionGesture;
  if (!state || state.id !== event.pointerId || state.mode === 'held') return;
  const dx = event.clientX-state.x, dy = event.clientY-state.y;
  if (state.mode === 'pending' && Math.hypot(dx,dy) > HOLD_TOLERANCE) {
    clearTimeout(state.timer);
    state.mode = descriptionSwipeMode(state.open,state.insideText,state.scrollTop,dx,dy);
    if (state.mode === 'pending') state.mode = 'cancel';
  }
  if (state.mode === 'dismiss') {
    shortsContext.classList.add('is-description-dragging');
    shortsContext.style.transform = 'translateY(' + Math.max(0, Math.min(dy*.7,screen.clientHeight*.16)) + 'px)';
  } else if (state.mode === 'scroll') {
    shortsDescription.scrollTop -= event.clientY-state.lastY;
  }
  state.lastY = event.clientY;
});
shortsContext.addEventListener('pointerup', event => {
  const state = shortsDescriptionGesture;
  if (!state || state.id !== event.pointerId) return;
  const close = state.mode === 'dismiss' && event.clientY-state.y >= SHORTS_DESCRIPTION_SWIPE;
  clearShortsDescriptionGesture();
  if (close) setShortsDescription(false);
});
for (const name of ['pointercancel','lostpointercapture']) {
  shortsContext.addEventListener(name, event => {
    if (shortsDescriptionGesture?.id === event.pointerId) clearShortsDescriptionGesture();
  });
}
shortsContext.addEventListener('contextmenu', event => {
  if (!event.target.closest('.shorts-description')) event.preventDefault();
});
window.addEventListener('blur', clearShortsDescriptionGesture);
// Клавиатурная активация доступна без удержания указателя.
shortsIdentity.addEventListener('click', event => {
  if (event.detail === 0 && !event.pointerType) toggleShortsDescription();
});
shortsDescriptionClose.addEventListener('click', () => setShortsDescription(false));

// Один и тот же бар используется в свёрнутом и раскрытом положении.
function setShortsNavigation(open) {
  const active = screen.classList.contains('is-shorts');
  const expanded = active && open && !screen.classList.contains('is-shorts-description-open');
  screen.classList.toggle('is-shorts-nav-open', expanded);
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
}

// Прогресс не зависит от положения или ширины контекстной капсулы.
function paintShortsProgress() {
  shortsFill.style.width = (shortsElapsed / 30 * 100) + '%';
  shortsProgress.value = String(shortsElapsed);
}
function tickShorts(now) {
  if (!screen.classList.contains('is-shorts')) return;
  if (shortsPreviousTime && shortsSeekPointer === null)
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
  // Смена класса возвращает контекст под навигацию; visibility скрывается только по окончании.
  clearShortsDescriptionGesture();
  resetShortsFeedGesture();
  screen.classList.toggle('is-shorts', active);
  setShortsDescription(false);
  setShortsNavigation(false);
  for (const element of [shortsPlayer, shortsContext]) {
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

// Локальные состояния кнопок из черновика. Сетевой слой пока не подключён.
function showShortsFeedback(message) {
  clearTimeout(shortsFeedbackTimer);
  shortsFeedback.textContent = message;
  shortsFeedback.hidden = false;
  shortsFeedbackTimer = setTimeout(() => shortsFeedback.hidden = true, 1600);
}
const shortsSubscribe = shortsContext.querySelector('.shorts-subscribe');
shortsSubscribe.addEventListener('click', () => {
  const active = shortsSubscribe.getAttribute('aria-pressed') !== 'true';
  shortsSubscribe.setAttribute('aria-pressed',String(active));
  shortsSubscribe.textContent = active ? 'Вы подписаны' : 'Подписаться';
});
const shortsFilters = Array.from(shortsPlayer.querySelectorAll('.shorts-filter'));
shortsFilters.forEach(button => button.addEventListener('click', () => {
  const active = button.getAttribute('aria-pressed') !== 'true';
  shortsFilters.forEach(item => item.setAttribute('aria-pressed',String(item === button && active)));
  showShortsFeedback(active ? button.textContent.trim() + ' — тестовая категория' : 'Все Shorts');
}));
shortsPlayer.querySelectorAll('[data-shorts-action]').forEach(button => button.addEventListener('click', () => {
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
  if (screen.classList.contains('is-shorts-description-open')) setShortsDescription(false);
  else if (screen.classList.contains('is-shorts-nav-open')) setShortsNavigation(false);
  else activateTab(shortsHomeTab);
});

// ===== РЕФЕРЕНСНЫЕ ВИДЕОКАДРЫ =====
// Размеры SVG соответствуют исходным пропорциям, object-fit:contain сохраняет границы.
const shortsFormats = {'9:16':[1080,1920],'9:19.5':[1080,2340],'3:4':[1080,1440],'4:5':[1080,1350],'1:1':[1080,1080],'16:9':[1920,1080]};
const shortsFeedTrack = shortsPlayer.querySelector('.shorts-feed-track');
const shortsFormatOrder = Object.keys(shortsFormats);
let shortsClipIndex = 0, shortsFeedGesture = null;
let shortsWheelTimer = null, shortsWheelTravel = 0, shortsWheelLocked = false;
const shortsClipStates = shortsFormatOrder.map(() => ({like:false,save:false}));
function makeShortsTestFrame(format) {
  const [w,h] = shortsFormats[format];
  const unit = Math.min(w,h), line = unit*.006, pad = unit*.045, font = unit*.045;
  let grid = '';
  for (let n=1;n<4;n++) grid += '<path d="M'+(w*n/4)+' 0V'+h+'M0 '+(h*n/4)+'H'+w+'" stroke="#fff" stroke-opacity=".24" stroke-width="'+line*.55+'"/>';
  const marks = [[pad,pad,'start','ЛВ'],[w-pad,pad,'end','ПВ'],[pad,h-pad,'start','ЛН'],[w-pad,h-pad,'end','ПН']]
    .map(([x,y,anchor,label],i)=>'<text x="'+x+'" y="'+(y+(i<2?font:0))+'" text-anchor="'+anchor+'" fill="#fff" font-size="'+font*.65+'" font-weight="600">'+label+'</text>').join('');
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">'+
    '<defs><linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#395b82"/><stop offset=".5" stop-color="#759ab1"/><stop offset="1" stop-color="#c9a384"/></linearGradient></defs>'+
    '<rect width="'+w+'" height="'+h+'" fill="url(#sky)"/><circle cx="'+w*.73+'" cy="'+h*.29+'" r="'+unit*.11+'" fill="#ffe3a9" opacity=".88"/>'+
    '<path d="M0 '+h*.73+'L'+w*.24+' '+h*.46+' '+w*.42+' '+h*.66+' '+w*.69+' '+h*.40+' '+w+' '+h*.72+'V'+h+'H0Z" fill="#436477"/>'+
    '<path d="M0 '+h*.82+'L'+w*.32+' '+h*.62+' '+w*.61+' '+h*.83+' '+w*.81+' '+h*.58+' '+w+' '+h*.72+'V'+h+'H0Z" fill="#26434c"/>'+grid+
    '<circle cx="'+w/2+'" cy="'+h/2+'" r="'+unit*.19+'" fill="none" stroke="#fff" stroke-opacity=".65" stroke-width="'+line+'"/>'+
    '<path d="M'+(w/2-unit*.24)+' '+h/2+'H'+(w/2+unit*.24)+'M'+w/2+' '+(h/2-unit*.24)+'V'+(h/2+unit*.24)+'" stroke="#fff" stroke-opacity=".45" stroke-width="'+line*.6+'"/>'+
    '<rect x="'+line/2+'" y="'+line/2+'" width="'+(w-line)+'" height="'+(h-line)+'" fill="none" stroke="#f6d76d" stroke-width="'+line+'"/>'+
    '<g font-family="Arial,sans-serif">'+marks+'<rect x="'+(w/2-unit*.25)+'" y="'+(h/2-unit*.095)+'" width="'+unit*.5+'" height="'+unit*.19+'" rx="'+unit*.025+'" fill="#14232e" fill-opacity=".8"/>'+
    '<text x="'+w/2+'" y="'+(h/2-unit*.007)+'" text-anchor="middle" font-size="'+font*1.3+'" font-weight="700" fill="white">'+format+'</text>'+
    '<text x="'+w/2+'" y="'+(h/2+unit*.055)+'" text-anchor="middle" font-size="'+font*.65+'" fill="white">'+w+' × '+h+'</text></g></svg>';
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(image);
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
    const button = shortsPlayer.querySelector('[data-shorts-action="'+action+'"]');
    if (saveOld) shortsClipStates[shortsClipIndex][action] = button.getAttribute('aria-pressed') === 'true';
    const active = shortsClipStates[target][action];
    button.setAttribute('aria-pressed',String(active));
    button.querySelector('strong').textContent = String((action === 'like' ? 962 : 89) + Number(active));
    button.setAttribute('aria-label',action === 'like' ? (active ? 'Убрать лайк' : 'Поставить лайк') : (active ? 'Убрать из сохранённых' : 'Сохранить'));
  }
}
function changeShortsClip(step) {
  const target = clampShortsIndex(shortsClipIndex+step, shortsFormatOrder.length);
  if (target === shortsClipIndex) { paintShortsFeed(); return false; }
  clearShortsDescriptionGesture();
  setShortsDescription(false);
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
      shortsSeekPointer !== null || shortsDescriptionGesture) return;
  shortsFeedGesture = {id:event.pointerId,x:event.clientX,y:event.clientY,start:performance.now(),dragging:false,
    description:screen.classList.contains('is-shorts-description-open')};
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
    if (!s.description) shortsFeedTrack.classList.add('is-dragging');
  }
  if (s.description) return;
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
  if (s.description) {
    if (s.dragging && dy>=SHORTS_DESCRIPTION_SWIPE && dy>Math.abs(dx)) setShortsDescription(false);
  } else changeShortsClip(step);
  if (shortsPlayer.hasPointerCapture(s.id)) shortsPlayer.releasePointerCapture(s.id);
});
for (const name of ['pointercancel','lostpointercapture']) shortsPlayer.addEventListener(name,event => {
  if (shortsFeedGesture?.id===event.pointerId) resetShortsFeedGesture();
});
// Колесо мыши и трекпад: одна страница за серию импульсов одного жеста.
shortsPlayer.addEventListener('wheel',event => {
  if (!screen.classList.contains('is-shorts')) return;
  event.preventDefault();
  if (shortsFeedGesture || screen.classList.contains('is-shorts-description-open')) return;
  clearTimeout(shortsWheelTimer);
  shortsWheelTimer=setTimeout(()=>{shortsWheelTravel=0;shortsWheelLocked=false;},180);
  if (shortsWheelLocked || Math.abs(event.deltaX)>Math.abs(event.deltaY)) return;
  const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?screen.clientHeight:1);
  shortsWheelTravel+=delta;
  if (Math.abs(shortsWheelTravel)>=35) {
    shortsWheelLocked=true;
    changeShortsClip(Math.sign(shortsWheelTravel));
  }
},{passive:false});
shortsPlayer.addEventListener('keydown',event=>{
  if (event.target!==shortsPlayer || !['ArrowDown','ArrowUp','PageDown','PageUp'].includes(event.key)) return;
  event.preventDefault();
  if (!screen.classList.contains('is-shorts-description-open'))
    changeShortsClip(['ArrowDown','PageDown'].includes(event.key)?1:-1);
});
window.addEventListener('blur',resetShortsFeedGesture);
