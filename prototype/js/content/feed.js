// Временный адаптер. Реализация: features/videoCards.mjs.
const videoCardsFeature=LiquidSnakeCore.createVideoCardsFeature({document,homePalettes,openVideo:(...args)=>openVideo(...args)});
function bindVideoCard(...args){return videoCardsFeature.bindVideoCard(...args);}
function createVideoCard(...args){return videoCardsFeature.createVideoCard(...args);}
// Временный адаптер. Реализация: features/feed.mjs.
const feedFeature=LiquidSnakeCore.createFeedFeature({document,window,performance,screen,feed,options,categoryButtons,homeVideoSamples,shortsFormatOrder,makeShortsTestFrame,createVideoCard:(...args)=>createVideoCard(...args),openShortsModal:(...args)=>openShortsModal(...args),navigation,reduceMotion,feedNavigation,getCategoryIndex:()=>categoryIndex,isClosingNotifications:()=>isClosingNotifications(),isTabGestureActive:()=>!!tabGesture,selectCategory:(...args)=>selectCategory(...args),CATEGORY_PAGE_MS});
function createShortsShelf(...args){return feedFeature.createShortsShelf(...args);}
function appendVideos(...args){return feedFeature.appendVideos(...args);}
function categorySwipeAvailable(...args){return feedFeature.categorySwipeAvailable(...args);}
function cancelCategorySwipe(...args){return feedFeature.cancelCategorySwipe(...args);}
function buildCategorySwipePage(...args){return feedFeature.buildCategorySwipePage(...args);}
function paintCategorySwipe(...args){return feedFeature.paintCategorySwipe(...args);}
function settleCategorySwipe(...args){return feedFeature.settleCategorySwipe(...args);}
function abortCategoryPointer(...args){return feedFeature.abortCategoryPointer(...args);}
function resetFeedNavigation(...args){return feedFeature.resetFeedNavigation(...args);}
function updateFeedNavigation(...args){return feedFeature.updateFeedNavigation(...args);}
function initFeedSwipe(...args){return feedFeature.initFeedSwipe(...args);}
function initFeedSwipeCleanupAndInitialCards(...args){return feedFeature.initFeedSwipeCleanupAndInitialCards(...args);}
function initFeedScroll(...args){return feedFeature.initFeedScroll(...args);}
function resetFeedCardSequence(...args){return feedFeature.resetFeedCardSequence(...args);}
