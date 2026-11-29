// Liquid Snake — Общие ссылки на DOM, настройки и изменяемые состояния. Загружается после mock-data.js.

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
const rootControlLayer = screen.querySelector('.control-layer');
let controlLayer=rootControlLayer;
const shortsModal=screen.querySelector('.shorts-modal');
const shortsModalControls=shortsModal.querySelector('.control-layer');
const searchTab = Array.from(tabButtons).find(tab => tab.dataset.tab === 'search');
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
const searchSuggestions = searchLayer.querySelector('.search-suggestions');
const searchKeyboard = document.querySelector('.search-keyboard');
const keyboardRows = searchKeyboard.querySelector('.keyboard-rows');
const keyboardHide = searchKeyboard.querySelector('.keyboard-hide');
const searchResultsPage = document.querySelector('.search-results-page');
const searchResults = searchResultsPage.querySelector('.search-results');
// Повторное редактирование запроса — вложенное состояние поисковой выдачи.
let submittedSearchQuery = '', searchEditOrigin = null;
let searchBrowseScroll = 0;
const searchFilterMenu = document.querySelector('.search-filter-menu');
let searchDurationFilter = 'all';
// Поиск — временный слой; корневая вкладка остаётся источником возврата.
let searchOriginTab = null;
let searchMorphProgress = 0, searchMorphTarget = 0, searchMorphFrame = 0;
let searchMorphDrag = null, suppressSearchMorphClick = false;
// Прогресс переключения режима поиска и появления клавиатуры.
let searchKeyboardOpen = false, searchKeyboardProgress = 0, searchKeyboardTarget = 0;
let keyboardLanguage = 'ru', keyboardSwipe = null, suppressKeyboardClick = false;

// ===== 03. СОСТОЯНИЕ НАВИГАЦИИ И ОБЩИЕ НАСТРОЙКИ ЖЕСТОВ =====

const HOLD_MS = 50; // Задержка активации верхнего слайдера, мс.
const HOLD_TOLERANCE = 10;
const SWIPE_DISTANCE = 35;
let categoryIndex = 0;
let gesture = null;
let closingNotifications = false;
let closeTimer = null;
const TOOLBAR_MS = CONTROL_MOTION.toolbar;
const toolbarAnimations = new Map();
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');


// Подвод капсулы начинается после распознавания удержания, а не при коротком тапе.
const INDICATOR_PICKUP_MS = CONTROL_MOTION.indicator;


// ===== КЛАВИАТУРА ПОИСКА =====

const SEARCH_MORPH_MS = CONTROL_MOTION.toolbar;

let suppressCategoryOptionClick = false;

const tabBar = bottomNavigation.querySelector('.tab-bar');
const tabSelection = tabBar.querySelector('.tab-selection');
const TAB_HOLD_MS = HOLD_MS; // Визуальная активация слайдера через 50 мс.
const TAB_TAP_MAX_MS = 180; // Неподвижный короткий тап, даже если подвод уже начался.
let tabGesture = null;




// Исходная страница и её прокрутка сохраняются при открытии видео.
// ===== 10. СОСТОЯНИЯ ВИДЕО И PIP =====

const videoModal = document.querySelector('.video-modal');
const videoPlayer = videoModal.querySelector('.video-player');
const videoPreview = videoModal.querySelector('.video-player-preview');
const videoDetails = videoModal.querySelector('.video-modal-content');
const videoPip = document.querySelector('.video-pip');
const videoPipExpand = videoPip.querySelector('.video-pip-expand');
const VIDEO_SHEET_MS = 320;
const VIDEO_PIP_MS = 320;
let videoOrigin = null, videoUnderlying = [];
let videoFrame = 0, videoMotionRunning = false, videoCloseRequested = false;
let watchMode = '', watchProgress = 1;
let pipPosition = null, pipDrag = null, suppressPipClick = false;
let pipFlightVisual = null, pipFlightSource = null, pipCurrentRect = null;
let videoDrag = null, pipFlightOffset = { x: 0, y: 0 };

const CATEGORY_PAGE_MS = 220;
let categorySwipe = null;
let categorySwipeAnimations = [];
let suppressCategoryClick = false;

const feedNavigation=createAdaptiveNavigation(()=>layoutState.feedCompact,compact=>setLayoutState({feedCompact:compact}));
const searchNavigation=createAdaptiveNavigation(()=>layoutState.searchCompact,compact=>setLayoutState({searchCompact:compact}));

// ===== SHORTS: КОНТЕКСТ РОЛИКА И ОБЩИЙ КОНТРОЛЛЕР НАВИГАЦИИ =====
const shortsPlayer = screen.querySelector('.shorts-player');
const shortsControls = screen.querySelector('.shorts-controls');
const shortsSearch = screen.querySelector('.shorts-search');
const shortsContext = screen.querySelector('.shorts-context');
const shortsProgress = shortsContext.querySelector('.shorts-progress-hit');
const shortsTrack = shortsContext.querySelector('.shorts-progress-track');
const shortsFill = shortsContext.querySelector('.shorts-progress-fill');
const shortsTab = Array.from(tabButtons).find(tab => tab.dataset.tab === 'shorts');
const shortsFeedback = shortsControls.querySelector('.shorts-feedback');
let shortsElapsed = 0, shortsFrame = 0, shortsPreviousTime = 0, shortsSeekPointer = null, shortsFeedbackTimer = null;

let shortsSplitRun = null;

const shortsSubscribe = shortsContext.querySelector('.shorts-subscribe');

const shortsFilters = Array.from(shortsControls.querySelectorAll('.shorts-filter'));

const shortsFeedTrack = shortsPlayer.querySelector('.shorts-feed-track');
const shortsFormatOrder = Object.keys(shortsFormats);
let shortsClipIndex = 0, shortsFeedGesture = null;
let shortsWheelTimer = null, shortsWheelTravel = 0, shortsWheelLocked = false;
const shortsClipStates = shortsFormatOrder.map(() => ({like:false,save:false}));
