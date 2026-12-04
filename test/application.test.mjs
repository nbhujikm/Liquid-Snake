import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from '../src/application.mjs';
import { Net } from '../src/net/net.mjs';
import { UI } from '../src/ui/ui.mjs';

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

async function setup(storage = memoryStorage(), net) {
  const app = await createApplication(storage, net);
  const ui = new UI(app.control);
  const command = action => ui.view.commands.find(c => c.action === action);
  const run = (action, value) => ui.activate(command(action), value);
  const videos = () => ui.view.commands.filter(c => c.action === 'PLAY').map(c => c.contentId);
  return { ...app, ui, command, run, videos };
}

test('each accepted PLAY replaces HOME with three different links and preserves session data', async () => {
  const { ui, videos, run, command, media, feed } = await setup();
  const original = command('PLAY');
  assert.deepEqual(videos(), ['VID1', 'VID2', 'VID3']);
  await ui.activate(original, 'VID8');
  assert.equal(media.session.id, 'VID1');
  assert.deepEqual(videos(), ['VID4', 'VID5', 'VID6']);
  assert.equal(feed.metadata('VID1'), undefined);
  assert.equal((await ui.activate(original)).accepted, false);
  await run('PLAY');
  assert.deepEqual(videos(), ['VID7', 'VID8', 'VID9']);
  await run('SEEK', 35);
  await run('PAUSE');
  assert.equal(media.session.state, 'PAUSED');
  await run('RESUME');
  assert.equal(media.session.position, 35);
});

test('PiP and modal keep the session, Shorts can suspend and restore it', async () => {
  const { ui, media, run } = await setup();
  await run('PLAY');
  await run('SEEK', 42);
  await run('PIP');
  await run('EXPAND');
  assert.equal(ui.view.context, 'WATCH');
  await run('BACK');
  assert.equal(ui.view.context, 'HOME');
  assert.equal(media.session.presentation, 'pip');
  await run('SHORTS');
  await run('PLAY');
  assert.equal(media.session.kind, 'short');
  await run('RESTORE');
  assert.equal(media.session.id, 'VID1');
  assert.equal(media.session.position, 42);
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
  const { run, media, videos } = await setup(memoryStorage(), net);
  await run('SEARCH');
  const first = run('QUERY', 'VID1');
  const second = run('QUERY', 'VID2');
  const oldPlay = media.play('VID3');
  const newPlay = media.play('VID4');
  net.pending[3]();
  net.pending[1]();
  await Promise.all([second, newPlay]);
  net.pending[0]();
  net.pending[2]();
  assert.equal((await first).accepted, false);
  assert.equal((await oldPlay).accepted, false);
  assert.deepEqual(videos(), ['VID2']);
  assert.equal(media.session.id, 'VID4');
});

test('settings persist, owner reacts to background and failures reach SUPERVISOR', async () => {
  const storage = memoryStorage();
  const { run, media, supervisor } = await setup(storage);
  await run('PLAY');
  await run('SETTINGS');
  await run('BACKGROUND', false);
  supervisor.lifecycle(false);
  assert.equal(media.session.state, 'PAUSED');
  assert.equal((await setup(storage)).media.config.background, false);
  storage.setItem = () => { throw new Error('Storage full'); };
  assert.equal((await run('BACKGROUND', true)).accepted, false);
  assert.equal(media.config.background, false);
  assert.equal(supervisor.status('SETTINGS').errors.at(-1).message, 'Storage full');
  await supervisor.recover('MEDIA');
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
  await supervisor.recover('CONTROL', () => { restarts++; });
  assert.equal(restarts, 1);
  assert.equal(supervisor.status('CONTROL').errors.length, 1);
});
