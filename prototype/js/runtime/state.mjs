// Domain state is allocated per application, never on window or globalThis.
export function createApplicationState(){
  return {
    searchState:Object.seal({submittedSearchQuery:'',searchEditOrigin:null,searchBrowseScroll:0,
      searchMorphProgress:0,searchMorphDrag:null,
      suppressSearchMorphClick:false,searchKeyboardOpen:false,searchKeyboardProgress:0}),
    gestureState:Object.seal({categoryIndex:0,gesture:null,suppressCategoryOptionClick:false,tabGesture:null}),
    watchState:Object.seal({videoOrigin:null,videoUnderlying:[],pipPosition:null,pipDrag:null,
      suppressPipClick:false,videoDrag:null}),
    shortsState:Object.seal({shortsElapsed:0,shortsClipIndex:0})
  };
}
