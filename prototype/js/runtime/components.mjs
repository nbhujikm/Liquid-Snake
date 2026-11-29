// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createComponentsController({CONTROL_MOTION, ResizeObserver, animateCapsule, appendVideos, bottomNavigation, cancelCategorySwipe, captureCapsule, categoryButtons, feed, gestureState, highlightCategory, options, picker, refreshCategoryIndicator, resetFeedCardSequence, resetFeedNavigation, resizeTabIndicator, syncCategoryIndicator, tabBar, trigger, window}){
// SCENARIO_BEGIN
// Liquid Snake — Корневые вкладки, категории, синхронизация страниц и индикаторов.

// Раскрывает и сворачивает меню категорий, обновляет доступность.
function setExpanded(expanded, animate = true) {
  const changed = expanded === options.hidden;
  const before = changed && animate ? captureCapsule(picker) : null;
  highlightCategory(-1);
  picker.classList.toggle('is-expanded', expanded);
  trigger.setAttribute('aria-expanded', String(expanded));
  trigger.setAttribute('aria-label', expanded ? 'Свернуть разделы' : 'Разделы: ' + categoryButtons[gestureState.categoryIndex].textContent);
  options.hidden = !expanded;
  if (expanded) {
    syncCategoryIndicator();
  }
  if (before) animateCapsule(picker, before, CONTROL_MOTION.category, false);
}

// Выбирает категорию и заново наполняет главную ленту.
function selectCategory(index) {
  cancelCategorySwipe();
  const before = captureCapsule(picker);
  const next = Math.max(0, Math.min(categoryButtons.length - 1, index));
  if (next !== gestureState.categoryIndex) {
    gestureState.categoryIndex = next;
    categoryButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === next)));
    trigger.querySelector('span').textContent = categoryButtons[next].textContent;
    feed.replaceChildren();
    resetFeedCardSequence();
    appendVideos(6);
    feed.scrollTop = 0;
    resetFeedNavigation();
  }
  setExpanded(false, false);
  if (before) animateCapsule(picker, before, CONTROL_MOTION.category, false);
}


// Задаёт ширину и позицию нижнего индикатора.
// Подключается из app.js в исходном порядке инициализации.
function initCategoryIndicator() {
  options.addEventListener('scroll', refreshCategoryIndicator, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(refreshCategoryIndicator).observe(options);
  } else {
    window.addEventListener('resize', refreshCategoryIndicator);
  }

}

// Подключается из app.js в исходном порядке инициализации.
function initCategoryButtons() {
  categoryButtons.forEach((button, index) => {
    button.addEventListener('click', (event) => {
      // Pointer input is committed once by the shared gesture controller.
      // Preserve keyboard and assistive-technology activation.
      if(event.detail!==0||event.pointerType)return;
      selectCategory(index);
      trigger.focus({ preventScroll: true });
    });
  });

}

// Подключается из app.js в исходном порядке инициализации.
function initTabResize() {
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

}
// SCENARIO_END
  return Object.freeze({setExpanded, selectCategory, initCategoryIndicator, initCategoryButtons, initTabResize});
}
