import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationControl } from '../src/control/navigation.mjs';

const offer = (context, group, action, target = group) => ({ context, group, action, target });
const actions = control => control.snapshot().commands.map(command => command.action);

function setup() {
  const calls = [];
  const targets = new Map(['MEDIA', 'FEED', 'SEARCH'].map(target => [
    target, (action, parameters) => {
      calls.push({ target, action, parameters });
      return { accepted: true };
    },
  ]));
  const control = new NavigationControl('HOME', targets);
  control.publish('FEED', [
    offer('HOME', 'HOME', 'PLAY', 'MEDIA'),
    offer('HOME', 'HOME', 'REFRESH', 'FEED'),
  ]);
  control.publish('SEARCH', [offer('SEARCH', 'SEARCH', 'QUERY')]);
  return { control, calls };
}

test('HOME: selecting VID2 sends exactly one PLAY from a FEED offer to MEDIA', () => {
  const { control, calls } = setup();
  assert.deepEqual(actions(control), ['PLAY', 'REFRESH']);
  assert.deepEqual(calls, []);
  const play = control.snapshot().commands[0];
  assert.equal(play.provider, 'FEED');
  assert.deepEqual(control.activate(play, 'VID2'), { accepted: true });
  assert.deepEqual(calls, [{ target: 'MEDIA', action: 'PLAY', parameters: 'VID2' }]);
});

test('switching roots replaces commands; an old selection stays stale after returning', () => {
  const { control, calls } = setup();
  const play = control.snapshot().commands[0];
  control.selectRoot('SEARCH');
  assert.deepEqual(actions(control), ['QUERY']);
  assert.equal(control.back(), false);
  assert.equal(control.activate(play).accepted, false);
  assert.equal(control.activate(control.snapshot().commands[0], 'abc').accepted, true);
  control.selectRoot('HOME');
  assert.equal(control.activate(play).accepted, false);
  assert.equal(control.activate({ ...control.snapshot().commands[0] }).accepted, false);
  assert.deepEqual(calls, [{ target: 'SEARCH', action: 'QUERY', parameters: 'abc' }]);
});

test('a provider can replace PAUSE with RESUME while HOME commands stay available', () => {
  const { control } = setup();
  const play = control.snapshot().commands[0];
  const events = [];
  const unsubscribe = control.subscribe(() => events.push(actions(control)));
  control.publish('MEDIA', [offer('HOME', 'PLAYER', 'PAUSE', 'MEDIA')]);
  const pause = control.snapshot().commands.at(-1);
  control.publish('MEDIA', [offer('HOME', 'PLAYER', 'RESUME', 'MEDIA')]);
  assert.deepEqual(events, [['PLAY', 'REFRESH', 'PAUSE'], ['PLAY', 'REFRESH', 'RESUME']]);
  assert.equal(control.activate(pause).accepted, false);
  assert.equal(control.activate(play).accepted, true);
  unsubscribe();
  control.publish('MEDIA', []);
  assert.equal(events.length, 2);
  assert.deepEqual(actions(control), ['PLAY', 'REFRESH']);
});

test('the executor can reject a command that the provider still advertises', () => {
  const denied = { accepted: false, reason: 'session-ended' };
  const control = new NavigationControl('PLAYER', new Map([['MEDIA', () => denied]]));
  control.publish('MEDIA', [offer('PLAYER', 'PLAYER', 'PAUSE', 'MEDIA')]);
  assert.equal(control.activate(control.snapshot().commands[0]), denied);
});

test('modal replacement preserves the hierarchical origin and restores its commands', () => {
  const { control } = setup();
  control.push('SEARCH');
  control.openModal('WATCH');
  assert.deepEqual(actions(control), []);
  assert.equal(control.selectRoot('SHORTS'), false);
  assert.equal(control.push('CHILD'), false);
  control.openModal('DETAILS');
  assert.equal(control.back(), true);
  assert.equal(control.context, 'SEARCH');
  assert.deepEqual(actions(control), ['QUERY']);
  control.back();
  assert.equal(control.context, 'HOME');
  assert.equal(control.snapshot().canGoBack, false);
});

test('root switch clears child history and publishes only the new visible snapshot', () => {
  const { control } = setup();
  control.push('CHANNEL');
  control.push('DETAILS');
  const observed = [];
  control.subscribe(() => observed.push(control.snapshot()));
  control.selectRoot('SEARCH');
  assert.equal(control.selectRoot('SEARCH'), false);
  assert.equal(control.back(), false);
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0], control.snapshot());
  assert.deepEqual(actions(control), ['QUERY']);
});

test('an invalid publication leaves the previous commands usable', () => {
  const { control } = setup();
  const play = control.snapshot().commands[0];
  assert.throws(() => control.publish('FEED', [
    offer('HOME', 'HOME', 'OPEN', 'MISSING'),
  ]), TypeError);
  assert.equal(control.activate(play).accepted, true);
});
