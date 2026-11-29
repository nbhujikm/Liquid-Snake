// Native regression: top category and bottom tab selection use the same timing and resolver.
function verify({createGesturesController,createIndicatorsController,createComponentsController,gestureMath,GESTURE_TOKENS},assert){
  let clock=0,timer=null,pickup=null,captured=false,hit=null;
  const selected=[],classes=new Set(),gestureState={categoryIndex:0,gesture:null,suppressCategoryOptionClick:false};
  const categoryButtons=[0,1,2,3].map(i=>({
    handlers:{},classList:{toggle(){},remove(){}},textContent:'category '+i,
    addEventListener(k,fn){this.handlers[k]=fn},
    closest(){return this},
    getBoundingClientRect(){return {left:i*80-options.scrollLeft,width:78}}
  }));
  const options={hidden:false,scrollLeft:0,clientWidth:320,handlers:{},
    classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)},
    addEventListener(k,fn){this.handlers[k]=fn},getBoundingClientRect(){return{left:0}},
    setPointerCapture(){captured=true},hasPointerCapture(){return captured},releasePointerCapture(){captured=false}};
  const trigger={handlers:{},focus(){},addEventListener(k,fn){this.handlers[k]=fn},setPointerCapture(){captured=true},hasPointerCapture(){return captured},releasePointerCapture(){captured=false}};
  const categorySelection={style:{},getBoundingClientRect(){return{left:gestureState.categoryIndex*80-options.scrollLeft,width:78}}};
  const document={elementFromPoint:()=>hit,addEventListener(){}},window={addEventListener(){}},performance={now:()=>clock};
  const setTimeout=(fn,delay)=>{assert(delay===GESTURE_TOKENS.hold,'shared hold duration');timer=fn;return 1},clearTimeout=()=>{timer=null};
  const selectCategory=index=>{selected.push(index);gestureState.categoryIndex=index;options.hidden=true};
  const indicators=createIndicatorsController({INDICATOR_PICKUP_MS:160,cancelAnimationFrame(){pickup=null},
    categoryButtons,categorySelection,gestureMath,gestureState,options,reduceMotion:{matches:false},
    runControlFrames(args){pickup=args;args.onFrame(7)}});
  const gestures=createGesturesController({HOLD_MS:GESTURE_TOKENS.hold,HOLD_TOLERANCE:GESTURE_TOKENS.tolerance,
    SWIPE_DISTANCE:GESTURE_TOKENS.swipe,TAB_TAP_MAX_MS:GESTURE_TOKENS.tapMax,
    beginIndicatorPickup:indicators.beginIndicatorPickup,stopIndicatorPickup:indicators.stopIndicatorPickup,
    followCategoryPointer:indicators.followCategoryPointer,highlightCategory:indicators.highlightCategory,
    gestureMath,gestureState,categoryButtons,categorySelection,document,window,performance,
    options,trigger,picker:{contains:()=>true},setTimeout,clearTimeout,selectCategory,setExpanded:v=>{options.hidden=!v}});
  gestures.initCategoryTriggerGestures();gestures.initCategoryOptionGestures();
  // Test actual button click binding with the real component controller.
  const componentState={categoryIndex:0},componentCalls=[];
  const componentButtons=[0,1].map(i=>({textContent:'c'+i,handlers:{},addEventListener(k,fn){this.handlers[k]=fn},setAttribute(){}}));
  const compOptions={hidden:false};
  const comp=createComponentsController({categoryButtons:componentButtons,gestureState:componentState,options:compOptions,
    picker:{classList:{toggle(){}}},trigger:{setAttribute(){},querySelector(){return{}},focus(){}},feed:{replaceChildren(){},scrollTop:0},
    CONTROL_MOTION:{category:180},cancelCategorySwipe(){},captureCapsule(){return null},highlightCategory(){},resetFeedCardSequence(){},appendVideos(){componentCalls.push('feed')},resetFeedNavigation(){}});
  comp.initCategoryButtons();
  const event=(i,x=i*80+39)=>({isPrimary:true,button:0,pointerId:1,clientX:x,clientY:10,target:categoryButtons[i]});
  function begin(i){clock=0;options.hidden=false;options.scrollLeft=0;hit=categoryButtons[i];options.handlers.pointerdown(event(i))}
  function hold(){clock=GESTURE_TOKENS.hold;timer()}
  function end(i,t,x=i*80+39){clock=t;hit=categoryButtons[i];options.handlers.pointerup(event(i,x))}
  begin(3);end(3,20);assert(selected.at(-1)===3,'tap before hold selects');
  gestureState.categoryIndex=0;begin(3);hold();assert(pickup&&gestureState.gesture.indicatorIndex===0,'pickup begins at current category');
  end(3,90);assert(selected.at(-1)===3,'tap after hold timer selects pressed category, not unfinished pickup');
  gestureState.categoryIndex=0;begin(2);hold();pickup.paint(1);end(2,350);
  assert(selected.at(-1)===2,'stationary long hold confirms magnetic category');
  gestureState.categoryIndex=0;begin(1);hold();pickup.paint(1);options.handlers.pointermove(event(3));end(2,350);
  assert(selected.at(-1)===2,'latest release coordinate selects magnetic candidate');
  gestureState.categoryIndex=0;begin(2);options.handlers.pointermove(event(1));const n=selected.length;end(1,90);
  assert(selected.length===n&&options.scrollLeft>0&&!captured,'pre-hold horizontal scroll does not select');
  begin(2);hold();options.handlers.pointercancel(event(2));assert(selected.length===n&&!captured&&!classes.has('is-selecting'),'cancel clears selection');
  componentButtons[1].handlers.click({detail:1,pointerType:'mouse'});
  assert(componentState.categoryIndex===0&&!componentCalls.length,'pointer click does not commit twice');
  componentButtons[1].handlers.click({detail:0});
  assert(componentState.categoryIndex===1&&componentCalls.length===1,'keyboard click preserved');
  clock=0;options.hidden=true;trigger.handlers.pointerdown(event(0));clock=20;trigger.handlers.pointerup(event(0));
  assert(!options.hidden,'fast trigger tap opens');
  clock=0;trigger.handlers.pointerdown(event(0));clock=20;trigger.handlers.pointerup(event(0));
  assert(options.hidden,'expanded trigger tap closes');
}

(async()=>{
  const assert=require('node:assert/strict');
  const {createGesturesController}=await import('../js/runtime/gestures.mjs');
  const {createIndicatorsController}=await import('../js/runtime/indicators.mjs');
  const {createComponentsController}=await import('../js/runtime/components.mjs');
  const gestureMath=await import('../js/engine/gestures.mjs');
  const {GESTURE_TOKENS}=await import('../js/engine/tokens.mjs');
  verify({createGesturesController,createIndicatorsController,createComponentsController,gestureMath,GESTURE_TOKENS},assert);
  console.log('category gestures: shared tap/hold, live magnetic selection, scrolling, cancellation and keyboard passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
