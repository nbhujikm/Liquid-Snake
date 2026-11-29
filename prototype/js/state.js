// Liquid Snake — Общие ссылки на DOM, настройки и изменяемые состояния. Загружается после mock-data.js.

// Liquid Snake — логика прототипа.
// HTML и CSS остаются независимыми; сборщик и сетевые зависимости не нужны.
// CSS-классы is-* переключают визуальные состояния; прогресс анимаций лежит в диапазоне 0..1.
// Порядок инициализации сохранён: обработчики вызываются после загрузки DOM.

// ===== 01. ССЫЛКИ НА DOM, СОСТОЯНИЕ И ТЕСТОВЫЕ ЗАПРОСЫ =====

// Временные имена для классических сценариев. DOM собирается один раз.
const dom=LiquidSnakeCore.collectDomReferences(document);
const {feed, tabButtons, sectionPanel, sectionTitle, picker, trigger, options, categoryButtons, categorySelection, screen, rootControlLayer, shortsModal, shortsModalControls, searchTab, searchLayer, notificationButton, notificationsLayer, notificationsList, notificationsBack, notificationsHeading, bottomNavigation, searchPanel, searchInput, searchSuggestions, searchKeyboard, keyboardRows, keyboardHide, searchResultsPage, searchResults, searchFilterMenu, tabBar, tabSelection, videoModal, videoPlayer, videoPreview, videoDetails, videoPip, videoPipExpand, shortsPlayer, shortsControls, shortsSearch, shortsContext, shortsProgress, shortsTrack, shortsFill, shortsTab, shortsFeedback, shortsSubscribe, shortsFilters, shortsFeedTrack}=dom;
const layerController=LiquidSnakeCore.createLayerController(dom);



let controlLayer=rootControlLayer;
// Повторное редактирование запроса — вложенное состояние поисковой выдачи.
let submittedSearchQuery = '', searchEditOrigin = null;
let searchBrowseScroll = 0;
// Поиск — временный слой; корневая вкладка остаётся источником возврата.
let searchOriginTab = null;
let searchMorphProgress = 0, searchMorphTarget = 0, searchMorphFrame = 0;
let searchMorphDrag = null, suppressSearchMorphClick = false;
// Прогресс переключения режима поиска и появления клавиатуры.
let searchKeyboardOpen = false, searchKeyboardProgress = 0, searchKeyboardTarget = 0;

// ===== 03. СОСТОЯНИЕ НАВИГАЦИИ И ОБЩИЕ НАСТРОЙКИ ЖЕСТОВ =====

const HOLD_MS = GESTURE_TOKENS.hold; // Задержка активации верхнего слайдера, мс.
const HOLD_TOLERANCE = GESTURE_TOKENS.tolerance;
const SWIPE_DISTANCE = GESTURE_TOKENS.swipe;
let categoryIndex = 0;
let gesture = null;
let closingNotifications = false;
let closeTimer = null;
const TOOLBAR_MS = CONTROL_MOTION.toolbar;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');


// Подвод капсулы начинается после распознавания удержания, а не при коротком тапе.
const INDICATOR_PICKUP_MS = CONTROL_MOTION.indicator;


// ===== КЛАВИАТУРА ПОИСКА =====

const SEARCH_MORPH_MS = CONTROL_MOTION.toolbar;

let suppressCategoryOptionClick = false;

const TAB_HOLD_MS = HOLD_MS; // Визуальная активация слайдера через 50 мс.
const TAB_TAP_MAX_MS = GESTURE_TOKENS.tapMax; // Неподвижный короткий тап, даже если подвод уже начался.
let tabGesture = null;




// Исходная страница и её прокрутка сохраняются при открытии видео.
// ===== 10. СОСТОЯНИЯ ВИДЕО И PIP =====

const VIDEO_SHEET_MS = PRESENTATION_MOTION.videoSheet;
const VIDEO_PIP_MS = PRESENTATION_MOTION.videoPip;
let videoOrigin = null, videoUnderlying = [];
let videoFrame = 0, videoMotionRunning = false, videoCloseRequested = false;
let watchMode = '', watchProgress = 1;
let pipPosition = null, pipDrag = null, suppressPipClick = false;
let pipFlightVisual = null, pipFlightSource = null, pipCurrentRect = null;
let videoDrag = null, pipFlightOffset = { x: 0, y: 0 };

const CATEGORY_PAGE_MS = PRESENTATION_MOTION.categoryPage;

const feedNavigation=createAdaptiveNavigation(()=>layoutState.feedCompact,compact=>setLayoutState({feedCompact:compact}));
const searchNavigation=createAdaptiveNavigation(()=>layoutState.searchCompact,compact=>setLayoutState({searchCompact:compact}));

// ===== SHORTS: КОНТЕКСТ РОЛИКА И ОБЩИЙ КОНТРОЛЛЕР НАВИГАЦИИ =====
let shortsElapsed = 0;

let shortsSplitRun = null;



const shortsFormatOrder = Object.keys(shortsFormats);
let shortsClipIndex = 0;

const animationEngine=createAnimationEngine({
  documentRef:document,screen,getControlLayer:()=>controlLayer,
  isReducedMotion:()=>reduceMotion.matches,
  requestFrame:fn=>requestAnimationFrame(fn),setTimer:(fn,ms)=>setTimeout(fn,ms),
  supportsSpring:value=>typeof CSS!=='undefined'&&CSS.supports('animation-timing-function',value),
  readStyle:element=>getComputedStyle(element)
});

// Transitional explicit state ports for cross-layer scenarios; removed at beta.
const searchFeatureState=Object.seal({
  get submittedSearchQuery(){return submittedSearchQuery;},set submittedSearchQuery(value){submittedSearchQuery=value;},
  get searchEditOrigin(){return searchEditOrigin;},set searchEditOrigin(value){searchEditOrigin=value;},
  get searchBrowseScroll(){return searchBrowseScroll;},set searchBrowseScroll(value){searchBrowseScroll=value;},
  get searchMorphFrame(){return searchMorphFrame;},set searchMorphFrame(value){searchMorphFrame=value;},
  get searchMorphDrag(){return searchMorphDrag;},set searchMorphDrag(value){searchMorphDrag=value;},
  get suppressSearchMorphClick(){return suppressSearchMorphClick;},set suppressSearchMorphClick(value){suppressSearchMorphClick=value;},
  get searchKeyboardOpen(){return searchKeyboardOpen;},set searchKeyboardOpen(value){searchKeyboardOpen=value;},
  get searchKeyboardProgress(){return searchKeyboardProgress;},set searchKeyboardProgress(value){searchKeyboardProgress=value;}
});
const shortsFeatureState=Object.seal({
  get shortsElapsed(){return shortsElapsed;},set shortsElapsed(value){shortsElapsed=value;},
  get shortsClipIndex(){return shortsClipIndex;},set shortsClipIndex(value){shortsClipIndex=value;}
});

const settingsFeature=LiquidSnakeCore.createSettingsFeature({sectionTitle});
