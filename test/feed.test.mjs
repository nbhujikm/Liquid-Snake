import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from './support/test-application.mjs';
import { Net } from './support/demo-net.mjs';

class RecordingNet extends Net {
  calls = [];
  async request(source, operation, value, signal) {
    this.calls.push({ source, operation, value });
    return super.request(source, operation, value, signal);
  }
}

async function setup(net = new RecordingNet()) {
  const app = await createApplication({ getItem: () => null, setItem: () => {} }, net);
  const command = (action, id) => app.control.snapshot().commands.find(c => c.action === action && (!id || c.contentId === id));
  const run = (action, id, value) => app.control.activate(command(action, id), value);
  return { ...app, command, run, net };
}

test('PIP and EXPAND do not call NET; permanent and dynamic continuations are independent', async () => {
  const { feed, media, net, run } = await setup();
  assert.equal(net.calls.length, 1);
  await run('LOAD_MORE');
  const home = feed.collection();
  await run('PLAY', 'VID4');
  await run('LOAD_MORE');
  const watch = feed.collection();
  const session = media.session;
  const count = net.calls.length;
  await run('BACK');
  assert.deepEqual(feed.collection(), home);
  await run('EXPAND');
  assert.deepEqual(feed.collection(), watch);
  assert.deepEqual(media.session, session);
  assert.equal(net.calls.length, count);
  await run('BACK');
  await run('SUBSCRIPTIONS');
  const subs = feed.collection();
  await run('LOAD_MORE');
  assert.notEqual(feed.collection().continuation, subs.continuation);
  await run('HOME');
  assert.deepEqual(feed.collection(), home);
  await run('LOAD_MORE');
  assert.equal(feed.collection().contentIds.length, 9);
  assert.equal(feed.collection(watch.id).contentIds.length, 6);
});

test('late continuation updates its original inactive collection only', async () => {
  class DelayedNet extends RecordingNet {
    release;
    async request(source, operation, value, signal) {
      if (source === 'FEED' && operation === 'continuation' && value.context.kind === 'home') {
        await new Promise(resolve => { this.release = resolve; });
      }
      return super.request(source, operation, value, signal);
    }
  }
  const net = new DelayedNet();
  const { feed, run, command, control } = await setup(net);
  const more = run('LOAD_MORE');
  assert.equal(command('LOAD_MORE'), undefined);
  await run('SUBSCRIPTIONS');
  const before = feed.collection();
  net.release();
  assert.equal((await more).accepted, true);
  assert.deepEqual(feed.collection(), before);
  assert.equal(feed.collection('HOME').contentIds.length, 6);
  assert.equal(control.context, 'SUBSCRIPTIONS');
});

test('refresh resets only the selected collection; exhausted continuation is withdrawn', async () => {
  const { feed, run, command, control } = await setup();
  const stale = command('PLAY');
  await run('LOAD_MORE');
  await run('LOAD_MORE');
  await run('LOAD_MORE');
  assert.equal(feed.collection().contentIds.length, 12);
  assert.equal(feed.collection().continuation, null);
  assert.equal(command('LOAD_MORE'), undefined);
  await run('SUBSCRIPTIONS');
  await run('LOAD_MORE');
  const subs = feed.collection();
  await run('HOME');
  await run('REFRESH');
  assert.equal(feed.collection().contentIds.length, 3);
  assert.deepEqual(feed.collection('SUBSCRIPTIONS'), subs);
  assert.equal((await control.activate(stale)).accepted, false);
});

test('new video replaces and releases the old PLAY but preserves its return origin', async () => {
  const { feed, media, run } = await setup();
  const home = feed.collection();
  await run('PLAY', 'VID1');
  const first = feed.collection();
  await run('PLAY', 'VID2');
  const second = feed.collection();
  assert.notEqual(first.id, second.id);
  assert.equal(second.parent, 'HOME');
  assert.equal(media.session.id, 'VID2');
  assert.equal(feed.collection(first.id),null);
  await run('BACK');
  assert.deepEqual(feed.collection(), home);
  await run('EXPAND');
  assert.equal(feed.collection().id, second.id);
});

test('media failure restores the source without refreshing it; recommendations failure keeps working media', async () => {
  class FailingNet extends RecordingNet {
    failMedia = true;
    failFeed = false;
    async request(source, operation, value, signal) {
      if (source === 'IFRAME' && this.failMedia) throw Error('player unavailable');
      if (source === 'FEED' && this.failFeed && value.context.kind === 'watch') throw Error('recommendations unavailable');
      return super.request(source, operation, value, signal);
    }
  }
  const net = new FailingNet();
  const { feed, media, run, command } = await setup(net);
  const home = feed.collection();
  const failed = await run('PLAY', 'VID1');
  assert.equal(failed.results.MEDIA.accepted, false);
  // The rejected media launch destroys the provisional WATCH and cancels its load.
  assert.equal(failed.results.FEED.accepted, true);
  assert.equal(failed.accepted, false);
  assert.equal(feed.snapshot().containers.some(c=>['watch','short_library'].includes(c.requestContext.kind)),false);
  assert.deepEqual(feed.collection(), home);
  assert.equal(media.session, null);
  assert.equal(command('EXPAND'), undefined);
  net.failMedia = false;
  net.failFeed = true;
  const partial = await run('PLAY', 'VID2');
  assert.equal(partial.results.MEDIA.accepted, true);
  assert.equal(partial.results.FEED.accepted, true);
  assert.equal(partial.accepted, true);
  assert.equal(media.session.id, 'VID2');
  assert.equal(feed.collection().loadState, 'ERROR');
  net.failFeed = false;
  assert.equal((await run('REFRESH')).accepted, true);
  assert.equal(feed.collection().loadState, 'READY');
  await run('BACK');
  assert.deepEqual(feed.collection(), home);
  assert.equal(media.session.id, 'VID2');
});

test('competing PLAYs cannot bind a stale media result to a newer WATCH container', async () => {
  class DelayedNet extends RecordingNet {
    pending = [];
    async request(source, operation, value) {
      if (source === 'IFRAME') await new Promise(resolve => this.pending.push(resolve));
      return super.request(source, operation, value);
    }
  }
  const net = new DelayedNet();
  const { feed, media, run, command } = await setup(net);
  const first = run('PLAY','VID1');
  await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<10 && !command('PLAY','VID2');i++) await Promise.resolve();
  assert.ok(command('PLAY','VID2'));
  const second = run('PLAY','VID2');
  await new Promise(resolve=>setImmediate(resolve));
  net.pending[1]();
  assert.equal((await second).accepted,true);
  net.pending[0]();
  assert.equal((await first).accepted,false);
  assert.equal(media.session.id,'VID2');
  assert.equal(feed.collection().requestContext.contentId,'VID2');
  await run('BACK');
  await run('EXPAND');
  assert.equal(feed.collection().requestContext.contentId,'VID2');
});

test('search result context survives opening video and returns without another query', async () => {
  const { feed, net, run } = await setup();
  await run('SEARCH');
  await run('QUERY', undefined, 'VID1');
  const search = feed.collection();
  await run('PLAY', 'VID1');
  const before = net.calls.length;
  await run('BACK');
  assert.deepEqual(feed.collection(), search);
  assert.equal(net.calls.length,before);
});

test('NET rejects a continuation from another collection', async () => {
  const net = new Net();
  const { continuation } = await net.request('FEED','collection',{context:{kind:'home'}});
  await assert.rejects(net.request('FEED','continuation',{context:{kind:'subscriptions'},continuation}), /Invalid continuation context/);
});
