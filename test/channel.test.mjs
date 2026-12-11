import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from './support/test-application.mjs';
import { Net } from './support/demo-net.mjs';

class RecordingNet extends Net {
  calls = [];
  async request(source, operation, value, signal) {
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

test('channel offer is bound to its author; channel cache and continuation are independent',async()=>{
  const {feed,media,control,net,command,run}=await setup();
  const home=feed.collection(), stale=command('OPEN_CHANNEL','CHANNEL1');
  assert.equal((await control.activate(stale,'CHANNEL2')).accepted,true);
  assert.equal(feed.channel().id,'CHANNEL1');
  assert.deepEqual(feed.collection().contentIds,['VID1','VID4','VID7']);
  assert.equal(media.session,null);
  assert.equal(command('OPEN_CHANNEL','CHANNEL1'),undefined);
  await run('LOAD_MORE');
  assert.deepEqual(feed.collection().contentIds,['VID1','VID4','VID7','VID10']);
  const saved=feed.collection(), calls=net.calls.length;
  await run('BACK');
  assert.deepEqual(feed.collection(),home);
  assert.equal((await control.activate(stale)).accepted,false);
  await run('OPEN_CHANNEL','CHANNEL1');
  assert.deepEqual(feed.collection(),saved);
  assert.equal(net.calls.length,calls);
  await run('BACK');
  await run('OPEN_CHANNEL','CHANNEL2');
  assert.equal(feed.channel().id,'CHANNEL2');
  assert.deepEqual(feed.collection().contentIds,['VID2','VID5','VID8']);
  assert.deepEqual(feed.collection(saved.id),saved);
});

test('WATCH author opens CHANNEL and back restores WATCH without restarting playback',async()=>{
  const {feed,media,net,command,run}=await setup();
  await run('PLAY','VID1');
  await run('LOAD_MORE');
  await run('OPEN_COMMENTS');
  await run('SEEK',undefined,42);
  await run('PAUSE');
  const watch=feed.collection(),session=media.session;
  await run('OPEN_CHANNEL','CHANNEL1');
  assert.equal(feed.channel().id,'CHANNEL1');
  assert.equal(command('OPEN_COMMENTS'),undefined);
  assert.ok(command('EXPAND'));
  assert.deepEqual(media.session,session);
  const calls=net.calls.length;
  await run('BACK');
  assert.deepEqual(feed.collection(),watch);
  assert.deepEqual(media.session,session);
  assert.equal(feed.comments().rows.length,3);
  assert.equal(feed.comments().open,false);
  assert.equal(net.calls.length,calls);
  await run('BACK');
  assert.equal(feed.activeContainer,'HOME');
});

test('PLAY from channel uses its origin and PIP restores its cached list',async()=>{
  const {feed,media,run,command}=await setup();
  await run('PLAY','VID1');
  await run('OPEN_CHANNEL','CHANNEL1');
  const channel=feed.collection();
  await run('PLAY','VID4');
  assert.equal(media.session.id,'VID4');
  assert.equal(feed.collection().parent,channel.id);
  await run('BACK');
  assert.deepEqual(feed.collection(),channel);
  await run('EXPAND');
  await run('BACK');
  await run('BACK');
  assert.equal(feed.activeContainer,'HOME');
  assert.equal(media.session.id,'VID4');
  assert.ok(command('EXPAND'));
});

test('channel from SEARCH returns to unchanged results without a new query',async()=>{
  const {feed,net,run}=await setup();
  await run('SEARCH');
  await run('QUERY',undefined,'VID2');
  const search=feed.collection();
  await run('OPEN_CHANNEL','CHANNEL2');
  const calls=net.calls.length;
  await run('BACK');
  assert.deepEqual(feed.collection(),search);
  assert.equal(net.calls.length,calls);
});

test('closing the media session on a channel does not restore an ended WATCH',async()=>{
  const {feed,media,run}=await setup();
  await run('PLAY','VID1');
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('STOP');
  assert.equal(media.session,null);
  assert.equal(feed.channel().id,'CHANNEL1');
  await run('BACK');
  assert.equal(feed.activeContainer,'HOME');
});

test('channel error is retryable; old response updates only original channel',async()=>{
  class DelayedNet extends RecordingNet {
    release;
    fail=true;
    async request(source,operation,value,signal) {
      if(value?.context?.kind==='channel'&&value.context.channelId==='CHANNEL1') await new Promise(r=>{this.release=r;});
      if(value?.context?.kind==='channel'&&value.context.channelId==='CHANNEL2'&&this.fail) throw Error('channel unavailable');
      return super.request(source,operation,value,signal);
    }
  }
  const net=new DelayedNet();
  const {feed,run}=await setup(net);
  const pending=run('OPEN_CHANNEL','CHANNEL1');
  await run('BACK');
  assert.equal((await run('OPEN_CHANNEL','CHANNEL2')).accepted,false);
  assert.equal(feed.channel().loadState,'ERROR');
  net.fail=false;
  await run('REFRESH');
  const second=feed.collection();
  net.release();
  await pending;
  assert.deepEqual(feed.collection(),second);
  assert.equal(feed.collection('CHANNEL:CHANNEL1').loadState,'READY');
});

test('channel continuation cannot be used for a different author',async()=>{
  const net=new Net();
  const {continuation}=await net.request('FEED','collection',{context:{kind:'channel',channelId:'CHANNEL1'}});
  await assert.rejects(net.request('FEED','continuation',{context:{kind:'channel',channelId:'CHANNEL2'},continuation}),/Invalid continuation context/);
});
