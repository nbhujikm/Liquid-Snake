import { NavigationControl } from './control/navigation.mjs';
import { ModuleRegistry, PersistentStorage } from './infrastructure/runtime.mjs';
import { Feed } from './feed/feed.mjs';
import { Media } from './media/media.mjs';
import { Net } from './net/net.mjs';
import { Search } from './search/search.mjs';
import { Settings } from './settings/settings.mjs';
import { Supervisor } from './supervisor/supervisor.mjs';

export async function createApplication(backend, net = new Net(), {modules = [], visibility, media: mediaBlock = new Media()} = {}) {
  const registry = new ModuleRegistry();
  registry.register('PERSISTENT_STORAGE', new PersistentStorage(backend));
  registry.register('NET', net);
  const control = registry.register('CONTROL', new NavigationControl('HOME'));
  const media = registry.register('MEDIA', mediaBlock);
  const feed = registry.register('FEED', new Feed());
  const search = registry.register('SEARCH', new Search());
  const settings = registry.register('SETTINGS', new Settings());
  const supervisor = registry.register('SUPERVISOR', new Supervisor(registry, visibility));
  for (const [address, block] of modules) registry.register(address, block);
  await supervisor.init();
  return {control, feed, media, search, settings, supervisor, registry};
}
