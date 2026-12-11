import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from './support/test-application.mjs';
import { Net } from './support/demo-net.mjs';

class RecordingNet extends Net {
  calls = [];
  async request(source, operation, value, signal) {
    this.calls.push({source, operation, value});
    return super.request(source, operation, value, signal);
  }
}
async function setup(net = new RecordingNet()) {
  const app = await createApplication({getItem: () => null, setItem: () => {}}, net);
  const command = (action, id) => app.control.snapshot().commands.find(c => c.action === action && (!id || c.contentId === id));
  const run = (action, id, value) => app.control.activate(command(action, id), value);
  return {...app, command, run, net};
}

test('WATCH preview is provided by NET; comments load lazily and paginate independently', async () => {
  const {feed, media, control, net, command, run} = await setup();
  assert.equal(command('OPEN_COMMENTS'), undefined);
  await run('PLAY','VID1');
  const watch = feed.collection(), session = media.session;
  const preview = feed.comments();
  assert.equal(preview.count,6);
  assert.equal(preview.rows.length,0);
  assert.equal(preview.loadState,'IDLE');
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='comments').length,0);
  await run('OPEN_COMMENTS');
  assert.equal(control.context,'WATCH');
  assert.equal(feed.comments().open,true);
  assert.deepEqual(feed.comments().rows[0],preview.preview);
  assert.equal(feed.comments().rows.length,3);
  assert.notEqual(feed.comments().continuation,watch.continuation);
  await run('LOAD_MORE_COMMENTS');
  assert.equal(feed.comments().rows.length,6);
  assert.equal(command('LOAD_MORE_COMMENTS'),undefined);
  assert.deepEqual(feed.collection(),watch);
  assert.deepEqual(media.session,session);
  const count = net.calls.length;
  await run('CLOSE_COMMENTS');
  await run('OPEN_COMMENTS');
  assert.equal(net.calls.length,count);
  assert.equal(feed.comments().rows.length,6);
});

test('PIP withdraws comments; EXPAND restores preview/cache without requests, new PLAY changes preview',async()=>{
  const {feed,media,net,control,command,run}=await setup();
  await run('PLAY','VID1');
  const stale=command('OPEN_COMMENTS'), first=feed.comments().preview;
  await run('OPEN_COMMENTS');
  await run('SEEK',undefined,42);
  await run('PAUSE');
  const session=media.session, calls=net.calls.length;
  await run('BACK');
  assert.equal(command('OPEN_COMMENTS'),undefined);
  assert.equal(command('CLOSE_COMMENTS'),undefined);
  assert.equal((await control.activate(stale)).accepted,false);
  await run('EXPAND');
  assert.equal(feed.comments().open,false);
  assert.equal(feed.comments().rows.length,3);
  assert.deepEqual(feed.comments().preview,first);
  assert.deepEqual(media.session,session);
  assert.equal(net.calls.length,calls);
  await run('PLAY','VID2');
  assert.notDeepEqual(feed.comments().preview,first);
  assert.equal(feed.comments().rows.length,0);
  assert.equal((await control.activate(stale)).accepted,false);
});

test('late comments response cannot replace the next video comments',async()=>{
  class DelayedNet extends RecordingNet {
    release;
    async request(source,operation,value,signal) {
      if(value?.context?.kind==='comments' && value.context.contentId==='VID1') await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value,signal);
    }
  }
  const net=new DelayedNet();
  const {feed,run}=await setup(net);
  await run('PLAY','VID1');
  const first=feed.activeContainer;
  const pending=run('OPEN_COMMENTS');
  await run('PLAY','VID2');
  await run('OPEN_COMMENTS');
  const second=feed.comments();
  net.release();
  assert.equal((await pending).accepted,false);
  assert.deepEqual(feed.comments(),second);
  assert.equal(feed.comments(first),null);
  assert.equal(feed.collection(first+':COMMENTS'),null);
});

test('comments failure leaves playback and recommendations intact and is retryable',async()=>{
  class FailingNet extends RecordingNet {
    fail=true;
    async request(source,operation,value,signal) {
      if(this.fail && value?.context?.kind==='comments') throw Error('comments unavailable');
      return super.request(source,operation,value,signal);
    }
  }
  const net=new FailingNet();
  const {feed,media,command,run}=await setup(net);
  await run('PLAY','VID1');
  const watch=feed.collection(),session=media.session;
  assert.equal((await run('OPEN_COMMENTS')).accepted,false);
  assert.equal(feed.comments().loadState,'ERROR');
  assert.ok(command('RETRY_COMMENTS'));
  net.fail=false;
  await run('RETRY_COMMENTS');
  assert.equal(feed.comments().loadState,'READY');
  assert.equal(feed.comments().rows.length,3);
  assert.deepEqual(feed.collection(),watch);
  assert.deepEqual(media.session,session);
});
