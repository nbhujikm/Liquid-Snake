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
test('channel tabs are provided by NET, lazy and different for each author',async()=>{
  const {feed,net,run,command,control}=await setup();
  await run('OPEN_CHANNEL','CHANNEL1');
  assert.deepEqual(feed.channel().sections.map(t=>t.id),['home','videos','shorts','playlists','posts']);
  assert.equal(feed.channel().activeSection,'home');
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='channel_tab').length,0);
  assert.equal(feed.collection('CHANNEL:CHANNEL1:TAB:videos'),null);
  const stale=command('SELECT_CHANNEL_TAB','shorts');
  await run('BACK');
  await run('OPEN_CHANNEL','CHANNEL2');
  assert.deepEqual(feed.channel().sections.map(t=>t.id),['home','videos','playlists']);
  assert.equal(command('SELECT_CHANNEL_TAB','shorts'),undefined);
  assert.equal((await control.activate(stale)).accepted,false);
  await run('BACK');
  await run('OPEN_CHANNEL','CHANNEL3');
  assert.deepEqual(feed.channel().sections.map(t=>t.id),['home','videos','shorts']);
});

test('tab selection binds server context and independent cached continuation; root feeds untouched',async()=>{
  const {feed,net,run,command,control}=await setup();
  const home=feed.collection('HOME'), shorts=feed.collection('SHORTS');
  await run('OPEN_CHANNEL','CHANNEL1');
  const channelHome=feed.collection();
  const videosCommand=command('SELECT_CHANNEL_TAB','videos');
  await control.activate(videosCommand,'shorts');
  assert.equal(feed.channel().activeSection,'videos');
  const videos=feed.collection();
  assert.notEqual(videos.id,channelHome.id);
  assert.notEqual(videos.continuation,channelHome.continuation);
  await run('LOAD_MORE');
  const saved=feed.collection();
  await run('SELECT_CHANNEL_TAB','shorts');
  assert.ok(feed.items().every(row=>row.kind==='short'&&row.channelId==='CHANNEL1'));
  const calls=net.calls.length;
  await run('SELECT_CHANNEL_TAB','videos');
  assert.deepEqual(feed.collection(),saved);
  assert.equal(net.calls.length,calls);
  await run('REFRESH');
  assert.deepEqual(feed.collection(),videos);
  await run('SELECT_CHANNEL_TAB','home');
  assert.deepEqual(feed.collection(),channelHome);
  assert.deepEqual(feed.collection('HOME'),home);
  assert.deepEqual(feed.collection('SHORTS'),shorts);
});

test('posts and playlists without a launch endpoint do not offer playback; pagination remains independent',async()=>{
  const {feed,run,command,media}=await setup();
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('SELECT_CHANNEL_TAB','playlists');
  assert.equal(feed.items().length,2);
  assert.ok(feed.items().every(row=>row.kind==='playlist'));
  assert.equal(command('PLAY'),undefined);
  assert.equal(command('PLAY_PLAYLIST'),undefined);
  assert.equal(media.session,null);
  await run('SELECT_CHANNEL_TAB','posts');
  assert.ok(feed.items().every(row=>row.kind==='post'));
  await run('LOAD_MORE');
  assert.equal(feed.items().length,4);
  assert.equal(command('LOAD_MORE'),undefined);
  assert.equal(command('PLAY'),undefined);
});

test('WATCH from channel tab returns on PIP; Shorts suspends and RESTORE restores video',async()=>{
  const {feed,run,media,net}=await setup();
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('SELECT_CHANNEL_TAB','videos');
  const videos=feed.collection();
  await run('PLAY','VID1');
  await run('SEEK',undefined,42);
  await run('PAUSE');
  const session=media.session;
  await run('BACK');
  assert.deepEqual(feed.collection(),videos);
  await run('SELECT_CHANNEL_TAB','shorts');
  const shorts=feed.collection();
  assert.equal(media.session.kind,'short');
  assert.equal(media.session.id,'SHORT1');
  await run('RESTORE');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(media.session,session);
  const calls=net.calls.length;
  await run('EXPAND');
  await run('BACK');
  assert.deepEqual(feed.collection(),shorts);
  assert.deepEqual(media.session,session);
  assert.equal(net.calls.length,calls);
  await run('BACK');
  assert.equal(feed.activeContainer,'HOME');
});

test('late tab response does not replace active tab',async()=>{
  class DelayedNet extends RecordingNet {
    release;
    async request(source,operation,value,signal) {
      if(value?.context?.kind==='channel_tab'&&value.context.section==='videos') await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value,signal);
    }
  }
  const net=new DelayedNet();
  const {feed,run}=await setup(net);
  await run('OPEN_CHANNEL','CHANNEL1');
  const pending=run('SELECT_CHANNEL_TAB','videos');
  await run('SELECT_CHANNEL_TAB','shorts');
  const current=feed.collection();
  net.release();
  await pending;
  assert.deepEqual(feed.collection(),current);
  assert.equal(feed.collection('CHANNEL:CHANNEL1:TAB:videos').loadState,'READY');
});

test('NET rejects continuation tokens across tabs and unavailable sections',async()=>{
  const net=new Net();
  const {continuation}=await net.request('FEED','collection',{context:{kind:'channel_tab',channelId:'CHANNEL1',section:'videos'}});
  await assert.rejects(net.request('FEED','continuation',{context:{kind:'channel_tab',channelId:'CHANNEL1',section:'shorts'},continuation}),/Invalid continuation context/);
  await assert.rejects(net.request('FEED','collection',{context:{kind:'channel_tab',channelId:'CHANNEL2',section:'shorts'}}),/Unknown channel section/);
});

test('refresh can withdraw a previously advertised tab',async()=>{
  class ChangingNet extends RecordingNet {
    changed=false;
    async request(source,operation,value,signal) {
      const result=await super.request(source,operation,value,signal);
      if(this.changed&&result.sections) result.sections=result.sections.filter(t=>t.id!=='posts');
      return result;
    }
  }
  const net=new ChangingNet();
  const {feed,run,command,control}=await setup(net);
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('SELECT_CHANNEL_TAB','posts');
  await run('SELECT_CHANNEL_TAB','home');
  const old=command('SELECT_CHANNEL_TAB','posts');
  net.changed=true;
  await run('REFRESH');
  assert.equal(command('SELECT_CHANNEL_TAB','posts'),undefined);
  assert.equal(feed.collection('CHANNEL:CHANNEL1:TAB:posts'),null);
  assert.equal((await control.activate(old)).accepted,false);
});
