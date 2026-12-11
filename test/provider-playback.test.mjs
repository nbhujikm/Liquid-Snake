import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from '../src/application.mjs';
import {Net as DemoNet} from './support/demo-net.mjs';
import {normalizeCollection} from '../src/net/normalize.mjs';

const video=(id,tag)=>({id,kind:'video',title:'Title '+id,playbackContext:{params:tag??id},collectionContext:{params:tag??id}});
const short=id=>({id,kind:'short',title:'Title '+id});
class ProviderNet extends DemoNet {
  calls=[];
  fail=null;
  async request(source,op,value,signal){
    this.calls.push({source,op,value});
    if(source==='MEDIA'&&this.fail===(typeof value==='string'?value:value.id))throw Error('unavailable');
    const c=value?.context;
    if(c?.kind==='watch'){
      const next={VID1:'VID7',VID7:'VID8',VID8:'VID9'}[c.contentId];
      return {rows:[video('VID2'),video('VID3')],continuation:null,current:video(c.contentId),playback:{next:next?video(next,'transition-'+next):null,previous:null,delaySeconds:0}};
    }
    if(c?.kind==='short_library')return {rows:[short('SHORT2'),short('SHORT3')],continuation:null};
    const result=await super.request(source,op,value,signal);
    return result;
  }
}
async function setup(net=new ProviderNet()){
  const app=await createApplication({getItem:()=>null,setItem:()=>{}},net);
  const command=(action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
  const run=(action,id,value)=>{const c=command(action,id);assert.ok(c,'Missing '+action);return app.control.activate(c,value);};
  return {...app,net,command,run};
}
const flush=()=>new Promise(r=>setImmediate(r));
const transient=feed=>feed.snapshot().containers.filter(c=>!c.permanent&&['watch','short_library'].includes(c.requestContext.kind));
test('provider recommendations replace the same dynamic PLAY container, not the source sequence',async()=>{
  const {feed,media,run,net}=await setup();
  const home=feed.collection('HOME');
  assert.equal((await run('PLAY','VID1')).accepted,true);
  await flush();
  const id=feed.activeContainer;
  assert.equal(feed.playContext.containerId,id);
  assert.equal(transient(feed).length,1);assert.ok(!feed.snapshot().containers.some(c=>c.id.startsWith('PLAY:QUEUE:')));
  await run('NEXT');await flush();
  assert.equal(media.session.id,'VID7');assert.equal(feed.activeContainer,id);assert.equal(feed.playContext.containerId,id);
  assert.equal(feed.collection(id).requestContext.contentId,'VID7');assert.deepEqual(feed.collection('HOME'),home);
  assert.equal(transient(feed).length,1);
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='watch').at(-1).value.context.providerContext.params,'transition-VID7');
  await run('PREVIOUS');await flush();assert.equal(media.session.id,'VID1');assert.equal(feed.activeContainer,id);
  await run('NEXT');await flush();assert.equal(media.session.id,'VID7');
  await run('STOP');assert.equal(feed.collection(id),null);
});
test('failed recommended transition retains the same confirmed library and retry advances it',async()=>{
  const {feed,media,run,net}=await setup();
  await run('PLAY','VID1');await flush();
  const id=feed.activeContainer;const previous=feed.collection(id);
  net.fail='VID7';assert.equal((await run('NEXT')).accepted,false);
  assert.equal(media.session.id,'VID1');assert.deepEqual(feed.collection(id),previous);
  assert.equal(transient(feed).length,1);
  net.fail=null;assert.equal((await run('RETRY_STREAM')).accepted,true);await flush();
  assert.equal(media.session.id,'VID7');assert.equal(feed.activeContainer,id);
});
test('provider Shorts retains one paginated sequence and restores ordinary dynamic PLAY',async()=>{
  const {feed,media,run,net}=await setup();
  await run('PLAY','VID1');await flush();const saved=feed.playContext;
  await run('BACK');await run('SHORTS');await flush();const shortId=feed.playContext.containerId;
  assert.equal(feed.playContext.containerId,shortId);
  await run('NEXT');await flush();assert.equal(media.session.id,'SHORT2');
  assert.equal(feed.playContext.containerId,shortId);
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='short_library').length,0);
  await run('HOME');await flush();assert.equal(media.session.id,'VID1');assert.deepEqual(feed.playContext,saved);
  assert.equal(shortId,'SHORTS');assert.ok(feed.collection(shortId));
  assert.ok(!feed.snapshot().containers.some(c=>c.id.startsWith('PLAY:QUEUE:')));
});
test('provider Short chosen from mixed search loads its own sequence once',async()=>{
  const {feed,media,run,net}=await setup();
  await run('SEARCH');await run('QUERY',undefined,'SHORT');await run('PLAY','SHORT1');await flush();
  const id=feed.playContext.containerId;
  assert.equal(feed.collection(id).requestContext.kind,'short_library');
  assert.equal(feed.playContext.containerId,id);
  await run('NEXT');await flush();
  assert.notEqual(media.session.id,'SHORT1');assert.equal(feed.playContext.containerId,id);
  assert.equal(net.calls.filter(c=>c.op==='collection'&&c.value?.context?.kind==='short_library').length,1);
  await run('BACK');assert.equal(feed.collection(id),null);
});
test('NET exposes provider transition independently of recommendation rows',()=>{
  const endpoint={watchEndpoint:{videoId:'abcdefghijk',params:'opaque',playlistId:'PL123',index:2}};
  const response={contents:{twoColumnWatchNextResults:{autoplay:{autoplay:{sets:[{mode:'NORMAL',autoplayVideo:endpoint}],countDownSecs:5}},secondaryResults:{secondaryResults:{results:[{videoRenderer:{videoId:'lmnopqrstuv',title:{simpleText:'Different recommendation'}}}]}}}}};
  const out=normalizeCollection(response,{kind:'watch',contentId:'12345678901'},{endpoint:'next',continuation:false});
  assert.equal(out.rows[0].id,'lmnopqrstuv');
  assert.equal(out.playback.next.id,'abcdefghijk');assert.equal(out.playback.next.collectionContext.index,2);
  assert.equal(out.playback.next.collectionContext.params,'opaque');assert.equal(out.playback.delaySeconds,5);
});
test('MEDIA advances on confirmed end; user can disable autoplay',async()=>{
  const oldDocument=globalThis.document,oldLocation=globalThis.location,oldYT=globalThis.YT;
  let player,app;
  globalThis.document={};globalThis.location={origin:'http://localhost:8082'};
  globalThis.YT={Player:class{
    constructor(_,options){this.options=options;this.id=options.videoId;player=this;queueMicrotask(()=>options.events.onReady());}
    mute(){}isMuted(){return true;}loadVideoById({videoId}){this.id=videoId;queueMicrotask(()=>this.emit(1));}
    emit(data){this.options.events.onStateChange({data});}getVideoData(){return {video_id:this.id};}getDuration(){return 10;}getCurrentTime(){return 0;}
    pauseVideo(){this.emit(2);}playVideo(){this.emit(1);}seekTo(){}destroy(){}
  }};
  try{
    app=await setup();app.media.attachSurface({isConnected:true,parentElement:{isConnected:false}});
    await app.run('PLAY','VID1');await flush();
    const id=app.feed.activeContainer;
    player.emit(0);
    for(let i=0;i<100&&app.media.session.id==='VID1';i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(app.media.session.id,'VID7');assert.equal(app.feed.activeContainer,id);
    await app.run('BACK');await app.run('SETTINGS');await app.run('AUTOPLAY',undefined,false);
    await app.run('HOME');await flush();
    player.emit(0);await new Promise(r=>setTimeout(r,50));
    assert.equal(app.media.session.id,'VID7');assert.equal(app.media.session.state,'ENDED');
    assert.equal(app.net.calls.filter(c=>c.source==='MEDIA').length,0);
  }finally{
    app?.media.detachSurface();app?.media.dispose();globalThis.document=oldDocument;globalThis.location=oldLocation;globalThis.YT=oldYT;
  }
});

test('no provider transition means no NEXT, even when GLOBAL has more videos',async()=>{
  class NoTransition extends ProviderNet {
    async request(source,op,value,signal){
      const result=await super.request(source,op,value,signal);
      if(value?.context?.kind==='watch'&&op==='collection')return {...result,playback:{next:null,previous:null,delaySeconds:null}};
      return result;
    }
  }
  const {feed,media,run,command}=await setup(new NoTransition());
  const home=feed.collection('HOME');
  assert.ok(home.contentIds.length>1);
  await run('PLAY','VID1');await flush();
  assert.equal(command('NEXT'),undefined);
  assert.equal(media.session.containerId,feed.playContext.containerId);
  assert.equal(Object.hasOwn(media.session,'queueId'),false);
  assert.equal(Object.hasOwn(feed.playContext,'queueId'),false);
  assert.deepEqual(feed.collection('HOME'),home);
  assert.equal(transient(feed).length,1);
  await run('STOP');
});
