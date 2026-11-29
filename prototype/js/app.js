// Liquid Snake — точка входа.
// Временная композиция классических компонентов; main.mjs загружает ядро и адаптеры.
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
initEdgeBackGesture();
initVideoDrag();
initVideoResize();
initPipDrag();
initPipActions();
initFeedSwipe();
initFeedSwipeCleanupAndInitialCards();
feedNavigation.rebase(feed.scrollTop);
initFeedScroll();
initShortsSearch();
initShortsSplitResize();
initShortsProgress();
initShortsSubscribe();
initShortsActions();
initShortsFramesAndSwipe();
initShortsWheelAndKeys();
reportLayerErrors();
