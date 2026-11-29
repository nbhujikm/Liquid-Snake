// Run: node prototype/tests/tab-gesture.test.js
const fs=require('node:fs'),path=require('node:path');
const load=file=>fs.readFileSync(path.join(__dirname,'..','js',file),'utf8');
const source=[load('ui/indicators.js'),load('ui/gestures.js')].join('\n');
const scenario=`
const assert=(ok,label)=>{if(!ok)throw Error(label);};
let expanded=false,selected=1,heldTimer=null,pickup=null,tabGesture=null,activated=[],mergeStarts=0,clock=0;
const handlers={},classes=new Set(),buttonClasses=()=>({toggle(){},remove(){}});
const tabButtons=Array.from({length:4},(_,i)=>({
 dataset:{tab:['home','shorts','settings','search'][i]},classList:buttonClasses(),
 getBoundingClientRect(){return expanded?{left:24+i*70,width:68}:{left:24,width:i===1?44:0};},
 focus(){},addEventListener(){}
}));
const searchTab=tabButtons[3],tabSelection={style:{},getBoundingClientRect(){return{left:24,width:44};}};
let captured=false;
const tabBar={scrollLeft:0,getBoundingClientRect:()=>({left:20}),querySelector:()=>tabButtons[selected],
 classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)},contains:()=>true,
 setPointerCapture(){captured=true;},hasPointerCapture:()=>captured,releasePointerCapture(){captured=false;},
 addEventListener(k,fn){handlers[k]=fn;}};
const screen={clientWidth:420,classList:{contains:k=>k==='is-shorts'||(k==='is-shorts-nav-open'&&expanded)}};
const navigation={videoOpen:false,videoClosing:false,notificationsOpen:false,searching:false,resultsShown:false};
function isClosingNotifications(){return false;}\nconst searchKeyboardOpen=false,HOLD_TOLERANCE=10,TAB_HOLD_MS=50,TAB_TAP_MAX_MS=180,INDICATOR_PICKUP_MS=160;
const document={elementFromPoint:()=>({closest:()=>tabButtons[1]}),addEventListener(){}},window={addEventListener(){}},performance={now:()=>clock};
const reduceMotion={matches:false};
function setTimeout(fn){heldTimer=fn;return 1;}function clearTimeout(){}
function cancelAnimationFrame(){pickup=null;}
function runControlFrames(args){pickup=args;args.onFrame(42);}
function setShortsNavigation(open){if(open&&!expanded)mergeStarts++;expanded=open;syncTabIndicator();}
function activateTab(target,toggle){activated.push(target.dataset.tab);if(target===tabButtons[1]&&!toggle)return;selected=tabButtons.indexOf(target);}
function event(x,y=0){return{isPrimary:true,button:0,pointerId:1,clientX:x,clientY:y};}
function left(){return Number(tabSelection.style.transform.match(/-?[0-9.]+/)[0]);}
function begin(x=44){clock=0;expanded=false;selected=1;syncTabIndicator();handlers.pointerdown(event(x));clock=50;heldTimer();}
initTabGestures();
begin();assert(expanded&&mergeStarts===1&&pickup,'hold uses shared merge and live pickup');assert(tabGesture.indicatorAbsolutePickup,'absolute pickup');
pickup.paint(1);assert(left()===4,'indicator approaches stationary finger clamped at first tab');
handlers.pointermove(event(139));assert(tabGesture.indicatorIndex===1&&left()!==74,'within Shorts attraction, indicator follows finger');
clock=300;handlers.pointerup(event(139));assert(activated.at(-1)==='shorts'&&selected===1&&left()===74&&!tabGesture&&!classes.has('is-selecting'),'same tab snaps');
begin();pickup.paint(1);clock=300;handlers.pointerup(event(44));assert(activated.at(-1)==='shorts'&&left()===74,'stationary hold does not navigate');
begin();handlers.pointermove(event(230));assert(tabGesture.indicatorIndex===2,'movement immediately takes control');clock=300;handlers.pointerup(event(300));assert(activated.at(-1)==='search'&&selected===3&&left()===214,'pointerup latest coordinate');
begin();handlers.pointermove(event(230));clock=300;handlers.pointerup(event(230));assert(activated.at(-1)==='settings'&&selected===2&&left()===144,'settings snap');
begin();handlers.pointermove(event(139));handlers.pointercancel(event(139));assert(selected===1&&left()===74&&!tabGesture,'cancel snaps');
begin();const count=mergeStarts;clock=90;handlers.pointerup(event(44));assert(expanded&&selected===1&&left()===74&&mergeStarts===count,'short tap after hold timer does not restart merge');
return 'tab gestures: live pickup, same-tab snap, stationary hold, final pointer, cancellation, quick tap passed';
`;
const {runWithCore}=require('./core-loader.cjs');
runWithCore(source+'\n'+scenario).then(console.log).catch(error=>{console.error(error);process.exitCode=1;});
