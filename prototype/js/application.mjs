import * as core from './core/index.mjs';
import * as domModules from './dom/index.mjs';
import * as engine from './engine/index.mjs';
import * as features from './features/index.mjs';
import * as runtime from './runtime/index.mjs';
import * as data from './data/mock-data.mjs';
import {createRouteController} from './navigation/controller.mjs';
import {createApplicationState} from './runtime/state.mjs';

// Explicit action contracts. Forwarders break construction-time dependency cycles;
// implementations are bound once, before any event handler is initialized.
const ACTION_NAMES=Object.freeze([
  "renderScreenState",
  "setLayoutState",
  "syncPages",
  "indicatorButtonRects",
  "indicatorDragGeometry",
  "indicatorPickupOffset",
  "indicatorFromGesture",
  "beginIndicatorPickup",
  "stopIndicatorPickup",
  "positionCategoryIndicator",
  "syncCategoryIndicator",
  "followCategoryPointer",
  "highlightCategory",
  "refreshCategoryIndicator",
  "positionTabIndicator",
  "syncTabIndicator",
  "resizeTabIndicator",
  "captureToolbar",
  "animateToolbar",
  "animateSearchTransition",
  "paintSearchMorph",
  "finishSearchMorph",
  "releaseSearchMorphDrag",
  "animateSearchMorph",
  "finishShortsToolbarTransition",
  "captureShortsToolbarItem",
  "captureShortsToolbar",
  "startShortsToolbarTransition",
  "captureShortsNavReveal",
  "finishShortsNavReveal",
  "startShortsNavReveal",
  "captureShortsSplitSource",
  "finishShortsSplit",
  "captureShortsSplitTargets",
  "buildShortsSplit",
  "startShortsSplit",
  "settleControlTransitions",
  "measureVisibleWatchBar",
  "measureWatchZoom",
  "measurePipWatchZoom",
  "measureWatchZoomSource",
  "disposeWatchZoom",
  "prepareWatchZoom",
  "paintWatchZoom",
  "startWatchZoom",
  "measureWatchReturnPanel",
  "prepareWatchReturnZoom",
  "disposeWatchReturnZoom",
  "paintWatchReturnZoom",
  "resetWatchVisuals",
  "paintWatchSheet",
  "animateWatch",
  "measureWatchPreview",
  "preparePipFlight",
  "paintWatchPreviewChrome",
  "paintWatchPip",
  "animateWatchPip",
  "initVideoResize",
  "setExpanded",
  "selectCategory",
  "initCategoryIndicator",
  "initCategoryButtons",
  "initTabResize",
  "lockWatchSource",
  "unlockWatchSource",
  "finishWatchOpen",
  "presentWatchSheet",
  "openVideo",
  "minimizeVideoPip",
  "finishWatchClose",
  "closeVideo",
  "expandVideoPip",
  "mountSharedShorts",
  "unmountSharedShorts",
  "shortsCardRect",
  "paintShortsCardFlight",
  "stopShortsCardFlight",
  "playShortsCardFlight",
  "openShortsModal",
  "captureShortsReturnVisual",
  "clearShortsReturnControls",
  "startShortsReturnControls",
  "closeShortsModal",
  "cancelGesture",
  "followTabPointer",
  "updateHeldTabPointer",
  "tabAt",
  "releaseTabGesture",
  "cancelTabGesture",
  "resolveTabGesture",
  "initCategoryTriggerGestures",
  "initCategoryOptionGestures",
  "initTabGestures",
  "initTouchShields",
  "edgeBackCompletes",
  "initEdgeBackGesture",
  "initControlInteractions",
  "createPipActivationGate",
  "syncMediaPresentation",
  "pipBounds",
  "pipRect",
  "positionVideoPip",
  "snapVideoPipToCorner",
  "layoutVideoPip",
  "releaseVideoDrag",
  "cancelVideoDrag",
  "finishPipDrag",
  "initVideoDrag",
  "initPipDrag",
  "initPipActions",
  "bindVideoCard",
  "createVideoCard",
  "createShortsShelf",
  "appendVideos",
  "categorySwipeAvailable",
  "cancelCategorySwipe",
  "buildCategorySwipePage",
  "paintCategorySwipe",
  "settleCategorySwipe",
  "abortCategoryPointer",
  "resetFeedNavigation",
  "updateFeedNavigation",
  "initFeedSwipe",
  "initFeedSwipeCleanupAndInitialCards",
  "initFeedScroll",
  "resetFeedCardSequence",
  "renderSuggestions",
  "showSuggestions",
  "submitSearch",
  "cancelSearchEditing",
  "hideSearchKeyboard",
  "reopenSearchKeyboard",
  "renderSearchKeyboard",
  "cancelSearchMorphDrag",
  "syncSearchSurfaces",
  "setSearchFiltersOpen",
  "renderSearchVideos",
  "selectSearchFilter",
  "rebaseSearchNavigation",
  "resetSearchNavigation",
  "initSearchInput",
  "initSearchKeyboardAndSwipe",
  "initSearchSwipeCleanup",
  "updateSearchNavigation",
  "syncShortsSearchButton",
  "syncShortsSearchAccess",
  "setShortsNavigation",
  "paintShortsProgress",
  "tickShorts",
  "stopShortsSeek",
  "setShortsMode",
  "seekShorts",
  "showShortsFeedback",
  "clampShortsIndex",
  "shortsSwipeStep",
  "paintShortsFeed",
  "renderShortsClipActions",
  "collapseShortsNavigationForScroll",
  "changeShortsClip",
  "resetShortsFeedGesture",
  "onShortsWheel",
  "initShortsSearch",
  "initShortsSplitResize",
  "initShortsProgress",
  "initShortsSubscribe",
  "initShortsActions",
  "initShortsFramesAndSwipe",
  "initShortsWheelAndKeys",
  "syncTabAccessibility",
  "syncSortButton",
  "toggleNotificationSort",
  "initNotifications",
  "renderWatchRecommendations",
  "renderWatchContent",
  "controlTiming",
  "runControlFrames",
  "controlRect",
  "cloneControlVisual",
  "captureCapsule",
  "stopCapsule",
  "animateCapsule",
  "startControlMerge",
  "createLayerZoom",
  "buildControlGroupMesh",
  "initGlobalEscape",
  "currentBackAction",
  "performBackAction",
  "activateTab",
  "applyRootTab",
  "restoreSearchOrigin",
  "setNotifications",
  "setSearching",
  "isClosingNotifications",
  "reportLayerErrors"
]);
function createActionPorts(){
  const implementations=Object.create(null),actions=Object.create(null);
  for(const name of ACTION_NAMES)actions[name]=(...args)=>{
    if(!implementations[name])throw Error('Action not wired: '+name);
    return implementations[name](...args);
  };
  function register(controller){
    for(const [name,method] of Object.entries(controller)){
      if(typeof method!=='function')continue;
      if(!Object.hasOwn(actions,name))throw Error('Unknown action: '+name);
      if(implementations[name])throw Error('Duplicate action: '+name);
      implementations[name]=method;
    }
  }
  function verify(){
    for(const name of ACTION_NAMES)if(!implementations[name])throw Error('Missing action: '+name);
  }
  return {actions:Object.freeze(actions),register,verify};
}

