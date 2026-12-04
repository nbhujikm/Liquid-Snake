import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from '../src/application.mjs';
import {Net} from '../src/net/net.mjs';

function storage(initial={}){
  const values=new Map(Object.entries(initial));
  return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
}
async function setup(backend=storage(),net=new Net()){
  const app=await createApplication(backend,net);
  const command=(action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
  const run=(action,id,value)=>app.control.activate(command(action,id),value);
  return {...app,command,run};
}

test('BACK has a single owner in every hierarchical context; no separate PIP command',async()=>{
  const {control,run,command}=await setup();
  assert.equal(command('BACK'),undefined);
  for(const open of [()=>run('SEARCH'),()=>run('OPEN_CHANNEL','CHANNEL1'),()=>run('PLAY','VID1')]){
    await open();
    const backs=control.snapshot().commands.filter(c=>c.action==='BACK');
    assert.equal(backs.length,1);
    assert.equal(backs[0].provider,'CONTROL');
    assert.equal(backs[0].target,'CONTROL');
    assert.equal(command('PIP'),undefined);
    await run('BACK');
    assert.equal(control.context,'HOME');
  }
});
test('navigation observers are not notified by command publication or media seek',async()=>{
  const {control,media,run}=await setup();
  const navigation=[],sessions=[];
  const offNav=control.subscribeNavigation((next,previous)=>navigation.push([previous.context,next.context]));
  const offMedia=media.subscribeSession(event=>sessions.push(event.type));
  await run('PLAY','VID1');
  assert.deepEqual(navigation,[['HOME','WATCH']]);
  assert.deepEqual(sessions,['play-settled']);
  await run('SEEK',undefined,35);
  await run('PAUSE');
  assert.equal(navigation.length,1);
  assert.equal(sessions.length,1);
  await run('BACK');
  assert.deepEqual(navigation.at(-1),['WATCH','HOME']);
  assert.equal(sessions.length,1);
  offNav();offMedia();
});
test('direct CONTROL navigation changes drive MEDIA and FEED independently of command executor',async()=>{
  const {control,feed,media}=await setup();
  assert.equal(control.selectRoot('SHORTS'),true);
  await control.navigationSettled();
  const queue=feed.playContext.queueId;
  assert.equal(media.session.kind,'short');
  assert.equal(control.selectRoot('HOME'),true);
  await control.navigationSettled();
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(queue),null);
});
test('PiP setting migrates old configuration, persists, and BACK closes ordinary session when disabled',async()=>{
  const backend=storage({'liquid-snake.MEDIA':JSON.stringify({background:false})});
  const {control,feed,media,run,command}=await setup(backend);
  assert.equal(media.config.pip,true);
  assert.equal(media.config.background,false);
  await run('SETTINGS');
  await run('PIP_ENABLED',undefined,false);
  assert.equal(media.config.pip,false);
  assert.deepEqual(JSON.parse(backend.getItem('liquid-snake.MEDIA')),{background:false,pip:false});
  assert.equal((await setup(backend)).media.config.pip,false);
  await run('HOME');
  await run('PLAY','VID1');
  const queue=feed.playContext.queueId;
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(queue),null);
  assert.equal(command('EXPAND'),undefined);
});
test('disabling PiP while ordinary video is minimized ends session immediately',async()=>{
  const {control,feed,media,run,command}=await setup();
  await run('PLAY','VID1');
  await run('BACK');
  const queue=feed.playContext.queueId;
  assert.equal(media.session.id,'VID1');
  await run('SETTINGS');
  await run('PIP_ENABLED',undefined,false);
  assert.equal(control.context,'SETTINGS');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(queue),null);
  assert.equal(command('EXPAND'),undefined);
  await run('PIP_ENABLED',undefined,true);
  await run('HOME');await run('PLAY','VID2');await run('BACK');
  assert.equal(media.session.id,'VID2');
  assert.ok(command('EXPAND'));
});
test('PiP disabled: opening a channel from WATCH cannot restore the ended session',async()=>{
  const {control,feed,media,run}=await setup();
  await run('SETTINGS');await run('PIP_ENABLED',undefined,false);
  await run('HOME');await run('PLAY','VID1');
  await run('OPEN_CHANNEL','CHANNEL1');
  assert.equal(feed.channel().id,'CHANNEL1');
  assert.equal(media.session,null);
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.equal(feed.activeContainer,'HOME');
});
test('PiP disabled: BACK cancels pending media and late response cannot resurrect session',async()=>{
  class LateNet extends Net{
    release;
    async request(source,operation,value,signal){
      if(source==='MEDIA')await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value);
    }
  }
  const net=new LateNet();
  const {control,feed,media,run}=await setup(storage({'liquid-snake.MEDIA':JSON.stringify({background:true,pip:false})}),net);
  const play=run('PLAY','VID1');
  assert.equal(typeof net.release,'function');
  await run('BACK');
  net.release();
  assert.equal((await play).results.MEDIA.accepted,false);
  assert.equal(control.context,'HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.snapshot().containers.filter(c=>c.id.startsWith('PLAY:QUEUE:')).length,0);
});
test('Shorts close independently of PiP configuration',async()=>{
  const {feed,media,run}=await setup(storage({'liquid-snake.MEDIA':JSON.stringify({background:true,pip:false})}));
  await run('SHORTS');await run('NEXT');await run('HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  await run('SEARCH');await run('QUERY',undefined,'SHORT');await run('PLAY','SHORT1');
  await run('BACK');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
});

test('PiP disabled: a Short opened from WATCH survives ending the ordinary video',async()=>{
  class MixedNet extends Net{
    async request(source,operation,value,signal){
      const result=await super.request(source,operation,value,signal);
      if(source==='FEED'&&operation==='collection'&&value.context.kind==='watch')
        return {...result,rows:[...result.rows,{id:'SHORT1',kind:'short',title:'Short 1'}]};
      return result;
    }
  }
  const {control,feed,media,run}=await setup(storage({'liquid-snake.MEDIA':JSON.stringify({background:true,pip:false})}),new MixedNet());
  await run('PLAY','VID1');
  const old=feed.playContext.queueId;
  assert.equal((await run('PLAY','SHORT1')).accepted,true);
  assert.equal(control.context,'SHORT_VIEW');
  assert.equal(media.session.kind,'short');
  assert.equal(feed.playContext.kind,'short');
  assert.equal(feed.collection(old),null);
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
});
test('PiP enabled: a Short opened from WATCH returns to the original ordinary session',async()=>{
  class MixedNet extends Net{
    async request(source,operation,value,signal){
      const result=await super.request(source,operation,value,signal);
      if(source==='FEED'&&operation==='collection'&&value.context.kind==='watch')
        return {...result,rows:[...result.rows,{id:'SHORT1',kind:'short',title:'Short 1'}]};
      return result;
    }
  }
  const {control,feed,media,run}=await setup(storage(),new MixedNet());
  await run('PLAY','VID1');await run('SEEK',undefined,42);await run('PAUSE');
  const original=media.session,play=feed.playContext;
  await run('PLAY','SHORT1');
  assert.equal(control.context,'SHORT_VIEW');
  assert.equal(media.session.kind,'short');
  await run('BACK');
  assert.equal(control.context,'WATCH');
  assert.deepEqual(media.session,original);
  assert.deepEqual(feed.playContext,play);
});
