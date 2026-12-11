import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from '../src/application.mjs';
import {Net} from './support/demo-net.mjs';
import {UI} from '../src/ui/ui.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const storage = {getItem: () => null, setItem() {}};

async function setup(intercept = () => {}, backend = storage) {
  const stub = new Net();
  const net = {
    async request(source, op, value, signal) {
      return (await intercept(source, op, value, signal)) ?? stub.request(source, op, value, signal);
    }
  };
  const app = await createApplication(backend, net);
  const command = (action, id) => app.control.snapshot().commands.find(c =>
    c.action === action && (id === undefined || c.contentId === id));
  const run = (action, id, value) => {
    const selected = command(action, id);
    assert.ok(selected, 'Expected available command ' + action);
    return app.control.activate(selected, value);
  };
  return {...app, command, run};
}

for (const action of ['NEXT', 'STOP', 'PAUSE', 'PLAY']) {
  test('active Shorts disallows replacement refresh and preserves ' + action, async () => {
    let refresh;
    const app = await setup(async (source, op, value) => {
      if (source === 'FEED' && value.context.kind === 'shorts') await refresh?.promise;
    });
    await app.run('SHORTS');
    refresh = Promise.withResolvers();
    assert.equal(app.command('REFRESH'),undefined);
    assert.equal((await app.run(action, action === 'PLAY' ? 'SHORT3' : undefined)).accepted,true);
    refresh.resolve();
    const expected=action==='STOP'?null:action==='NEXT'?'SHORT2':action==='PLAY'?'SHORT3':'SHORT1';
    assert.equal(app.media.session?.id??null,expected);
    if(action==='PAUSE')assert.equal(app.media.session.state,'PAUSED');
    assert.equal(app.feed.collection().loadState, 'READY');
  });
}

test('re-entering Shorts shares the first request and autoplays exactly once', async () => {
  const gate = Promise.withResolvers();
  let collections = 0, streams = 0;
  const app = await setup(async (source, op, value) => {
    if (source === 'MEDIA') streams++;
    if (value?.context?.kind === 'shorts') { collections++; await gate.promise; }
  });
  const first = app.run('SHORTS');
  await app.run('SETTINGS');
  const second = app.run('SHORTS');
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal((await app.control.navigationSettled()).accepted, true);
  assert.equal(app.media.session.id, 'SHORT1');
  assert.deepEqual([collections, streams], [1, 1]);
});

test('a throwing UI cannot reject PAUSE, skip observers or authorize MEDIA recovery', async () => {
  const app = await setup();
  await app.run('PLAY', 'VID1');
  let fail = false, notices = 0;
  const ui = new UI(app.control, () => { if (fail) throw Error('render failed'); });
  const off = app.control.subscribe(() => notices++);
  fail = true;
  assert.equal((await app.run('PAUSE')).accepted, true);
  assert.equal(app.media.session.state, 'PAUSED');
  assert.ok(notices > 0);
  assert.equal(app.supervisor.errors.at(-1).module, 'UI');
  assert.equal((await app.supervisor.recover('MEDIA')).accepted, false);
  assert.equal(app.control.context, 'WATCH');
  off(); ui.dispose();
});

test('hidden Shorts rejects RESUME at the registry and executor until visible', async () => {
  const app = await setup();
  await app.run('SHORTS');
  await app.run('PAUSE');
  const stale = app.command('RESUME');
  app.supervisor.lifecycle(false);
  assert.equal(app.command('RESUME'), undefined);
  assert.equal((await app.control.activate(stale)).accepted, false);
  assert.equal((await app.media.execute('RESUME', undefined, stale)).accepted, false);
  app.supervisor.lifecycle(true);
  assert.equal(app.media.session.state, 'PAUSED');
  assert.equal((await app.run('RESUME')).accepted, true);
});

