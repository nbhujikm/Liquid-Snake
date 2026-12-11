import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from '../src/application.mjs';
import {Net} from './support/demo-net.mjs';

async function setup(net=new Net(),pip=true){
  const app=await createApplication({getItem:()=>JSON.stringify({background:true,pip}),setItem:()=>{}},net);
  const command=(action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
  const run=(action,id,value)=>app.control.activate(command(action,id),value);
  return {...app,command,run};
}
const owned=feed=>feed.snapshot().containers.filter(c=>c.id.startsWith('WATCH:')||c.id.startsWith('PLAY:QUEUE:'));
function absent(feed,play){
  assert.equal(feed.collection(play.containerId),null);
  assert.equal(feed.collection(play.containerId),null);
  assert.equal(feed.collection(play.containerId+':COMMENTS'),null);
}
async function videoWithComments(app){
  await app.run('PLAY','VID1');await app.run('OPEN_COMMENTS');
  return app.feed.playContext;
}
test('STOP deletes entire PLAY tree, preserving GLOBAL and channel collections',async()=>{
  const app=await setup(),{feed,media,run,control}=app;
  const home=feed.collection();
  const play=await videoWithComments(app);
  await run('OPEN_CHANNEL','CHANNEL1');
  const channel=feed.collection();
  await run('STOP');
  absent(feed,play);
  assert.deepEqual(owned(feed),[]);
  assert.equal(feed.playContext,null);
  assert.equal(media.session,null);
  assert.deepEqual(feed.collection(),channel);
  assert.deepEqual(feed.collection('HOME'),home);
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.deepEqual(feed.collection(),home);
});
test('BACK keeps the entire PLAY with PiP enabled; disabling PiP removes it',async()=>{
  const app=await setup(),{feed,run}=app;
  const play=await videoWithComments(app);
  const watch=feed.collection(),comments=feed.collection(watch.id+':COMMENTS');
  await run('BACK');
  assert.deepEqual(feed.collection(watch.id),watch);
  assert.deepEqual(feed.collection(comments.id),comments);
  await run('SETTINGS');await run('PIP_ENABLED',undefined,false);
  absent(feed,play);
  assert.deepEqual(owned(feed),[]);
});
test('BACK with PiP disabled deletes recommendations, comments and queue',async()=>{
  const app=await setup(new Net(),false),{feed,run}=app;
  const play=await videoWithComments(app);
  await run('BACK');absent(feed,play);
  assert.deepEqual(owned(feed),[]);
  assert.equal(feed.activeContainer,'HOME');
});
test('NEXT replaces the contents of the same PLAY and deletes obsolete comments',async()=>{
  const app=await setup(),{feed,media,run}=app;
  const play=await videoWithComments(app);
  await run('NEXT');
  assert.equal(media.session.id,'VID2');
  assert.equal(feed.collection(play.containerId).requestContext.contentId,'VID2');
  assert.equal(feed.comments(play.containerId).open,false);
  assert.deepEqual(feed.comments(play.containerId).rows,[]);
  assert.equal(feed.playContext.containerId,play.containerId);
  assert.ok(feed.collection(play.containerId));
  await run('PREVIOUS');
  assert.equal(media.session.id,'VID1');
  assert.equal(feed.playContext.containerId,play.containerId);
  await run('STOP');
  assert.deepEqual(owned(feed),[]);
});
test('root Shorts reuses its cached collection and preserves ordinary PLAY on exit',async()=>{
  const app=await setup(),{feed,media,run}=app;
  const video=await videoWithComments(app);
  const watch=feed.collection(),comments=feed.collection(watch.id+':COMMENTS');
  await run('BACK');await run('SHORTS');
  const short=feed.playContext;
  await run('NEXT');await run('HOME');
  assert.equal(short.containerId,'SHORTS');assert.ok(feed.collection(short.containerId));
  assert.deepEqual(feed.playContext,video);
  assert.deepEqual(feed.collection(watch.id),watch);
  assert.deepEqual(feed.collection(comments.id),comments);
  assert.equal(media.session.id,'VID1');
  await run('STOP');
  assert.deepEqual(owned(feed),[]);
});
test('a rejected replacement removes only provisional PLAY and keeps confirmed PLAY',async()=>{
  class FailingNet extends Net{
    async request(source,operation,value,signal){
      if(source==='MEDIA'&&(typeof value==='string'?value:value.id)==='VID2')throw Error('stream unavailable');
      return super.request(source,operation,value,signal);
    }
  }
  const app=await setup(new FailingNet()),{feed,media,run}=app;
  const play=await videoWithComments(app);
  const before=owned(feed).map(c=>c.id).sort();
  assert.equal((await run('PLAY','VID2')).accepted,false);
  assert.equal(media.session.id,'VID1');
  assert.deepEqual(feed.playContext,play);
  assert.deepEqual(owned(feed).map(c=>c.id).sort(),before);
  assert.equal(feed.comments().rows.length,3);
});
test('late WATCH response after STOP cannot recreate any ended collection',async()=>{
  class LateNet extends Net{
    release;
    signal;
    async request(source,operation,value,signal){
      if(source==='FEED'&&value?.context?.kind==='watch'){
        this.signal=signal;
        await new Promise(resolve=>{this.release=resolve;});
      }
      return super.request(source,operation,value); // deliberately ignores abort
    }
  }
  const net=new LateNet(),{feed,media,run}=await setup(net);
  const pending=run('PLAY','VID1');
  for(let i=0;i<20&&!feed.playContext;i++)await Promise.resolve();
  assert.equal(media.session.id,'VID1');
  const play=feed.playContext;
  await run('STOP');
  assert.equal(net.signal.aborted,true);
  net.release();await pending;
  absent(feed,play);
  assert.deepEqual(owned(feed),[]);
});
test('Shorts from WATCH has independent queue even after source PLAY is deleted',async()=>{
  class MixedNet extends Net{
    async request(source,operation,value,signal){
      const response=await super.request(source,operation,value,signal);
      if(source==='FEED'&&operation==='collection'&&value.context.kind==='watch')
        return {...response,rows:[...response.rows,{id:'SHORT1',kind:'short',title:'Short 1'},{id:'SHORT2',kind:'short',title:'Short 2'}]};
      return response;
    }
  }
  const app=await setup(new MixedNet(),false),{feed,media,run,control}=app;
  const old=await videoWithComments(app);
  await run('PLAY','SHORT1');
  absent(feed,old);
  const short=feed.playContext;
  assert.equal(control.context,'SHORT_VIEW');
  assert.equal(feed.shortsView().active,true);
  assert.equal(feed.shortsView().id,'SHORT1');
  await run('NEXT');
  assert.equal(media.session.id,'SHORT2');
  assert.equal(feed.shortsView().id,'SHORT2');
  await run('BACK');
  absent(feed,short);
  assert.deepEqual(owned(feed),[]);
  assert.equal(control.context,'HOME');
});
