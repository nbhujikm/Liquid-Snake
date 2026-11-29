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
  "positionCategoryIndicator",
  "syncCategoryIndicator",
  "followCategoryPointer",
  "highlightCategory",
  "refreshCategoryIndicator",
  "positionTabIndicator",
  "syncTabIndicator",
  "resizeTabIndicator",
  "paintSearchMorph",
  "finishSearchMorph",
  "releaseSearchMorphDrag",
  "animateSearchMorph",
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
  "openShortsModal",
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
  "initGlobalEscape",
  "currentBackAction",
  "performBackAction",
  "activateTab",
  "applyRootTab",
  "restoreSearchOrigin",
  "setNotifications",
  "setSearching",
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
  const {GESTURE_TOKENS}=engine;
  const platform={document:documentRef,window:windowRef,performance:windowRef.performance,
    requestAnimationFrame:windowRef.requestAnimationFrame.bind(windowRef),
    cancelAnimationFrame:windowRef.cancelAnimationFrame.bind(windowRef),
    setTimeout:windowRef.setTimeout.bind(windowRef),clearTimeout:windowRef.clearTimeout.bind(windowRef),
    getComputedStyle:windowRef.getComputedStyle.bind(windowRef),ResizeObserver:windowRef.ResizeObserver};
  const constants={HOLD_MS:GESTURE_TOKENS.hold,HOLD_TOLERANCE:GESTURE_TOKENS.tolerance,
    SWIPE_DISTANCE:GESTURE_TOKENS.swipe,TAB_HOLD_MS:GESTURE_TOKENS.hold,TAB_TAP_MAX_MS:GESTURE_TOKENS.tapMax};
  const feedNavigation=core.createAdaptiveNavigation(()=>layoutState.feedCompact,compact=>actions.setLayoutState({feedCompact:compact}));
  const searchNavigation=core.createAdaptiveNavigation(()=>layoutState.searchCompact,compact=>actions.setLayoutState({searchCompact:compact}));
  const settingsFeature=features.createSettingsFeature({sectionTitle:dom.sectionTitle});
  const deps=Object.freeze({...dom,...core,...domModules,...engine,...data,...platform,...constants,...states,...actions,
    navigation,layoutState,mediaSession,playbackCoordinator,layerController,feedNavigation,searchNavigation,settingsFeature,
    shortsFormatOrder:Object.keys(data.shortsFormats),getCategoryIndex:()=>gestureState.categoryIndex,isTabGestureActive:()=>!!gestureState.tabGesture});
  register(runtime.createRendererController(deps));
  register(runtime.createIndicatorsController(deps));
  register(runtime.createTransitionsController(deps));

  register(runtime.createComponentsController(deps));
  register(runtime.createWatchModalController(deps));
  register(runtime.createShortsModalController(deps));
  register(runtime.createGesturesController(deps));
  register(runtime.createInteractionController(deps));
  register(runtime.createMediaPresentationController(deps));
  register(createRouteController(deps));
  register({reportLayerErrors:()=>layerController.validate()});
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
    actions.initPipDrag();
    actions.initPipActions();
    actions.initFeedSwipe();
    actions.initFeedSwipeCleanupAndInitialCards();
    feedNavigation.rebase(dom.feed.scrollTop);
    actions.initFeedScroll();
    actions.initShortsSearch();
    actions.initShortsProgress();
    actions.initShortsSubscribe();
    actions.initShortsActions();
    actions.initShortsFramesAndSwipe();
    actions.initShortsWheelAndKeys();
    actions.reportLayerErrors();
  }
  return Object.freeze({start,snapshot:()=>({route:navigation.snapshot(),layout:{...layoutState},media:mediaSession.snapshot()})});
}
