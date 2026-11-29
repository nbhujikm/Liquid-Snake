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
    if(expanded){
      assert(!f.groups.length&&!f.classes.has('is-shorts-search-merging'),'expanded bar remains live; no accessory merge');
      assert(f.searchInput.value==='saved'&&f.searchResults.scrollTop===37,'search retained');
      f.route.setSearching(false);
      assert(!f.navigation.searching&&f.navigation.root==='shorts','expanded return retains root');
      continue;
    }
    assert(f.groups.length===1&&f.classes.has('is-shorts-search-merging'),'compact root search starts shared mesh');
    const g=f.groups[0];
    assert(g.options.host===f.host&&g.options.axis===(expanded?'y':'x'),'correct physical layer and axis');
    assert(g.targets.length===(expanded?2:3)&&g.single.rect.width===380&&g.targets[0].rect.width===(expanded?380:51),'capture separated source and final bar');
    assert(f.frames[0]===0,'reverse starts at separated geometry');
    if(!expanded)assert(g.targets[0].copy.from==='shorts','root split uses Shorts icon');
    assert(f.searchInput.value==='saved'&&f.searchResults.scrollTop===37&&f.layoutState.shortsExpanded===expanded,'saved search and Shorts layout retained');
    f.finish();assert(f.frames.at(-1)===1&&!f.classes.has('is-shorts-search-merging')&&!f.classes.has('is-shorts-search-handoff')&&f.removed.length===1,'atomic cleanup');
    assert(f.trace.indexOf('flush:bottom-navigation')<f.trace.indexOf('remove-mesh'),'live opacity committed first');
    f.route.setSearching(false);
    assert(!f.navigation.searching&&f.navigation.root==='shorts'&&f.shortsTab.getAttribute('aria-current')==='page','return restores Shorts');
  }
  const quick=fixture();quick.route.activateTab(quick.searchTab);quick.route.setSearching(false);
  assert(quick.removed.length===1&&!quick.classes.has('is-shorts-search-merging')&&!quick.navigation.searching,'interruption cleans mesh');
  const fallback=fixture(false,false,'shorts',true);fallback.route.activateTab(fallback.searchTab);
  assert(fallback.navigation.searching&&fallback.trace.includes('flush:bottom-navigation')&&!fallback.classes.has('is-shorts-search-merging')&&!fallback.classes.has('is-shorts-search-handoff'),'missing mesh reveals bar without fade');
  const reduced=fixture(false,true);reduced.route.activateTab(reduced.searchTab);
  assert(reduced.navigation.searching&&!reduced.groups.length&&!reduced.classes.has('is-shorts-search-merging'),'reduced motion no proxy');
  const home=fixture(false,false,'home');home.route.activateTab(home.searchTab);
  assert(home.navigation.searching&&!home.groups.length,'ordinary search unchanged');
  const modal=fixture(false,false,'home');modal.navigation.presentModal('shorts');modal.navigation.setModalPhase('open');
  modal.route.activateTab(modal.searchTab);
  assert(typeof modal.modalCallback==='function'&&modal.navigation.searching&&!modal.navigation.shortsModal&&modal.groups.length===1,'modal goes directly to search');
  assert(modal.groups[0].targets[0].copy.from==='home','modal split uses home icon');modal.finish();
  for(const origin of ['home','shorts','settings']){
    const n=createNavigation();n.selectRoot(origin);n.beginSearch();n.presentModal('shorts');n.setModalPhase('open');
    assert(n.shortsOrigin===origin&&!n.searching,'modal remembers underlying root, suspends search');
    n.setModalPhase('closing');assert(n.searching&&n.resultsShown,'Back restores search destination');n.dismissModal();
    assert(n.root===origin&&n.searching,'search restored on close');
    n.presentModal('shorts');n.setModalPhase('open');n.dismissModal({restoreSearch:false});
    assert(!n.searching&&n.root===origin,'explicit choice discards suspended search');
    const f=fixture(false,false,origin);f.navigation.presentModal('shorts');f.navigation.setModalPhase('open');f.route.activateTab(f.searchTab);
    assert(f.groups[0].targets[0].copy.from===origin,'compact animation uses actual origin');f.finish();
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
  console.log('root Shorts search: shared reverse mesh, both layouts, atomic handoff, fallback, cancellation and modal isolation passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
