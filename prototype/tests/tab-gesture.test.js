// Native controller regression: gestures, indicators and same-tab routing.
function verify({createGesturesController,createIndicatorsController,createRouteController,createNavigation,gestureMath},assert){
  let expanded=false,selected=1,heldTimer=null,pickup=null,clock=0,mergeStarts=0;
  const gestureState={tabGesture:null},searchState={searchKeyboardOpen:false};
  const handlers={},classes=new Set(),activations=[],buttonClasses=()=>({toggle(){},remove(){}});
  const tabButtons=['home','shorts','settings','search'].map((tab,i)=>({
    dataset:{tab},classList:buttonClasses(),
    getBoundingClientRect(){return expanded?{left:24+i*70,width:68}:{left:24,width:i===1?44:0};},
    focus(){},addEventListener(){}
  }));
  const shortsTab=tabButtons[1],searchTab=tabButtons[3],tabSelection={style:{},getBoundingClientRect(){return {left:24,width:44}}};
  let captured=false;
  const tabBar={scrollLeft:0,getBoundingClientRect:()=>({left:20}),querySelector:()=>tabButtons[selected],
    classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)},contains:()=>true,
    setPointerCapture(){captured=true},hasPointerCapture:()=>captured,releasePointerCapture(){captured=false},
    addEventListener(k,fn){handlers[k]=fn}};
  const screen={clientWidth:420,classList:{contains:k=>k==='is-shorts'||(k==='is-shorts-nav-open'&&expanded)}};
  const navigation=createNavigation();navigation.selectRoot('shorts');
  const document={elementFromPoint:()=>({closest:()=>shortsTab}),addEventListener(){}};
  const window={addEventListener(){}},performance={now:()=>clock},reduceMotion={matches:false};
  const setTimeout=fn=>{heldTimer=fn;return 1},clearTimeout=()=>{},cancelAnimationFrame=()=>{pickup=null};
  function runControlFrames(args){pickup=args;args.onFrame(42)}
  function setShortsNavigation(open){if(open&&!expanded)mergeStarts++;expanded=open;indicators.syncTabIndicator()}
  // Same-tab activation runs through the real router. Other tabs record
  // their destination only: route switching is covered by route-controller.test.js.
  const route=createRouteController({navigation,screen,shortsTab,searchTab,searchState,setShortsNavigation,cancelCategorySwipe(){}});
  function activateTab(target,toggle){
    activations.push({tab:target.dataset.tab,toggle});
    if(target===shortsTab)route.activateTab(target,toggle);
    else selected=tabButtons.indexOf(target);
  }
  let gestures;
  const indicators=createIndicatorsController({INDICATOR_PICKUP_MS:160,cancelAnimationFrame,
    gestureMath,gestureState,reduceMotion,runControlFrames,tabBar,tabSelection,
    followTabPointer:(...args)=>gestures.followTabPointer(...args)});
  gestures=createGesturesController({HOLD_TOLERANCE:10,TAB_HOLD_MS:50,TAB_TAP_MAX_MS:180,
    activateTab,beginIndicatorPickup:indicators.beginIndicatorPickup,clearTimeout,document,gestureMath,gestureState,
    indicatorFromGesture:indicators.indicatorFromGesture,isClosingNotifications:()=>false,navigation,performance,
    positionTabIndicator:indicators.positionTabIndicator,screen,searchState,searchTab,setShortsNavigation,setTimeout,
    stopIndicatorPickup:indicators.stopIndicatorPickup,syncTabIndicator:indicators.syncTabIndicator,tabBar,tabButtons,tabSelection,window});
  function event(x,y=0){return {isPrimary:true,button:0,pointerId:1,clientX:x,clientY:y}}
  function left(){return Number(tabSelection.style.transform.match(/-?[0-9.]+/)[0])}
  function begin(x=44){clock=0;expanded=false;selected=1;indicators.syncTabIndicator();handlers.pointerdown(event(x));clock=50;heldTimer()}
  function release(x,t=300){clock=t;handlers.pointerup(event(x))}
  gestures.initTabGestures();
  begin();assert(expanded&&mergeStarts===1&&pickup,'hold uses shared merge and live pickup');
  assert(gestureState.tabGesture.indicatorAbsolutePickup,'absolute pickup');
  pickup.paint(1);assert(left()===4,'indicator approaches stationary finger');
  handlers.pointermove(event(139));
  assert(gestureState.tabGesture.indicatorIndex===1&&left()!==74,'live magnetic attraction');
  release(139);
  assert(activations.at(-1).tab==='shorts'&&activations.at(-1).toggle&&!expanded&&left()===4,'deliberate Shorts selection collapses to compact bar');
  assert(navigation.root==='shorts'&&!gestureState.tabGesture&&!classes.has('is-selecting')&&!captured,'same root and gesture cleanup');
  begin();pickup.paint(1);release(44);
  assert(!activations.at(-1).toggle&&expanded&&selected===1&&left()===74,'stationary hold stays expanded');
  begin();release(139);
  assert(!expanded&&activations.at(-1).toggle,'pointerup alone can confirm Shorts');
  begin();handlers.pointermove(event(230));handlers.pointermove(event(139));release(139);
  assert(!expanded&&activations.at(-1).toggle,'drag away and back confirms Shorts');
  begin();handlers.pointermove(event(230));assert(gestureState.tabGesture.indicatorIndex===2,'immediate movement');
  release(300);assert(activations.at(-1).tab==='search'&&selected===3&&left()===214,'latest pointerup coordinate');
  begin();handlers.pointermove(event(230));release(230);
  assert(activations.at(-1).tab==='settings'&&selected===2&&left()===144,'settings snap');
  begin();handlers.pointermove(event(139));const count=activations.length;handlers.pointercancel(event(139));
  assert(expanded&&selected===1&&left()===74&&!gestureState.tabGesture&&activations.length===count,'cancel keeps expanded bar without activation');
  begin();const merges=mergeStarts;release(44,90);
  assert(expanded&&selected===1&&left()===74&&mergeStarts===merges,'quick tap after hold timer does not restart merge');
  clock=0;expanded=false;selected=1;handlers.pointerdown(event(44));release(44,20);
  assert(expanded,'ordinary tap reveals bar');
  clock=0;handlers.pointerdown(event(139));release(139,20);
  assert(!expanded,'ordinary tap on expanded Shorts collapses bar');
}

(async()=>{
  const assert=require('node:assert/strict');
  const {createGesturesController}=await import('../js/runtime/gestures.mjs');
  const {createIndicatorsController}=await import('../js/runtime/indicators.mjs');
  const {createRouteController}=await import('../js/navigation/controller.mjs');
  const {createNavigation}=await import('../js/core/navigation.mjs');
  const gestureMath=await import('../js/engine/gestures.mjs');
  verify({createGesturesController,createIndicatorsController,createRouteController,createNavigation,gestureMath},assert);
  console.log('native tab gestures: deliberate Shorts collapse, stationary hold, pickup, navigation, cancellation and tap passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
