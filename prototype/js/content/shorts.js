// Временный адаптер. Реализация: features/shorts.mjs.
const shortsFeature=LiquidSnakeCore.createShortsFeature({document,window,performance,screen,shortsSearch,shortsTab,tabButtons,shortsPlayer,shortsControls,shortsContext,shortsProgress,shortsFill,shortsTrack,shortsFeedback,shortsFeedTrack,shortsSubscribe,shortsFilters,searchTab,navigation,isClosingNotifications:()=>isClosingNotifications(),shortsFormatOrder,makeShortsTestFrame,requestAnimationFrame:fn=>requestAnimationFrame(fn),cancelAnimationFrame:id=>cancelAnimationFrame(id),setTimeout:(fn,ms)=>setTimeout(fn,ms),clearTimeout:id=>clearTimeout(id),state:shortsFeatureState,finishShortsSplit:(...args)=>finishShortsSplit(...args),finishShortsNavReveal:(...args)=>finishShortsNavReveal(...args),captureShortsNavReveal:(...args)=>captureShortsNavReveal(...args),setLayoutState:(...args)=>setLayoutState(...args),syncTabIndicator:(...args)=>syncTabIndicator(...args),startShortsNavReveal:(...args)=>startShortsNavReveal(...args),renderScreenState:(...args)=>renderScreenState(...args),activateTab:(...args)=>activateTab(...args),finishShortsToolbarTransition:(...args)=>finishShortsToolbarTransition(...args),closeShortsModal:(...args)=>closeShortsModal(...args)});
function syncShortsSearchButton(...args){return shortsFeature.syncShortsSearchButton(...args);}
function syncShortsSearchAccess(...args){return shortsFeature.syncShortsSearchAccess(...args);}
function setShortsNavigation(...args){return shortsFeature.setShortsNavigation(...args);}
function paintShortsProgress(...args){return shortsFeature.paintShortsProgress(...args);}
function tickShorts(...args){return shortsFeature.tickShorts(...args);}
function stopShortsSeek(...args){return shortsFeature.stopShortsSeek(...args);}
function setShortsMode(...args){return shortsFeature.setShortsMode(...args);}
function seekShorts(...args){return shortsFeature.seekShorts(...args);}
function showShortsFeedback(...args){return shortsFeature.showShortsFeedback(...args);}
function clampShortsIndex(...args){return shortsFeature.clampShortsIndex(...args);}
function shortsSwipeStep(...args){return shortsFeature.shortsSwipeStep(...args);}
function paintShortsFeed(...args){return shortsFeature.paintShortsFeed(...args);}
function renderShortsClipActions(...args){return shortsFeature.renderShortsClipActions(...args);}
function collapseShortsNavigationForScroll(...args){return shortsFeature.collapseShortsNavigationForScroll(...args);}
function changeShortsClip(...args){return shortsFeature.changeShortsClip(...args);}
function resetShortsFeedGesture(...args){return shortsFeature.resetShortsFeedGesture(...args);}
function onShortsWheel(...args){return shortsFeature.onShortsWheel(...args);}
function initShortsSearch(...args){return shortsFeature.initShortsSearch(...args);}
function initShortsSplitResize(...args){return shortsFeature.initShortsSplitResize(...args);}
function initShortsProgress(...args){return shortsFeature.initShortsProgress(...args);}
function initShortsSubscribe(...args){return shortsFeature.initShortsSubscribe(...args);}
function initShortsActions(...args){return shortsFeature.initShortsActions(...args);}
function initShortsFramesAndSwipe(...args){return shortsFeature.initShortsFramesAndSwipe(...args);}
function initShortsWheelAndKeys(...args){return shortsFeature.initShortsWheelAndKeys(...args);}
function syncTabAccessibility(...args){return shortsFeature.syncTabAccessibility(...args);}
