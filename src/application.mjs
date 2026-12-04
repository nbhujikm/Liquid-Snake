import { NavigationControl } from './control/navigation.mjs';
import { ModuleRegistry, PersistentStorage, accepted, offer, rejected } from './infrastructure/runtime.mjs';
import { Feed } from './feed/feed.mjs';
import { Media } from './media/media.mjs';
import { Net } from './net/net.mjs';
import { Search } from './search/search.mjs';
import { Settings } from './settings/settings.mjs';
import { Supervisor } from './supervisor/supervisor.mjs';

export async function createApplication(backend, net = new Net()) {
  const registry = new ModuleRegistry();
  const supervisor = new Supervisor(registry);
  registry.register('PERSISTENT_STORAGE', new PersistentStorage(backend));
  registry.register('NET', net);
  const targets = new Map();
  function target(name, execute) {
    targets.set(name, async (...args) => {
      try {
        return await execute(...args);
      } catch (error) {
        supervisor.report(name, error);
        return rejected(error.message);
      }
    });
  }

  target('MEDIA', async (action, value, command) => {
    if (action === 'PLAY') {
      const result = await media.play(value, command.group === 'SHORTS' ? 'short' : 'video');
      if (result.accepted) await feed.advance();
      return result;
    }
    const result = await media.execute(action, value);
    if (result.accepted && action === 'EXPAND') control.openModal('WATCH');
    if (result.accepted && ['PIP', 'STOP'].includes(action) && control.context === 'WATCH') control.back();
    return result;
  });
  target('SEARCH', (action, value) => search.execute(action, value));
  target('SETTINGS', (action, value) => settings.execute(action, value));
  target('CONTROL', action => {
    if (control.context === 'SEARCH') search.cancel();
    let moved;
    if (action === 'BACK') {
      if (control.context === 'WATCH') media.execute('PIP');
      moved = control.back();
    } else if (action === 'SEARCH') moved = control.push('SEARCH');
    else moved = control.selectRoot(action);
    return moved ? accepted : rejected('Переход недоступен');
  });

  const control = registry.register('CONTROL', new NavigationControl('HOME', targets));
  const publish = control.publish.bind(control);
  const feed = registry.register('FEED', new Feed(registry.get('NET'), publish));
  const media = registry.register('MEDIA', new Media(registry.get('NET'), registry.get('PERSISTENT_STORAGE'), publish));
  const search = registry.register('SEARCH', new Search(registry.get('NET'), registry.get('FEED'), publish));
  const settings = registry.register('SETTINGS', new Settings(registry.get('PERSISTENT_STORAGE'), registry.get('MEDIA'), publish));
  const roots = ['HOME', 'SHORTS', 'SETTINGS'];
  const navigation = [...roots, 'SEARCH', 'BACK'].map(action => offer('NAV', action, 'CONTROL'));
  publish('CONTROL', context => navigation.filter(({ action }) => {
    if (context === 'SEARCH' || context === 'WATCH') return action === 'BACK';
    return action !== 'BACK' && action !== context;
  }));
  await supervisor.init();
  registry.register('SUPERVISOR', supervisor);
  return { control, feed, media, search, settings, supervisor, registry };
}
