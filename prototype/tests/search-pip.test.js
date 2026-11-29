// Native regression: search over root Shorts must behave like ordinary search.
function verify({createNavigation,createMediaSession,createPlaybackCoordinator,createWatchModalController,createMediaPresentationController,createApplicationState,setSurfaceAccessible},assert){
  function fixture(root){
    const navigation=createNavigation();navigation.selectRoot(root);
    const mediaSession=createMediaSession(),playbackCoordinator=createPlaybackCoordinator(mediaSession);
    const {watchState,searchState}=createApplicationState();
    const document={activeElement:null};
    const videoPip={hidden:true,inert:true,style:{},ownerDocument:document,contains(el){return el===videoPipExpand},setAttribute(k,v){this[k]=v}};
    const videoPipExpand={focus(){document.activeElement=this},blur(){document.activeElement=null}};
    const screen={dataset:{},clientWidth:420,clientHeight:910,classList:{remove(){}}};
    const tabBar={querySelector(){return {focus(){document.activeElement=null}}}};
    const presentation=createMediaPresentationController({document,screen,navigation,mediaSession,playbackCoordinator,watchState,searchState,setSurfaceAccessible,videoPip,videoPipExpand,tabBar,isClosingNotifications:()=>false});
    const renderScreenState=()=>presentation.syncMediaPresentation();
    const watch=createWatchModalController({navigation,screen,watchState,videoPip,videoPipExpand,tabBar,playbackCoordinator,renderScreenState,resetWatchVisuals(){},restoreBackgroundLayers(){}});
    const check=(visible,owner,label)=>{
      const state=renderScreenState();
      assert(state.pipVisible===visible&&videoPip.hidden===!visible&&videoPip.inert===!visible&&videoPip['aria-hidden']===String(!visible),label+' DOM and coordinator agree');
      assert(screen.dataset.mediaOwner===owner,label+' media owner');
      return state;
    };
    function openVideo(title){
      playbackCoordinator.requestPip(false);mediaSession.load({title});mediaSession.seek(37);
      navigation.presentModal('video');navigation.setModalPhase('open');
      check(false,'watch','open watch');
    }
    function minimize(){
      navigation.setModalPhase('closing');check(false,'watch','closing watch');
      const revision=mediaSession.snapshot().revision;
      watch.finishWatchClose();
      assert(!navigation.snapshot().modal&&mediaSession.snapshot().revision===revision,'minimize retains session');
    }
    return {navigation,mediaSession,playbackCoordinator,searchState,videoPipExpand,document,check,openVideo,minimize};
  }
  for(const root of ['shorts','home','settings']){
    const f=fixture(root);f.navigation.beginSearch();f.openVideo('search result');f.minimize();
    f.check(true,'watch',root+' search minimized video');
    assert(f.document.activeElement===f.videoPipExpand,'focus transferred to visible PiP');
    assert(f.mediaSession.snapshot().position===37&&f.mediaSession.snapshot().playing,'position and playback retained');
    f.searchState.searchKeyboardOpen=true;f.navigation.setSearchStage('suggestions');
    f.check(false,'watch','keyboard hides PiP');
    f.searchState.searchKeyboardOpen=false;f.navigation.setSearchStage('results');
    f.check(true,'watch','keyboard dismissed');
    f.navigation.endSearch();
    if(root==='shorts'){
      const state=f.check(false,'shorts','return to root Shorts');
      assert(state.pipRequested&&!f.mediaSession.snapshot().playing&&f.mediaSession.snapshot().position===37,'Shorts suspends without discarding');
      f.navigation.beginSearch();f.check(true,'watch','reenter search restores PiP');
      f.navigation.endSearch();f.check(false,'shorts','Shorts again');
      f.navigation.selectRoot('home');f.check(true,'watch','other root restores PiP');
    }else f.check(true,'watch','ordinary root retains PiP');
    f.mediaSession.setPlaying(false);
    f.check(true,'watch','manual pause retains PiP');
    assert(!f.mediaSession.snapshot().playing,'manual pause preserved');
  }
  const f=fixture('home');
  f.navigation.presentModal('shorts');f.navigation.setModalPhase('open');f.check(false,'shorts','modal Shorts');
  f.navigation.setModalPhase('closing');f.check(false,'none','modal Shorts closing');
  f.navigation.dismissModal();f.navigation.beginSearch();f.openVideo('modal Shorts search result');f.minimize();
  f.check(true,'watch','search after modal Shorts');
  f.navigation.endSearch();f.navigation.presentModal('shorts');f.navigation.setModalPhase('open');f.check(false,'shorts','modal Shorts suspends PiP');
  f.navigation.setModalPhase('closing');f.check(false,'none','modal closing retains priority');
  f.navigation.dismissModal();f.check(true,'watch','modal dismissal restores PiP');
  f.playbackCoordinator.requestPip(false);f.mediaSession.stop();f.check(false,'none','closed PiP stays closed');
}

(async()=>{
  const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
  const {createNavigation}=await import('../js/core/navigation.mjs');
  const {createMediaSession,createPlaybackCoordinator}=await import('../js/core/media.mjs');
  const {createWatchModalController}=await import('../js/runtime/watchModal.mjs');
  const {createMediaPresentationController}=await import('../js/runtime/mediaPresentation.mjs');
  const {createApplicationState}=await import('../js/runtime/state.mjs');
  const {setSurfaceAccessible}=await import('../js/dom/layers.mjs');
  verify({createNavigation,createMediaSession,createPlaybackCoordinator,createWatchModalController,createMediaPresentationController,createApplicationState,setSurfaceAccessible},assert);
  const css=fs.readFileSync(path.join(__dirname,'..','css','shorts.css'),'utf8');
  assert(!/\.is-shorts[^{}]*\.video-pip\s*\{/.test(css),'Shorts CSS must not override coordinator visibility');
  console.log('search PiP: root and modal Shorts, keyboard, focus, media priority and CSS ownership passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
