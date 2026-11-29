// Native regression: temporary search → other root is a single route change.
function verify({createRouteController,createNavigation,createMediaSession,createPlaybackCoordinator},assert){
  function fixture(root){
    const navigation=createNavigation();navigation.selectRoot(root);
    const session=createMediaSession(),coordinator=createPlaybackCoordinator(session);
    session.load({title:'saved video'});session.seek(42);coordinator.requestPip(true);
    const trace=[],snapshots=[];
    function element(tab){
      const attrs={};
      return {dataset:{tab},hidden:false,inert:false,getAttribute:k=>attrs[k],setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k],
        focus(){trace.push('focus:'+tab)},blur(){}};
    }
    const tabs=['home','shorts','settings','search'].map(element),[home,shortsTab,settings,searchTab]=tabs;
    tabs.find(t=>t.dataset.tab===root).setAttribute('aria-current','page');
    const searchState={submittedSearchQuery:'saved',searchBrowseScroll:15,searchKeyboardOpen:false,searchEditOrigin:null};
    const searchInput=element('input'),searchResults={scrollTop:15},picker=element('picker'),feed=element('feed'),sectionPanel=element('section');
    const layoutState={shortsExpanded:true,searchFiltersOpen:false};
    const screen={classList:{contains:k=>k==='is-shorts'?navigation.root==='shorts':k==='is-shorts-nav-open'&&layoutState.shortsExpanded,add(){}}};
    function sample(label){
      const state=coordinator.resolve(navigation.snapshot());
      snapshots.push({label,root:navigation.root,searching:navigation.searching,owner:state.owner,pip:state.pipVisible});
    }
    const noop=()=>{};
    const route=createRouteController({navigation,screen,tabButtons:tabs,shortsTab,searchTab,
      tabBar:{querySelector:()=>tabs.find(t=>t.getAttribute('aria-current')==='page')},picker,feed,sectionPanel,
      layoutState,searchState,searchInput,searchResults,settingsFeature:{render(){trace.push('settings')}},
      captureToolbar:()=>({}),settleControlTransitions:noop,cancelGesture:noop,setExpanded:noop,setSearchFiltersOpen:noop,
      resetShortsFeedGesture:noop,stopShortsSeek:noop,syncShortsSearchAccess:noop,rebaseSearchNavigation:noop,
      captureShortsSplitTargets:()=>null,captureShortsSplitSource:()=>null,finishShortsToolbarTransition:noop,
      captureShortsToolbar(previous){trace.push('capture-shorts:'+previous);return {}},
      startShortsToolbarTransition:()=>trace.push('shorts-toolbar'),startShortsSplit:noop,
      cancelCategorySwipe:noop,resetFeedNavigation:()=>sample('feed-reset'),
      setShortsMode(active,previous){trace.push('shorts-mode:'+active+':'+previous);sample('shorts-mode')},
      setShortsNavigation:noop,renderScreenState:()=>sample('render'),
      syncTabIndicator:noop,syncPages(){sample('sync');for(const el of [feed,picker,sectionPanel])el.inert=navigation.searching},
      animateSearchTransition:(_,active)=>trace.push('search-transition:'+active)});
    return {route,navigation,session,coordinator,trace,snapshots,home,shortsTab,settings,searchTab,searchState,searchResults,searchInput,feed,picker,sectionPanel,layoutState};
  }
  const roots=['home','shorts','settings'];
  const pairs=roots.flatMap(origin=>roots.filter(destination=>destination!==origin).map(destination=>[origin,destination]));
  for(const [origin,destination] of pairs)for(const stage of ['results','suggestions']){
    const f=fixture(origin);
    f.route.activateTab(f.searchTab);
    f.navigation.setSearchStage(stage);
    f.searchResults.scrollTop=63;f.searchInput.value='unsent';
    f.trace.length=0;f.snapshots.length=0;
    f.route.activateTab(destination==='shorts'?f.shortsTab:f[destination]);
    assert(f.navigation.root===destination&&!f.navigation.searching,'destination root committed');
    assert(f.snapshots.length>0&&f.snapshots.every(s=>s.searching||s.root===destination),'no intermediate restored origin');
    assert(f.snapshots.every(s=>s.searching||s.owner===(destination==='shorts'?'shorts':'watch')),'media owner follows destination directly');
    assert(!f.trace.some(x=>x.startsWith('capture-shorts:')||x==='shorts-toolbar'),'no animation from hidden toolbar');
    assert(!f.trace.includes('search-transition:false'),'route commits without an animation callback');
    assert(!f.feed.inert&&!f.picker.inert&&!f.sectionPanel.inert,'destination surfaces unlocked');
    assert(f.searchState.searchBrowseScroll===63&&f.searchInput.value==='saved','search state retained');
    assert(f.session.snapshot().position===42,'media position retained');
    if(origin==='shorts')assert(f.trace.includes('shorts-mode:false:true'),'underlying Shorts lifecycle still stopped');
  }
  // Direct root selection has no temporary route and never visits a third
  // root or restores the source after the destination has been committed.
  for(const [origin,destination] of pairs){
    const f=fixture(origin);
    f.route.activateTab(destination==='shorts'?f.shortsTab:f[destination]);
    assert(f.navigation.root===destination&&!f.navigation.searching,'direct root committed');
    assert(f.snapshots.length>0&&f.snapshots.every(s=>!s.searching&&(s.root===origin||s.root===destination)),'direct transition has no intermediate root');
    const committed=f.snapshots.findIndex(s=>s.root===destination);
    assert(committed>=0&&f.snapshots.slice(committed).every(s=>s.root===destination),'never restore source after commit');
    assert(f.snapshots.slice(committed).every(s=>s.owner===(destination==='shorts'?'shorts':'watch')),'direct target owns media');
    assert(f.session.snapshot().position===42,'direct transition preserves media');
  }
  for(const root of roots){
    const f=fixture(root);
    f.route.activateTab(f.searchTab);
    f.route.activateTab(root==='shorts'?f.shortsTab:f[root]);
    assert(f.navigation.root===root&&!f.navigation.searching,'selecting original root is back');
  }
  const back=fixture('shorts');back.route.activateTab(back.searchTab);back.snapshots.length=0;back.trace.length=0;
  back.route.setSearching(false);
  assert(back.navigation.root==='shorts'&&!back.navigation.searching&&back.layoutState.shortsExpanded,'explicit back restores original Shorts layout');
  assert(!back.trace.some(x=>x.startsWith('shorts-mode:')),'back does not restart original Shorts');
  const same=fixture('shorts');same.route.activateTab(same.searchTab);same.trace.length=0;same.route.activateTab(same.shortsTab);
  assert(!same.navigation.searching&&same.navigation.root==='shorts'&&!same.trace.some(x=>x.startsWith('shorts-mode:')),'same root selection is back');
}

(async()=>{
  const assert=require('node:assert/strict');
  const {createRouteController}=await import('../js/navigation/controller.mjs');
  const {createNavigation}=await import('../js/core/navigation.mjs');
  const {createMediaSession,createPlaybackCoordinator}=await import('../js/core/media.mjs');
  verify({createRouteController,createNavigation,createMediaSession,createPlaybackCoordinator},assert);
  console.log('root navigation contract: all six direct pairs, search results and suggestions, back and media passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
