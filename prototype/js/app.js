// Liquid Snake — точка входа.
// Обычные скрипты сохраняют возможность запуска index.html напрямую с диска.
// Сначала загружаются данные, состояние и функции; затем подключаются обработчики.
// Порядок обработчиков и начальной отрисовки соответствует версии 0.0.101.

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
initSearchBackGesture();
initTouchShields();
initVideoDrag();
initVideoResize();
initPipDrag();
initPipActions();
initFeedSwipe();
initFeedSwipeCleanupAndInitialCards();
feedNavLastY = Math.max(0, feed.scrollTop);
initFeedScroll();
initShortsSearch();
initShortsSplitResize();
initShortsProgress();
initShortsSubscribe();
initShortsActions();
initShortsFramesAndSwipe();
initShortsWheelAndKeys();
