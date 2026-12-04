import { NavigationControl } from '../src/control/navigation.mjs';
import { mountUI } from '../src/ui/browser.mjs';

const play = { group: 'HOME', action: 'PLAY', target: 'MEDIA' };
const search = { group: 'NAV', action: 'SEARCH', target: 'NAV' };
const back = { group: 'NAV', action: 'BACK', target: 'NAV' };

const control = new NavigationControl('HOME', new Map([
  ['NAV', action => ({
    accepted: action === 'SEARCH' ? control.push('SEARCH') : control.back(),
  })],
  ['MEDIA', (action, videoId) => ({
    accepted: true,
    message: `Тестовый MEDIA получил ${action} для ${videoId}.`,
  })],
]));

control.publish('FEED', context => context === 'HOME' ? [play] : []);
control.publish('NAV', context => context === 'HOME' ? [search] : [back]);

const labels = {
  PLAY: { label: 'Воспроизвести VID2', parameters: 'VID2' },
  SEARCH: { label: 'Открыть поиск' },
  BACK: { label: 'Назад' },
};

mountUI(control, {
  context: document.querySelector('#context'),
  commands: document.querySelector('#commands'),
  result: document.querySelector('#result'),
}, command => labels[command.action] ?? { label: command.action });
