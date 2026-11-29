const assert=require('node:assert/strict');

(async()=>{
  const {createMediaPresentationController}=await import('../js/runtime/mediaPresentation.mjs');
  const {createApplicationState}=await import('../js/runtime/state.mjs');
  function fixture(){
    const {watchState}=createApplicationState();
    const handlers={},values=new Map(),captures=new Set();
    const videoPlayer={
      addEventListener(type,handler){handlers[type]=handler},
      setPointerCapture(id){captures.add(id)},
      hasPointerCapture:id=>captures.has(id),
      releasePointerCapture(id){captures.delete(id)}
    };
    const videoModal={style:{set transform(value){values.set('transform',value)},removeProperty:name=>values.delete(name)}};
    const dock=[];
    const classes=new Set();
    const controller=createMediaPresentationController({
      watchState,videoModal,videoPlayer,window:{addEventListener(){}},
      screen:{clientHeight:900,clientWidth:420,classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)}},
      navigation:{videoOpen:true},
      minimizeVideoPip(side){dock.push(side);controller.releaseVideoDrag()}
    });
    controller.initVideoDrag();
    const pointer=(type,x,y)=>handlers[type]({pointerId:1,isPrimary:true,button:0,clientX:x,clientY:y});
    return {pointer,values,captures,classes,dock,watchState};
  }
  const a=fixture(),b=fixture();
  a.pointer('pointerdown',150,100);
  a.pointer('pointermove',150,160);
  assert.equal(a.values.get('transform'),'translateY(60px)');
  assert(a.classes.has('is-video-dragging'));
  assert.equal(b.watchState.videoDrag,null);
  a.pointer('pointerup',150,160);
  assert.equal(a.values.size,0);
  assert.equal(a.captures.size,0);
  assert.deepEqual(a.dock,[]);
  a.pointer('pointerdown',150,100);
  a.pointer('pointermove',120,300);
  a.pointer('pointerup',120,300);
  assert.deepEqual(a.dock,[0]);
  assert.equal(a.values.size,0);
  b.pointer('pointerdown',150,100);
  b.pointer('pointermove',150,300);
  b.pointer('pointercancel',150,300);
  assert.deepEqual(b.dock,[]);
  assert.equal(b.values.size,0);
  assert.equal(b.captures.size,0);
  console.log('Video swipe drag, cancel, left snap and state isolation passed');
})().catch(error=>{console.error(error);process.exitCode=1});
