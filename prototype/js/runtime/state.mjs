// Domain state is allocated per application, never on window or globalThis.
export function createApplicationState(){
  return {
    searchState:Object.seal({submittedSearchQuery:'',searchEditOrigin:null,searchBrowseScroll:0,
      searchMorphProgress:0,searchMorphTarget:0,searchMorphFrame:0,searchMorphDrag:null,
      suppressSearchMorphClick:false,searchKeyboardOpen:false,searchKeyboardProgress:0,searchKeyboardTarget:0}),
    gestureState:Object.seal({categoryIndex:0,gesture:null,suppressCategoryOptionClick:false,tabGesture:null}),
    watchState:Object.seal({videoOrigin:null,videoUnderlying:[],videoFrame:0,videoMotionRunning:false,
      videoCloseRequested:false,watchMode:'',watchProgress:1,pipPosition:null,pipDrag:null,suppressPipClick:false,
      pipFlightVisual:null,pipFlightSource:null,pipCurrentRect:null,videoDrag:null,pipFlightOffset:{x:0,y:0},watchBarProfile:null}),
    shortsState:Object.seal({shortsElapsed:0,shortsClipIndex:0})
  };
}
