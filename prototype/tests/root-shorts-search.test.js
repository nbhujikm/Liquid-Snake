// Native regression for the root Shorts → temporary search transition.
function verify({createRouteController,createTransitionsController,createNavigation},assert){
  function fixture(expanded=false,reduced=false,root='shorts',meshUnavailable=false){
    const navigation=createNavigation();navigation.selectRoot(root);
    const layoutState={shortsExpanded:expanded,searchCompact:false,searchFiltersOpen:false};
    const classes=new Set(),trace=[],frames=[],groups=[],removed=[];
    let pending=null,modalCallback=null;
    const screen={classList:{contains:k=>k==='is-shorts'?navigation.root==='shorts':classes.has(k),add:(...keys)=>keys.forEach(k=>classes.add(k)),remove:(...keys)=>keys.forEach(k=>classes.delete(k))}};
    function element(tab){
      const attrs={};
      return {dataset:{tab},style:{},getAttribute:k=>attrs[k],setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k],
        focus(){trace.push('focus:'+tab)},blur(){},animate(){},querySelector(){return null}};
    }
    const tabButtons=['home','shorts','settings','search'].map(element),[home,shortsTab,settings,searchTab]=tabButtons;
    tabButtons.find(t=>t.dataset.tab===root).setAttribute('aria-current','page');
    const bottomNavigation=element('bottom-navigation'),tabBar=element('bar'),tabSelection=element('selection'),shortsContext=element('context'),shortsSearch=element('search-circle');
    const host={},controlRect=el=>{
      const searching=navigation.searching;
      if(el===tabBar)return searching||expanded?{x:20,y:826,width:380,height:57}:{x:20,y:830,width:51,height:51};
      if(el===shortsContext)return expanded?{x:20,y:764,width:380,height:54}:{x:79,y:831,width:262,height:49};
      if(el===shortsSearch)return {x:349,y:830,width:51,height:51};
      return {x:0,y:0,width:48,height:48};
    };
    const trans=createTransitionsController({
      CONTROL_MOTION:{layout:360},reduceMotion:{matches:reduced},screen,bottomNavigation,tabBar,tabSelection,shortsContext,shortsSearch,shortsTab,
      getComputedStyle(el){
        assert(classes.has('is-shorts-search-handoff')&&!classes.has('is-shorts-search-merging'),'live style resolves without fade');
        trace.push('flush:'+el.dataset.tab);return {opacity:'1',transform:'none'};
      },
      navigation,tabButtons,layerController:{activeControls:host},controlRect,cloneControlVisual:el=>({from:el.dataset.tab,querySelector(){return null}}),
      buildControlGroupMesh(single,targets,options){
        groups.push({single,targets,options});
        if(meshUnavailable)return null;
        return {pieces:[{remove(){
          assert(classes.has('is-shorts-search-handoff')&&!classes.has('is-shorts-search-merging'),'reveal live bar before removing mesh');
          assert(trace.includes('flush:bottom-navigation')&&trace.includes('flush:selection'),'commit final styles before removing mesh');
          trace.push('remove-mesh');removed.push('mesh');
        }}],paint:p=>frames.push(p)};
      },
      runControlFrames(args){pending=args;args.onFrame(17)},setTimeout:()=>1,clearTimeout(){},cancelAnimationFrame(){},
      syncTabIndicator(){trace.push('indicator')}
    });
    const searchState={submittedSearchQuery:'saved',searchBrowseScroll:37},searchResults={scrollTop:0},searchInput=element('input');
    const noop=()=>{};
    const route=createRouteController({
      navigation,layoutState,searchState,searchResults,searchInput,screen,tabButtons,shortsTab,searchTab,
      tabBar:{querySelector:()=>tabButtons.find(t=>t.getAttribute('aria-current')==='page')},
      closeShortsModal:(cb,opts)=>{assert(opts?.direct,'direct modal exit');modalCallback=cb;navigation.dismissModal({restoreSearch:false});tabButtons.forEach(t=>t.removeAttribute('aria-current'));tabButtons.find(t=>t.dataset.tab===navigation.root).setAttribute('aria-current','page');cb()},captureToolbar:()=>({}),cancelGesture:noop,setExpanded:noop,setSearchFiltersOpen:noop,setShortsMode:noop,syncTabIndicator:noop,
      resetShortsFeedGesture:noop,stopShortsSeek:noop,syncShortsSearchAccess:noop,syncPages:()=>trace.push('render'),
      animateSearchTransition:noop,rebaseSearchNavigation:noop,
      settleControlTransitions:trans.settleControlTransitions,captureShortsSplitTargets:trans.captureShortsSplitTargets,
      captureShortsSplitSource:trans.captureShortsSplitSource,startShortsSplit:trans.startShortsSplit
    });
    return {route,navigation,layoutState,classes,groups,frames,removed,trace,searchResults,searchInput,searchTab,shortsTab,host,
      finish(){pending.paint(1);pending.finish()},get modalCallback(){return modalCallback}};
  }
  for(const expanded of [false,true]){
    const f=fixture(expanded);
    f.route.activateTab(f.searchTab);
    assert(f.navigation.root==='shorts'&&f.navigation.searching&&f.navigation.resultsShown,'temporary search retains root');
    assert(!f.groups.length&&!f.frames.length,'search commits without an animation');
    assert(f.searchInput.value==='saved'&&f.searchResults.scrollTop===37,'query and scroll restored');
    assert(f.layoutState.shortsExpanded===expanded,'Shorts layout retained');
    f.route.setSearching(false);
    assert(!f.navigation.searching&&f.navigation.root==='shorts'&&f.shortsTab.getAttribute('aria-current')==='page','Back restores Shorts immediately');
  }
  const quick=fixture();
  quick.route.activateTab(quick.searchTab);
  quick.route.setSearching(false);
  assert(!quick.navigation.searching&&!quick.frames.length,'immediate reversal needs no cleanup');
  const home=fixture(false,false,'home');
  home.route.activateTab(home.searchTab);
  assert(home.navigation.searching&&!home.frames.length,'ordinary search unchanged');
  for(const origin of ['home','shorts','settings']){
    const n=createNavigation();n.selectRoot(origin);n.beginSearch();n.presentModal('shorts');n.setModalPhase('open');
    assert(n.shortsOrigin===origin&&!n.searching,'modal remembers underlying root, suspends search');
    n.setModalPhase('closing');assert(n.searching&&n.resultsShown,'Back restores search destination');n.dismissModal();
    assert(n.root===origin&&n.searching,'search restored on close');
    n.presentModal('shorts');n.setModalPhase('open');n.dismissModal({restoreSearch:false});
    assert(!n.searching&&n.root===origin,'explicit choice discards suspended search');
    const f=fixture(false,false,origin);f.navigation.presentModal('shorts');f.navigation.setModalPhase('open');f.route.activateTab(f.searchTab);
    assert(f.navigation.root===origin&&f.navigation.searching&&!f.navigation.shortsModal&&!f.frames.length,'direct exit opens search from actual origin');
    const expanded=fixture(true,false,origin);expanded.navigation.presentModal('shorts');expanded.navigation.setModalPhase('open');expanded.route.activateTab(expanded.searchTab);
    assert(expanded.navigation.searching&&!expanded.groups.length,'expanded modal departure keeps live slider');
  }
}

(async()=>{
  const assert=require('node:assert/strict');
  const {createRouteController}=await import('../js/navigation/controller.mjs');
  const {createTransitionsController}=await import('../js/runtime/transitions.mjs');
  const {createNavigation}=await import('../js/core/navigation.mjs');
  verify({createRouteController,createTransitionsController,createNavigation},assert);
  console.log('root Shorts search: both layouts, direct navigation, instant reversal and modal isolation passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
