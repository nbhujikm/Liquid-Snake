import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationControl } from '../src/control/navigation.mjs';

const offer = (group, action, target = group) => ({ group, action, target });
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
  const home = [offer('HOME', 'PLAY', 'MEDIA'), offer('HOME', 'REFRESH', 'FEED')];
  const search = [offer('SEARCH', 'QUERY')];
  control.publish('FEED', context => context === 'HOME' ? home : []);
  control.publish('SEARCH', context => context === 'SEARCH' ? search : []);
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
  control.publish('MEDIA', [offer('PLAYER', 'PAUSE', 'MEDIA')]);
  const pause = control.snapshot().commands.at(-1);
  control.publish('MEDIA', [offer('PLAYER', 'RESUME', 'MEDIA')]);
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
  control.publish('MEDIA', [offer('PLAYER', 'PAUSE', 'MEDIA')]);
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
    offer('HOME', 'OPEN', 'MISSING'),
  ]), TypeError);
  assert.equal(control.activate(play).accepted, true);
});

test('MEDIA selection survives navigation, is revoked on suspension and renewed on resumption', () => {
  const { control, calls } = setup();
  const pause = offer('PLAYER', 'PAUSE', 'MEDIA');
  const mediaCommands = [pause];
  control.publish('MEDIA', mediaCommands);
  const old = control.snapshot().commandsByProvider.get('MEDIA')[0];

  control.selectRoot('SEARCH');
  control.push('RESULT');
  control.openModal('WATCH');
  control.back();
  const groups = control.snapshot().commandsByProvider;
  assert.deepEqual(groups.get('FEED'), []);
  assert.deepEqual(groups.get('SEARCH'), []);
  assert.equal(groups.get('MEDIA')[0], old);
  assert.deepEqual(control.activate(old), { accepted: true });

  control.publish('MEDIA', []); // The provider suspends its session.
  control.selectRoot('HOME');
  assert.equal(control.activate(old).accepted, false);
  assert.deepEqual(actions(control), ['PLAY', 'REFRESH']);
  control.publish('MEDIA', mediaCommands);
  assert.equal(control.activate(old).accepted, false);
  assert.equal(control.activate(control.snapshot().commandsByProvider.get('MEDIA')[0]).accepted, true);
  assert.deepEqual(calls.map(call => call.action), ['PAUSE', 'PAUSE']);
});

test('same action in two provider sets can be withdrawn independently', () => {
  const { control } = setup();
  const play = offer('PLAYER', 'PLAY', 'MEDIA');
  const seek = offer('PLAYER', 'SEEK', 'MEDIA');
  control.publish('MEDIA', [play, seek]);
  const groups = control.snapshot().commandsByProvider;
  const [mediaPlay, mediaSeek] = groups.get('MEDIA');
  const [feedPlay] = groups.get('FEED');
  control.publish('MEDIA', [seek]);
  assert.equal(control.activate(mediaPlay).accepted, false);
  assert.equal(control.activate(mediaSeek).accepted, true);
  assert.equal(control.activate(feedPlay).accepted, true);
});

test('a provider rejecting the next context cannot leave navigation half updated', () => {
  const { control } = setup();
  control.publish('EXTENSION', context => context === 'HOME' ? [] : [offer('RESULT', 'OPEN', 'MISSING')]);
  const before = control.snapshot();
  assert.throws(() => control.selectRoot('SEARCH'), TypeError);
  assert.equal(control.context, 'HOME');
  assert.deepEqual(control.snapshot(), before);
  assert.equal(control.activate(before.commands[0]).accepted, true);
});

test('NAV_BAR is available throughout hierarchy and suppressed by any modal, including fixed offers',async()=>{
 const control=new NavigationControl('HOME');
 control.bindTarget('CONTROL',(a,v)=>control.execute(a,v));
 control.publishBack();
 control.publish('EXT',[{group:'NAV_BAR',action:'LIBRARY'}]);
 const nav=()=>control.snapshot().commands.find(c=>c.group==='NAV_BAR');
 assert.ok(nav());control.push('CHANNEL');control.push('DETAILS');
 const fromChild=nav();assert.ok(fromChild);assert.equal(control.snapshot().root,'HOME');
 control.openModal('PLAYER');assert.equal(nav(),undefined);
 assert.equal(control.activate(fromChild).accepted,false);
 assert.equal(control.selectRoot('LIBRARY'),false);
 control.back();assert.equal(control.context,'DETAILS');assert.ok(nav());
 assert.equal((await control.activate(nav())).accepted,true);
 assert.equal(control.context,'LIBRARY');assert.equal(control.snapshot().canGoBack,false);
});