test('PLAY completes while recommendations are outstanding and their failure is retryable', async () => {
  let fail = true;
  const gate = Promise.withResolvers();
  const app = await setup(async (source, op, value) => {
    if (fail && value?.context?.kind === 'watch') {
      await gate.promise;
      throw Error('WATCH offline');
    }
  });
  const result = await app.run('PLAY', 'VID1');
  assert.equal(result.accepted, true);
  assert.equal(app.feed.collection().loadState, 'LOADING');
  const before = app.media.session;
  gate.resolve(); await flush();
  assert.equal(app.feed.collection().loadState, 'ERROR');
  fail = false;
  assert.equal((await app.run('REFRESH')).accepted, true);
  assert.deepEqual(app.media.session, before);
});

test('a failed stream is recorded against its item and cannot restart a working decoder', async () => {
  let fail = true;
  const app = await setup((source, op, value) => {
    if (fail && source === 'MEDIA' && value === 'VID2') throw Error('offline');
  });
  await app.run('PLAY', 'VID1');
  assert.equal((await app.run('NEXT')).accepted, false);
  assert.equal(app.supervisor.errors.at(-1).contentId, 'VID2');
  fail = false;
  await app.run('RETRY_STREAM');
  assert.equal((await app.supervisor.recover('MEDIA')).accepted, false);
  assert.equal(app.media.session.id, 'VID2');
});

for (const cyclic of [false, true]) {
  test('bounded NEXT continues at the saved cursor; cycle=' + cyclic, async () => {
    const cursors = [];
    const app = await setup((source, op, value) => {
      if (value?.context?.kind !== 'shorts') return;
      if (op === 'collection') return {rows: [{id:'SHORT1'}], continuation:'0'};
      const n = Number(value.continuation);
      cursors.push(n);
      if (n === 10) return cyclic ? {rows: [], continuation:'2'} : {rows:[{id:'SHORT2'}], continuation:null};
      return {rows:[], continuation:String(n+1)};
    });
    await app.run('SHORTS');
    assert.equal((await app.run('NEXT')).accepted, false);
    assert.equal(cursors.length, 8);
    assert.equal(app.media.session.id, 'SHORT1');
    const next = await app.run('NEXT');
    assert.equal(next.accepted, !cyclic);
    assert.equal(app.media.session.id, cyclic ? 'SHORT1' : 'SHORT2');
    assert.deepEqual(cursors, Array.from({length:11}, (_, i) => i));
    assert.equal(app.command('NEXT'), undefined);
    if (cyclic) assert.match(app.feed.collection(app.feed.playContext.containerId).error, /повторил/);
  });
}

test('new search releases obsolete results while PLAY remains independently usable', async () => {
  const app = await setup();
  await app.run('SEARCH');
  await app.run('QUERY', undefined, 'VID');
  const source = app.feed.activeContainer;
  await app.run('PLAY', 'VID1');
  await app.run('BACK');
  for (let i = 0; i < 200; i++) await app.run('QUERY', undefined, 'SHORT');
  const searches = () => app.feed.snapshot().containers.filter(c => c.id.startsWith('SEARCH:'));
  assert.equal(searches().length, 1);
  assert.equal(app.feed.collection(source),null);
  await app.run('NEXT');
  assert.equal(app.media.session.id, 'VID2');
  await app.run('STOP');
  assert.equal(app.feed.collection(source), null);
  assert.equal(searches().length, 1);
});

for (const data of ['{', '{"pip":"off"}']) {
  test('application can start with invalid MEDIA settings: ' + data, async () => {
    const app = await setup(undefined, {getItem:() => data, setItem() {}});
    assert.deepEqual(app.media.config, {background:true, pip:true, autoplay:true});
    assert.equal(app.supervisor.errors.at(-1).operation, 'load-config');
    assert.equal((await app.supervisor.recover('MEDIA')).accepted, false);
    assert.equal((await app.run('PLAY', 'VID1')).accepted, true);
  });
}
