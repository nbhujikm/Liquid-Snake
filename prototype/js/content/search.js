// Временный адаптер. Реализация: features/search.mjs.
const searchFeature=LiquidSnakeCore.createSearchFeature({document,window,performance,screen,searchInput,searchSuggestions,searchResults,searchLayer,searchResultsPage,searchPanel,searchTab,searchKeyboard,keyboardRows,searchFilterMenu,bottomNavigation,notificationButton,navigation,layoutState,searchNavigation,isClosingNotifications:()=>isClosingNotifications(),captureCapsule:(...args)=>captureCapsule(...args),animateCapsule:(...args)=>animateCapsule(...args),renderScreenState:(...args)=>renderScreenState(...args),syncSortButton:(...args)=>syncSortButton(...args),setLayoutState:(...args)=>setLayoutState(...args),animateSearchMorph:(...args)=>animateSearchMorph(...args),releaseSearchMorphDrag:(...args)=>releaseSearchMorphDrag(...args),cancelTabGesture:(...args)=>cancelTabGesture(...args),createVideoCard:(...args)=>createVideoCard(...args),sampleQueries,searchVideoSamples,TOOLBAR_MS,state:searchFeatureState});
function renderSuggestions(...args){return searchFeature.renderSuggestions(...args);}
function showSuggestions(...args){return searchFeature.showSuggestions(...args);}
function submitSearch(...args){return searchFeature.submitSearch(...args);}
function cancelSearchEditing(...args){return searchFeature.cancelSearchEditing(...args);}
function hideSearchKeyboard(...args){return searchFeature.hideSearchKeyboard(...args);}
function reopenSearchKeyboard(...args){return searchFeature.reopenSearchKeyboard(...args);}
function renderSearchKeyboard(...args){return searchFeature.renderSearchKeyboard(...args);}
function cancelSearchMorphDrag(...args){return searchFeature.cancelSearchMorphDrag(...args);}
function syncSearchSurfaces(...args){return searchFeature.syncSearchSurfaces(...args);}
function setSearchFiltersOpen(...args){return searchFeature.setSearchFiltersOpen(...args);}
function renderSearchVideos(...args){return searchFeature.renderSearchVideos(...args);}
function selectSearchFilter(...args){return searchFeature.selectSearchFilter(...args);}
function rebaseSearchNavigation(...args){return searchFeature.rebaseSearchNavigation(...args);}
function resetSearchNavigation(...args){return searchFeature.resetSearchNavigation(...args);}
function initSearchInput(...args){return searchFeature.initSearchInput(...args);}
function initSearchKeyboardAndSwipe(...args){return searchFeature.initSearchKeyboardAndSwipe(...args);}
function initSearchSwipeCleanup(...args){return searchFeature.initSearchSwipeCleanup(...args);}
function updateSearchNavigation(...args){return searchFeature.updateSearchNavigation(...args);}
