// Native controller regression: PiP completion and cancellation use scoped state.
const assert=require('node:assert/strict');
function verify(createWatchTransitionsController,createApplicationState,assert){
  function fixture(from,offset){
    const {watchState}=createApplicationState();
    const visual={style:{},querySelector:()=>({style:{}})};
    const source={x:0,y:59,width:420,height:236.25};
    Object.assign(watchState,{watchProgress:from,pipFlightSource:source,pipFlightVisual:visual,pipFlightOffset:{...offset}});
    const frames=[];
    let finishes=0;
    const controller=createWatchTransitionsController({
      VIDEO_PIP_MS:300,watchState,screen:{clientWidth:420,clientHeight:910},
      videoModal:{style:{setProperty(){}}},cancelAnimationFrame(){},controlEase:t=>t,
      pipRect:()=>({x:232,y:710,width:168,height:94.5}),
      pipFlightGeometry:(src,dock,p,shift)=>{
        assert.equal(src,source);
        frames.push({p,offset:{...shift}});
        return {...src,p,q:1-p,offset:{...shift}};
      },
      runControlFrames({paint,onFrame,finish}){
        onFrame(7);paint(0);paint(.5);paint(1);finish();
      }
    });
    return {watchState,frames,run(target){controller.animateWatchPip(target,()=>finishes++);assert.equal(finishes,1);}};
  }
  const down=fixture(.75,{x:24,y:-16}),up=fixture(.25,{x:-8,y:12});
  down.run(0);
  assert.equal(down.frames.length,3);
  assert.deepEqual(down.frames.map(f=>f.offset),[{x:24,y:-16},{x:12,y:-8},{x:0,y:-0}]);
  assert.equal(down.watchState.watchProgress,0);
  assert.equal(down.watchState.videoMotionRunning,false);
  assert.deepEqual(up.watchState.pipFlightOffset,{x:-8,y:12});
  up.run(1);
  assert.equal(up.frames.length,3);
  assert.deepEqual(up.frames.map(f=>f.offset),[{x:-8,y:12},{x:-4,y:6},{x:-0,y:0}]);
  assert.equal(up.watchState.watchProgress,1);
  assert.equal(up.watchState.videoMotionRunning,false);
}

(async()=>{
  const {createWatchTransitionsController}=await import('../js/runtime/watchTransitions.mjs');
  const {createApplicationState}=await import('../js/runtime/state.mjs');
  verify(createWatchTransitionsController,createApplicationState,assert);
  console.log('native PiP transition: minimize, cancel and isolated offset passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
