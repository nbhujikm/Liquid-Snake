import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from '../src/application.mjs';
import { Net } from './support/demo-net.mjs';
import { UI } from '../src/ui/ui.mjs';

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

async function setup(storage = memoryStorage(), net = new Net()) {
  const app = await createApplication(storage, net);
  const ui = new UI(app.control);
  const command = action => ui.view.commands.find(c => c.action === action);
  const run = (action, value) => ui.activate(command(action), value);
  const videos = () => ui.view.commands.filter(c => c.action === 'PLAY').map(c => c.contentId);
  return { ...app, ui, command, run, videos };
}

test('PLAY dispatches one command to FEED and MEDIA and keeps the root collection intact', async () => {
  const { ui, videos, run, command, media, feed } = await setup();
  await run('LOAD_MORE');
  const home = feed.collection('HOME');
  const original = command('PLAY');
  assert.deepEqual(original.recipients.map(r => r.target), ['FEED', 'MEDIA']);
  assert.deepEqual(home.contentIds, ['VID1','VID2','VID3','VID4','VID5','VID6']);
  const result = await ui.activate(original, 'VID8');
  assert.equal(result.accepted, true);
  assert.equal(result.results.FEED.accepted, true);
  assert.equal(result.results.MEDIA.accepted, true);
  assert.equal(media.session.id, 'VID1');
  assert.equal(ui.view.context, 'WATCH');
  assert.match(feed.activeContainer, /^WATCH:VID1:/);
  assert.deepEqual(videos(), ['VID2','VID3','VID4']);
  assert.deepEqual(feed.collection('HOME'), home);
  assert.ok(feed.metadata('VID1'));
  assert.equal((await ui.activate(original)).accepted, false);
  await run('LOAD_MORE');
  const watch = feed.collection();
  await run('SEEK', 35);
  await run('PAUSE');
  const session = media.session;
  await run('BACK');
  assert.deepEqual(feed.collection(), home);
  assert.deepEqual(media.session, session);
  await run('EXPAND');
  assert.deepEqual(feed.collection(), watch);
  assert.deepEqual(media.session, session);
  await run('RESUME');
  assert.equal(media.session.position, 35);
});

test('PiP reopens the original dynamic collection and returns to the latest origin', async () => {
  const { ui, media, feed, run, command } = await setup();
  await run('PLAY');
  await run('LOAD_MORE');
  const watch = feed.collection();
  await run('SEEK', 42);
  const session = media.session;
  assert.equal(command('BACK').target, 'CONTROL');
  assert.equal('presentation' in session, false);
  await run('BACK');
  await run('SUBSCRIPTIONS');
  await run('LOAD_MORE');
  const subscriptions = feed.collection();
  await run('EXPAND');
  assert.equal(ui.view.context, 'WATCH');
  assert.equal(feed.collection().id, watch.id);
  assert.deepEqual(feed.collection().contentIds, watch.contentIds);
  assert.equal(feed.collection().continuation, watch.continuation);
  assert.equal(feed.collection().parent, 'SUBSCRIPTIONS');
  assert.deepEqual(media.session, session);
  await run('BACK');
  assert.deepEqual(feed.collection(), subscriptions);
  assert.deepEqual(media.session, session);
  await run('SHORTS');
  await run('PLAY');
  assert.equal(media.session.kind, 'short');
  assert.equal(feed.activeContainer, 'SHORTS');
  assert.equal(command('EXPAND'), undefined);
  await run('RESTORE');
  assert.equal(media.session.id, 'VID1');
  assert.equal(media.session.position, 42);
  await run('EXPAND');
  assert.equal(feed.collection().id, watch.id);
  await run('STOP');
  assert.equal(media.session, null);
  assert.equal(feed.activeContainer, 'SHORTS');
  assert.equal(command('EXPAND'), undefined);
});

test('latest search and latest media request win independently even if NET ignores cancellation', async () => {
  class DelayedNet extends Net {
    pending = [];
    async request(source, operation, value) {
      if (source !== 'FEED') await new Promise(resolve => this.pending.push(resolve));
      return super.request(source, operation, value);
    }
  }
  const net = new DelayedNet();
  const { run, media, videos, search, control } = await setup(memoryStorage(), net);
  // Test independent block requests without introducing a second production playback entry point.
  const first = search.execute('QUERY','VID1');
  const second = search.execute('QUERY','VID2');
  const oldPlay = run('PLAY');
  await new Promise(resolve=>setImmediate(resolve));
  const next = control.snapshot().commands.find(c=>c.action==='PLAY'&&c.contentId==='VID4');
  assert.ok(next);
  const newPlay = control.activate(next);
  net.pending[3]();
  net.pending[1]();
  await Promise.all([second, newPlay]);
  net.pending[0]();
  net.pending[2]();
  assert.equal((await first).accepted, false);
  assert.equal((await oldPlay).accepted, false);
  assert.equal(media.session.id, 'VID4');
  await run('BACK');
  await run('SEARCH');
  assert.deepEqual(videos(), ['VID2']);
});

test('settings persist, owner reacts to background and failures reach SUPERVISOR', async () => {
  const storage = memoryStorage();
  const { run, media, supervisor } = await setup(storage);
  await run('PLAY');
  await run('BACK');
  await run('SETTINGS');
  await run('BACKGROUND', false);
  supervisor.lifecycle(false);
  assert.equal(media.session.state, 'PAUSED');
  assert.equal((await setup(storage)).media.config.background, false);
  storage.setItem = () => { throw new Error('Storage full'); };
  assert.equal((await run('BACKGROUND', true)).accepted, false);
  assert.equal(media.config.background, false);
  assert.equal(supervisor.status('SETTINGS').errors.at(-1).message, 'Storage full');
  const paused = media.session;
  assert.equal((await supervisor.recover('MEDIA')).accepted, false);
  assert.deepEqual(media.session, paused);
  supervisor.report('MEDIA', new Error('test decoder fault'));
  assert.equal((await supervisor.recover('MEDIA')).accepted, true);
  assert.equal(media.session, null);
  assert.equal(media.config.background, false);
});

test('cancelling search at NET leaves the independent media request active', async () => {
  const net = new Net();
  const abort = new AbortController();
  const query = net.request('SEARCH', 'query', 'Видео', abort.signal);
  const stream = net.request('MEDIA', 'stream', 'VID7');
  abort.abort();
  await assert.rejects(query, { name: 'AbortError' });
  assert.equal((await stream).id, 'VID7');
});

test('failed module recovery requests a full reinitialization through the host', async () => {
  const { supervisor } = await setup();
  let restarts = 0;
  supervisor.report('CONTROL', new Error('test navigation fault'));
  await supervisor.recover('CONTROL', () => { restarts++; });
  assert.equal(restarts, 1);
  assert.equal(supervisor.status('CONTROL').errors.length, 2);
});
