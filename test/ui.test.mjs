import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationControl } from '../src/control/navigation.mjs';
import { UI } from '../src/ui/ui.mjs';

test('UI renders initial state and observes CONTROL until disposed', () => {
  const control = new NavigationControl('HOME');
  const renders = [];
  const ui = new UI(control, view => renders.push(view));

  control.push('SEARCH');
  control.back();
  assert.deepEqual(renders.map(view => [view.context, view.canGoBack]), [
    ['HOME', false], ['SEARCH', true], ['HOME', false],
  ]);
  assert.equal(ui.view, renders.at(-1));

  ui.dispose();
  control.selectRoot('SHORTS');
  assert.equal(renders.length, 3);
  assert.equal(ui.view.context, 'HOME');
});

test('UI forwards PLAY to CONTROL and receives the result after withdrawal', () => {
  const calls = [];
  const control = new NavigationControl('HOME', new Map([
    ['MEDIA', (action, parameters) => {
      calls.push([action, parameters]);
      return { accepted: true };
    }],
  ]));
  const ui = new UI(control);
  control.publish('FEED', [{ group: 'video', action: 'PLAY', target: 'MEDIA' }]);
  const [play] = ui.view.commands;
  assert.deepEqual(ui.activate(play, { videoId: 'VID2' }), { accepted: true });

  control.publish('FEED', []);
  assert.deepEqual(ui.view.commands, []);
  assert.deepEqual(ui.activate(play, { videoId: 'VID2' }), {
    accepted: false, reason: 'unavailable',
  });
  assert.deepEqual(calls, [['PLAY', { videoId: 'VID2' }]]);
  ui.dispose();
});