// Composition root: the only module that knows the concrete controllers.
// Core, features and runtime controllers do not import this file.
export function createApplication({documentRef,windowRef,domReferences=null}){
  const dom=domReferences||domModules.collectDomReferences(documentRef);
  const layerController=domModules.createLayerController(dom);
  const navigation=core.createNavigation(),layoutState=core.createLayoutState();
  const mediaSession=core.createMediaSession(),playbackCoordinator=core.createPlaybackCoordinator(mediaSession);
  const states=createApplicationState(),{searchState,gestureState,shortsState}=states;
  const {actions,register,verify}=createActionPorts();
  const {CONTROL_MOTION,GESTURE_TOKENS,PRESENTATION_MOTION}=engine;
  const reduceMotion=windowRef.matchMedia('(prefers-reduced-motion: reduce)');
  const platform={document:documentRef,window:windowRef,performance:windowRef.performance,
    requestAnimationFrame:windowRef.requestAnimationFrame.bind(windowRef),
    cancelAnimationFrame:windowRef.cancelAnimationFrame.bind(windowRef),
    setTimeout:windowRef.setTimeout.bind(windowRef),clearTimeout:windowRef.clearTimeout.bind(windowRef),
    getComputedStyle:windowRef.getComputedStyle.bind(windowRef),ResizeObserver:windowRef.ResizeObserver};
  const constants={HOLD_MS:GESTURE_TOKENS.hold,HOLD_TOLERANCE:GESTURE_TOKENS.tolerance,
    SWIPE_DISTANCE:GESTURE_TOKENS.swipe,TOOLBAR_MS:CONTROL_MOTION.toolbar,
    INDICATOR_PICKUP_MS:CONTROL_MOTION.indicator,SEARCH_MORPH_MS:CONTROL_MOTION.toolbar,
    TAB_HOLD_MS:GESTURE_TOKENS.hold,TAB_TAP_MAX_MS:GESTURE_TOKENS.tapMax,
    VIDEO_SHEET_MS:PRESENTATION_MOTION.videoSheet,VIDEO_PIP_MS:PRESENTATION_MOTION.videoPip,
    CATEGORY_PAGE_MS:PRESENTATION_MOTION.categoryPage};
  const animationEngine=engine.createAnimationEngine({
    documentRef,screen:dom.screen,getControlLayer:()=>layerController.activeControls,
    isReducedMotion:()=>reduceMotion.matches,requestFrame:platform.requestAnimationFrame,
    setTimer:platform.setTimeout,supportsSpring:value=>!!windowRef.CSS&&windowRef.CSS.supports('animation-timing-function',value),
    readStyle:platform.getComputedStyle
  });
  register(animationEngine);
  const feedNavigation=core.createAdaptiveNavigation(()=>layoutState.feedCompact,compact=>actions.setLayoutState({feedCompact:compact}));
  const searchNavigation=core.createAdaptiveNavigation(()=>layoutState.searchCompact,compact=>actions.setLayoutState({searchCompact:compact}));
  const settingsFeature=features.createSettingsFeature({sectionTitle:dom.sectionTitle});
  const deps=Object.freeze({...dom,...core,...domModules,...engine,...data,...platform,...constants,...states,...actions,
    navigation,layoutState,mediaSession,playbackCoordinator,layerController,reduceMotion,feedNavigation,searchNavigation,settingsFeature,
    shortsFormatOrder:Object.keys(data.shortsFormats),getCategoryIndex:()=>gestureState.categoryIndex,isTabGestureActive:()=>!!gestureState.tabGesture});
  // Verify that every declared runtime dependency is present. Optional ResizeObserver
  // is an explicit platform capability and may legitimately be undefined.
  for(const name of ["CONTROL_MOTION","HOLD_MS","HOLD_TOLERANCE","INDICATOR_PICKUP_MS","ResizeObserver","SEARCH_MORPH_MS","SWIPE_DISTANCE","TAB_HOLD_MS","TAB_TAP_MAX_MS","TOOLBAR_MS","VIDEO_PIP_MS","VIDEO_SHEET_MS","activateTab","animateCapsule","animateWatch","animateWatchPip","appendVideos","beginIndicatorPickup","bottomNavigation","buildControlGroupMesh","buildShortsSplit","cancelAnimationFrame","cancelCategorySwipe","cancelGesture","cancelTabGesture","capsuleMergeEase","captureCapsule","captureShortsSplitSource","captureShortsSplitTargets","captureShortsToolbar","categoryButtons","categorySelection","changeShortsClip","clearTimeout","cloneControlVisual","controlEase","controlRect","controlTiming","createLayerZoom","currentBackAction","document","expandVideoPip","feed","finishSearchMorph","finishShortsToolbarTransition","finishWatchOpen","followCategoryPointer","followTabPointer","gestureMath","gestureState","getComputedStyle","highlightCategory","indicatorFromGesture","isClosingNotifications","layerController","layoutState","layoutVideoPip","lockBackgroundLayers","makeShortsTestFrame","measurePipWatchZoom","measureWatchZoom","mediaSession","minimizeVideoPip","navigation","notificationButton","notificationsBack","notificationsHeading","notificationsLayer","options","paintSearchMorph","paintShortsFeed","paintShortsProgress","paintWatchPip","paintWatchSheet","performBackAction","performance","picker","pipFlightGeometry","pipRect","playbackCoordinator","positionTabIndicator","preparePipFlight","reduceMotion","refreshCategoryIndicator","releaseSurfaceFocus","releaseVideoDrag","renderScreen","renderScreenState","renderWatchContent","requestAnimationFrame","resetFeedCardSequence","resetFeedNavigation","resetShortsFeedGesture","resetWatchVisuals","resizeTabIndicator","restoreBackgroundLayers","rootControlLayer","runControlFrames","screen","searchFilterMenu","searchInput","searchKeyboard","searchLayer","searchPanel","searchState","searchTab","sectionPanel","selectCategory","setExpanded","setSearchFiltersOpen","setShortsMode","setShortsNavigation","setSurfaceAccessible","setTimeout","settleControlTransitions","shortsContext","shortsControls","shortsFeedTrack","shortsFormatOrder","shortsModal","shortsModalControls","shortsPlayer","shortsSearch","shortsState","shortsTab","startControlMerge","startShortsSplit","startShortsToolbarTransition","startWatchZoom","stopIndicatorPickup","stopShortsSeek","syncCategoryIndicator","syncMediaPresentation","syncPages","syncSearchSurfaces","syncShortsSearchAccess","syncSortButton","syncTabIndicator","tabBar","tabButtons","tabSelection","trigger","videoDetails","videoModal","videoPip","videoPipExpand","videoPlayer","videoPreview","watchBarGeometry","watchBarTiming","watchFlightEase","watchReturnBarGeometry","watchState","window"])
    if(!Object.hasOwn(deps,name))throw Error('Missing runtime dependency: '+name);
  register(runtime.createRendererController(deps));
  register(runtime.createIndicatorsController(deps));
  register(runtime.createTransitionsController(deps));
  register(runtime.createWatchTransitionsController(deps));
  register(runtime.createComponentsController(deps));
  register(runtime.createWatchModalController(deps));
  register(runtime.createShortsModalController(deps));
  register(runtime.createGesturesController(deps));
  register(runtime.createInteractionController(deps));
  register(runtime.createMediaPresentationController(deps));
  const routeController=createRouteController(deps);
  register(routeController);
  register({isClosingNotifications:()=>routeController.closingNotifications,reportLayerErrors:()=>layerController.validate()});
  register(features.createVideoCardsFeature(deps));
  register(features.createFeedFeature(deps));
  register(features.createSearchFeature({...deps,state:searchState}));
  register(features.createShortsFeature({...deps,state:shortsState}));
  register(features.createNotificationsFeature(deps));
  register(features.createWatchFeature(deps));
  verify();

  let started=false;
  function start(){
    if(started)return;
    started=true;
    actions.renderScreenState();
    actions.initControlInteractions();
    actions.initSearchInput();
    actions.initCategoryIndicator();
    actions.initCategoryButtons();
    actions.initSearchKeyboardAndSwipe();
    actions.initSearchSwipeCleanup();
    actions.initNotifications();
    actions.initCategoryTriggerGestures();
    actions.initCategoryOptionGestures();
    actions.initGlobalEscape();
    actions.initTabGestures();
    actions.initTabResize();
    actions.initTouchShields();
    actions.initEdgeBackGesture();
    actions.initVideoDrag();
    actions.initVideoResize();
    actions.initPipDrag();
    actions.initPipActions();
    actions.initFeedSwipe();
    actions.initFeedSwipeCleanupAndInitialCards();
    feedNavigation.rebase(dom.feed.scrollTop);
    actions.initFeedScroll();
    actions.initShortsSearch();
    actions.initShortsSplitResize();
    actions.initShortsProgress();
    actions.initShortsSubscribe();
    actions.initShortsActions();
    actions.initShortsFramesAndSwipe();
    actions.initShortsWheelAndKeys();
    actions.reportLayerErrors();
  }
  return Object.freeze({start,snapshot:()=>({route:navigation.snapshot(),layout:{...layoutState},media:mediaSession.snapshot()})});
}
