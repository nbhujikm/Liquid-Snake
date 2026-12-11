import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from './support/test-application.mjs';
import {CommandOffers, ModuleRegistry, accepted, offer} from '../src/infrastructure/runtime.mjs';
import {NavigationControl} from '../src/control/navigation.mjs';
import {Supervisor} from '../src/supervisor/supervisor.mjs';
import {Net} from './support/demo-net.mjs';

const backend = {getItem: () => null, setItem() {}};

test('CONTROL discovers a provider and a separate executor by public capabilities', async () => {
  const calls = [];
  const provider = {
    commandOffers: new CommandOffers(),
    connect(registry) { assert.ok(registry.get('TARGET')); },
    init() { this.commandOffers.publish([offer('PANEL', 'CLICK', 'TARGET')]); }
  };
  const target = {execute(...args) { calls.push(args); return accepted; }};
  const {control, supervisor} = await createApplication(backend, undefined, {
    modules: [['PANEL', provider], ['TARGET', target]]
  });
  const click = control.snapshot().commands.find(c => c.action === 'CLICK');
  assert.equal(click.provider, 'PANEL');
  assert.equal((await control.activate(click, 'value')).accepted, true);
  assert.deepEqual(calls.map(args => args.slice(0, 2)), [['CLICK', 'value']]);
  await supervisor.dispose();
  provider.commandOffers.publish([offer('PANEL', 'CLICK', 'TARGET')]);
  assert.deepEqual(control.snapshot().commands, []);
  assert.equal(control.activate(click).accepted, false);
});

test('subscriptions are attached once across init and recovery, then removed on shutdown', async () => {
  const seen = [];
  let connects = 0, disconnects = 0, starts = 0;
  const observer = {
    connect(registry) {
      connects++;
      this.off = registry.get('CONTROL').subscribeNavigation(nav => seen.push(nav.context), 'OBSERVER');
    },
    init() { starts++; },
    recover() { this.init(); },
    disconnect() { disconnects++; this.off(); }
  };
  const {control, supervisor} = await createApplication(backend, undefined, {modules: [['OBSERVER', observer]]});
  await Promise.all([supervisor.init(), supervisor.init()]);
  supervisor.report('OBSERVER', Error('test fault'));
  await Promise.all([supervisor.recover('OBSERVER'), supervisor.recover('OBSERVER')]);
  control.push('SEARCH');
  await control.navigationSettled();
  await Promise.all([supervisor.dispose(), supervisor.dispose()]);
  control.back();
  await control.navigationSettled();
  assert.deepEqual(seen, ['SEARCH']);
  assert.deepEqual([connects, disconnects, starts], [1, 1, 2]);
});

for (const stage of ['connect', 'init']) {
  test('startup releases partially acquired subscriptions after failure in ' + stage, async () => {
    let control, notifications = 0, releases = 0;
    const broken = {
      connect(registry) {
        control = registry.get('CONTROL');
        this.off = control.subscribeNavigation(() => notifications++);
        if (stage === 'connect') throw Error('failed connect');
      },
      init() { throw Error('failed init'); },
      disconnect() { this.off(); releases++; }
    };
    await assert.rejects(createApplication(backend, undefined, {modules: [['BROKEN', broken]]}), /failed/);
    control.push('SEARCH');
    await control.navigationSettled();
    assert.deepEqual([notifications, releases], [0, 1]);
    assert.deepEqual(control.snapshot().commands, []);
  });
}

test('shutdown cancels pending FEED recovery and revokes live commands', async () => {
  const waiting = Promise.withResolvers();
  let attempts = 0;
  class FaultyNet extends Net {
    async request(source, operation, value, signal) {
      if (value?.context?.kind === 'home' && ++attempts > 1) {
        if (attempts === 2) throw Error('offline');
        waiting.resolve();
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
      }
      return super.request(source, operation, value, signal);
    }
  }
  const {control, supervisor} = await createApplication(backend, new FaultyNet());
  const refresh = control.snapshot().commands.find(c => c.action === 'REFRESH');
  assert.equal((await control.activate(refresh)).accepted, false);
  const recovery = supervisor.recover('FEED');
  await waiting.promise;
  await supervisor.dispose();
  await recovery;
  assert.equal(control.activate(refresh).accepted, false);
  assert.deepEqual(control.snapshot().commands, []);
});

test('mutually referring blocks connect in either order before initialization', async () => {
  for (const reverse of [true, false]) {
    const registry = new ModuleRegistry();
    const supervisor = new Supervisor(registry);
    const commandOffers = new CommandOffers();
    commandOffers.publish([offer('TEST', 'RUN', 'TARGET')]);
    const control = new NavigationControl('HOME');
    const provider = {
      commandOffers,
      connect(addresses) { this.target = addresses.get('TARGET'); },
      init() { assert.equal(this.target.provider, this); }
    };
    const target = {
      connect(addresses) { this.provider = addresses.get('PROVIDER'); },
      init() { assert.equal(this.provider.target, this); },
      execute() { return accepted; }
    };
    const entries = [['CONTROL', control], ['TARGET', target], ['PROVIDER', provider], ['SUPERVISOR', supervisor]];
    for (const [address, block] of reverse ? entries.reverse() : entries) registry.register(address, block);
    await supervisor.init();
    assert.throws(() => registry.register('LATE', {}), /Registration is closed/);
    const command = control.snapshot().commands.find(c => c.action === 'RUN');
    assert.equal((await control.activate(command)).accepted, true);
    await supervisor.dispose();
  }
});

test('all built-in observers release their own subscriptions exactly once', async () => {
  const active = new Map();
  class TraceNet extends Net {
    connect(registry) {
      function watch(object, method, label) {
        const original = object[method].bind(object);
        object[method] = (...args) => {
          active.set(label, (active.get(label) ?? 0) + 1);
          const off = original(...args);
          return () => { active.set(label, active.get(label) - 1); off(); };
        };
      }
      watch(registry.get('CONTROL'), 'subscribeNavigation', 'navigation');
      watch(registry.get('FEED'), 'subscribeQueueAvailability', 'availability');
      watch(registry.get('MEDIA'), 'subscribeSession', 'session');
      for (const [, block] of registry.entries())
        if (block.commandOffers) watch(block.commandOffers, 'subscribe', 'commands');
    }
  }
  const visibility = new EventTarget();
  let changes = 0;
  const observer = {lifecycle() { changes++; }};
  const {supervisor} = await createApplication(backend, new TraceNet(), {modules: [['OBSERVER', observer]], visibility});
  const subscribed = {commands: 4, navigation: 3, availability: 1, session: 1};
  assert.deepEqual(Object.fromEntries(active), subscribed);
  for (const name of ['MEDIA', 'SEARCH', 'SETTINGS']) {
    supervisor.report(name, Error('test fault'));
    await supervisor.recover(name);
    assert.deepEqual(Object.fromEntries(active), subscribed);
  }
  visibility.dispatchEvent(new Event('visibilitychange'));
  assert.equal(changes, 2);
  await supervisor.dispose();
  assert.ok([...active.values()].every(count => count === 0));
  visibility.dispatchEvent(new Event('visibilitychange'));
  assert.equal(changes, 2);
});
