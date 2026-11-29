const assert=require('node:assert/strict');

(async()=>{
  const {createShortsModalController}=await import('../js/runtime/shortsModal.mjs');
  const {createNavigation}=await import('../js/core/navigation.mjs');
  const {edgeBackCompletes}=await import('../js/engine/gestures.mjs');
  const navigation=createNavigation(),shortsState={shortsClipIndex:0,shortsElapsed:9};
  const searchState={},searchResults={scrollTop:41};
  const trace=[],noop=()=>{};
  const shortsModal={hidden:true,inert:true,setAttribute:noop};
  const makeTab=tab=>({dataset:{tab},setAttribute:noop,removeAttribute:noop});
  const tabButtons=['home','shorts','settings','search'].map(makeTab);
  const controller=createShortsModalController({
    navigation,shortsState,searchState,searchResults,shortsModal,tabButtons,
    tabBar:{querySelector:()=>tabButtons[3]},shortsFormatOrder:[0,1],
    shortsPlayer:{focus(){trace.push('player focus')}},
    layerController:{mountShorts(){trace.push('mount')},restoreShorts(){trace.push('restore')}},
    lockBackgroundLayers:()=>[],restoreBackgroundLayers(){trace.push('unlock')},
    releaseSurfaceFocus(){trace.push('release focus')},
    cancelCategorySwipe:noop,cancelGesture:noop,cancelTabGesture:noop,setExpanded:noop,setShortsMode:noop,
    changeShortsClip(delta){shortsState.shortsClipIndex+=delta},
    paintShortsFeed:noop,paintShortsProgress:noop,resetShortsFeedGesture:noop,stopShortsSeek:noop,
    renderScreenState(){assert.equal(navigation.snapshot().modal.phase,'open')},
    syncPages(){assert.equal(navigation.snapshot().modal,null);assert(navigation.resultsShown);trace.push('render')}
  });
  const card={querySelector:()=>({}),focus(){trace.push('card focus')}};
  navigation.beginSearch();
  controller.openShortsModal(1,card);
  assert.equal(navigation.searching,false);
  assert.equal(searchState.searchBrowseScroll,41);
  assert.equal(shortsState.shortsClipIndex,1);
  controller.closeShortsModal();
  assert.deepEqual(trace,['mount','player focus','release focus','restore','unlock','render','card focus']);
  assert.equal(shortsModal.hidden,true);
  assert.equal(shortsModal.inert,true);
  assert.deepEqual(shortsState,{shortsClipIndex:0,shortsElapsed:9});
  assert(edgeBackCompletes(110,15,400,420));
  assert(edgeBackCompletes(45,3,75,420));
  assert(!edgeBackCompletes(20,1,80,420));
  assert(!edgeBackCompletes(120,180,200,420));
  assert(!edgeBackCompletes(-150,0,200,420));
  console.log('Shorts Back restores search, focus and playback state synchronously');
})().catch(error=>{console.error(error);process.exitCode=1});
