import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from './support/test-application.mjs';
import { Net } from './support/demo-net.mjs';

class RecordingNet extends Net {
  calls=[];
  async request(source,operation,value,signal) {
    this.calls.push({source,operation,value});
    return super.request(source,operation,value,signal);
  }
}
async function setup(net=new RecordingNet()) {
  const app=await createApplication({getItem:()=>null,setItem:()=>{}},net);
  const command=(action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
  const run=(action,id,value)=>app.control.activate(command(action,id),value);
  return {...app,net,command,run};
}
test('root Shorts has a scoped session and never becomes PiP when leaving',async()=>{
  const {feed,media,run,command,control}=await setup();
  await run('SHORTS');
  const first=media.session,queue=feed.playContext.containerId;
  assert.equal(first.kind,'short');
  assert.equal(first.scope,feed.shortScope);
  assert.equal(first.containerId,queue);
  assert.ok(first.sessionId);
  assert.equal(command('PIP'),undefined);
  assert.equal(command('EXPAND'),undefined);
  const old=command('PAUSE');
  await run('NEXT');
  assert.notEqual(media.session.sessionId,first.sessionId);
  assert.equal(media.session.scope,first.scope);
  assert.equal((await control.activate(old)).accepted,false);
  await run('HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(queue,'SHORTS');assert.ok(feed.collection(queue));
  assert.equal(command('NEXT'),undefined);
  assert.equal(command('EXPAND'),undefined);
  await run('SHORTS');
  assert.equal(media.session.id,'SHORT1');
  assert.notEqual(media.session.sessionId,first.sessionId);
});
test('leaving root Shorts restores the ordinary session and its collection without metadata reload',async()=>{
  const {feed,media,run,command,net,control}=await setup();
  await run('PLAY','VID1');
  await run('SEEK',undefined,42);
  await run('PAUSE');
  const video=media.session,play=feed.playContext,queue=feed.collection(play.containerId);
  const videoPause=command('RESUME');
  assert.equal(video.scope,null);
  await run('BACK');
  await run('SHORTS');
  const shortQueue=feed.playContext.containerId;
  assert.equal((await control.activate(videoPause)).accepted,false);
  await run('NEXT');
  const shortPause=command('PAUSE');
  const contentRequests=net.calls.filter(c=>c.source==='FEED'||c.source==='SEARCH').length;
  await run('SETTINGS');
  assert.deepEqual(media.session,video);
  assert.deepEqual(feed.collection(play.containerId),queue);
  assert.deepEqual(feed.playContext,play);
  assert.equal(shortQueue,'SHORTS');assert.ok(feed.collection(shortQueue));
  assert.equal(net.calls.filter(c=>c.source==='FEED'||c.source==='SEARCH').length,contentRequests);
  assert.ok(command('EXPAND'));
  assert.equal((await control.activate(shortPause)).accepted,false);
});
test('author Shorts exits on switching tabs and returns to a regular video',async()=>{
  const {feed,media,run,command}=await setup();
  await run('PLAY','VID1');await run('BACK');
  const original=media.session;
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('SELECT_SECTION','shorts');
  const short=media.session;
  assert.equal(short.kind,'short');
  assert.equal(short.scope,feed.shortScope);
  await run('SELECT_SECTION','videos');
  assert.deepEqual(media.session,original);
  assert.ok(command('EXPAND'));
  await run('SELECT_SECTION','shorts');
  assert.equal(media.session.kind,'short');
  assert.notEqual(media.session.sessionId,short.sessionId);
  await run('BACK');
  assert.deepEqual(media.session,original);
});
test('Shorts selected from search uses a separate modal and BACK closes it',async()=>{
  const {feed,media,control,run,command}=await setup();
  await run('SEARCH');await run('QUERY',undefined,'SHORT');
  const source=feed.activeContainer;
  assert.ok(command('PLAY','SHORT1'));
  await run('PLAY','SHORT1');
  assert.equal(control.context,'SHORT_VIEW');
  assert.equal(feed.globalContainer,source);
  assert.equal(media.session.scope,feed.shortScope);
  assert.equal(command('PIP'),undefined);
  assert.equal(command('EXPAND'),undefined);
  await run('NEXT');
  assert.equal(media.session.id,'SHORT2');
  await run('BACK');
  assert.equal(control.context,'SEARCH');
  assert.equal(feed.activeContainer,source);
  assert.equal(media.session,null);
});
test('leaving during a pending Shorts playback rejects its late response',async()=>{
  class LateNet extends RecordingNet {
    release;
    async request(source,operation,value,signal){
      if(source==='IFRAME'&&(typeof value==='string'?value:value.id)==='SHORT1')
        await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value); // deliberately ignores abort
    }
  }
  const net=new LateNet();
  const {feed,media,run,control}=await setup(net);
  await run('PLAY','VID1');await run('BACK');
  const original=media.session,play=feed.playContext;
  const pending=run('SHORTS');
  for(let i=0;i<20&&!net.release;i++)await Promise.resolve();
  assert.equal(typeof net.release,'function');
  await run('HOME');
  net.release();
  await pending;
  assert.equal(control.context,'HOME');
  assert.deepEqual(media.session,original);
  assert.deepEqual(feed.playContext,play);
  assert.equal(feed.snapshot().containers.filter(c=>c.requestContext.kind==='watch').length,1);
  assert.equal(feed.playContext.containerId,play.containerId);
});
test('leaving during NEXT continuation cannot resurrect the short session',async()=>{
  class LateNet extends RecordingNet{
    release;
    async request(source,operation,value,signal){
      if(source==='FEED'&&operation==='continuation'&&value.context.kind==='shorts')
        await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value);
    }
  }
  const net=new LateNet(),{feed,media,run}=await setup(net);
  await run('SHORTS');await run('NEXT');await run('NEXT');
  const id=feed.playContext.containerId,pending=run('NEXT');
  assert.equal(typeof net.release,'function');
  await run('HOME');net.release();
  assert.equal((await pending).accepted,false);
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(id,'SHORTS');assert.ok(feed.collection(id));
});
test('Shorts pause when the browser becomes hidden',async()=>{
  const {media,run,supervisor}=await setup();
  assert.equal(media.capabilities.background,false);
  await run('SHORTS');
  supervisor.lifecycle(false);
  assert.equal(media.session.state,'PAUSED');
  supervisor.lifecycle(true);
  await run('HOME');
  assert.equal(media.session,null);
});
