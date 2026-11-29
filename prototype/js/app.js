// Liquid Snake — точка входа.
// Обычные скрипты сохраняют возможность запуска index.html напрямую с диска.
// Сначала загружаются данные, состояние и функции; затем подключаются обработчики.
// Точка входа сохраняет порядок инициализации независимых компонентов.

renderScreenState();
initControlInteractions();
initSearchInput();
initCategoryIndicator();
initCategoryButtons();
initSearchKeyboardAndSwipe();
initSearchSwipeCleanup();
initNotifications();
initCategoryTriggerGestures();
initCategoryOptionGestures();
initGlobalEscape();
initTabGestures();
initTabResize();
initTouchShields();
initVideoDrag();
initVideoResize();
initPipDrag();
initPipActions();
initFeedSwipe();
initFeedSwipeCleanupAndInitialCards();
feedNavLastY = Math.max(0, feed.scrollTop);
initFeedScroll();
initShortsAudio();
initShortsSplitResize();
window.addEventListener('resize',completeSearchToolbarMerge);
initShortsProgress();
initShortsSubscribe();
initShortsActions();
initShortsFramesAndSwipe();
initShortsWheelAndKeys();
