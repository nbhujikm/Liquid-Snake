// Compatibility facade, removed with the classical bootstrap in beta.2.
const routeController=LiquidSnakeCore.createRouteController({
  document, window, screen, tabButtons, shortsTab, searchTab, tabBar, picker, feed, sectionPanel, options, trigger, videoPip, notificationButton, notificationsBack, searchInput, searchResults, navigation, layoutState, settingsFeature, searchState:searchFeatureState, setTimeout:(fn,ms)=>setTimeout(fn,ms), clearTimeout:id=>clearTimeout(id),
  closeShortsModal:(...args)=>closeShortsModal(...args),
  closeVideo:(...args)=>closeVideo(...args),
  setSearchFiltersOpen:(...args)=>setSearchFiltersOpen(...args),
  cancelSearchEditing:(...args)=>cancelSearchEditing(...args),
  cancelGesture:(...args)=>cancelGesture(...args),
  setExpanded:(...args)=>setExpanded(...args),
  reopenSearchKeyboard:(...args)=>reopenSearchKeyboard(...args),
  cancelCategorySwipe:(...args)=>cancelCategorySwipe(...args),
  setShortsNavigation:(...args)=>setShortsNavigation(...args),
  captureShortsSplitSource:(...args)=>captureShortsSplitSource(...args),
  finishShortsToolbarTransition:(...args)=>finishShortsToolbarTransition(...args),
  captureShortsToolbar:(...args)=>captureShortsToolbar(...args),
  resetFeedNavigation:(...args)=>resetFeedNavigation(...args),
  setShortsMode:(...args)=>setShortsMode(...args),
  startShortsSplit:(...args)=>startShortsSplit(...args),
  renderScreenState:(...args)=>renderScreenState(...args),
  startShortsToolbarTransition:(...args)=>startShortsToolbarTransition(...args),
  syncTabIndicator:(...args)=>syncTabIndicator(...args),
  captureToolbar:(...args)=>captureToolbar(...args),
  syncPages:(...args)=>syncPages(...args),
  animateToolbar:(...args)=>animateToolbar(...args),
  settleControlTransitions:(...args)=>settleControlTransitions(...args),
  resetShortsFeedGesture:(...args)=>resetShortsFeedGesture(...args),
  stopShortsSeek:(...args)=>stopShortsSeek(...args),
  syncShortsSearchAccess:(...args)=>syncShortsSearchAccess(...args),
  animateSearchTransition:(...args)=>animateSearchTransition(...args),
  rebaseSearchNavigation:(...args)=>rebaseSearchNavigation(...args)
});
function isClosingNotifications(){return routeController.closingNotifications;}
function activateTab(...args){return routeController.activateTab(...args);}
function applyRootTab(...args){return routeController.applyRootTab(...args);}
function restoreSearchOrigin(...args){return routeController.restoreSearchOrigin(...args);}
function setNotifications(...args){return routeController.setNotifications(...args);}
function setSearching(...args){return routeController.setSearching(...args);}
