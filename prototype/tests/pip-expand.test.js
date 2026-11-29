const assert=require('node:assert/strict');

(async()=>{
  const {createWatchModalController}=await import('../js/runtime/watchModal.mjs');
  const {createNavigation}=await import('../js/core/navigation.mjs');
  const navigation=createNavigation();
  const trace=[];
  const noop=()=>{};
  const videoPip={hidden:false,inert:false};
  const videoModal={inert:true,setAttribute:noop,focus(){trace.push('focus')}};
  const media={video:{title:'test'},position:42,revision:8,playing:true};
  const controller=createWatchModalController({
    navigation,videoPip,videoModal,watchState:{},searchState:{},
    mediaSession:{snapshot:()=>media},
    playbackCoordinator:{requestPip(value){trace.push(value);videoPip.hidden=!value}},
    lockBackgroundLayers:()=>[],cancelCategorySwipe:noop,cancelGesture:noop,cancelTabGesture:noop,
    renderScreenState(){trace.push(navigation.snapshot().modal.phase)}
  });
  controller.expandVideoPip();
  assert.deepEqual(trace,[false,'open','focus']);
  assert.equal(videoModal.inert,false);
  assert.equal(media.position,42);
  assert.equal(media.revision,8);
  navigation.dismissModal();
  controller.expandVideoPip();
  assert.equal(navigation.snapshot().modal,null,'hidden PiP cannot expand');
  console.log('PiP expands immediately with the same media session');
})().catch(error=>{console.error(error);process.exitCode=1});
