import { NavigationControl } from './control/navigation.mjs';
import { ModuleRegistry, PersistentStorage, rejected } from './infrastructure/runtime.mjs';
import { Feed } from './feed/feed.mjs';
import { Media } from './media/media.mjs';
import { Net } from './net/net.mjs';
import { Search } from './search/search.mjs';
import { Settings } from './settings/settings.mjs';
import { Supervisor } from './supervisor/supervisor.mjs';

export async function createApplication(backend, net = new Net()) {
  const registry = new ModuleRegistry();
  const supervisor = new Supervisor(registry);
  const report=supervisor.report.bind(supervisor);
  const record = supervisor.record.bind(supervisor);
  const storage=registry.register('PERSISTENT_STORAGE',new PersistentStorage(backend));
  registry.register('NET',net);
  const control=registry.register('CONTROL',new NavigationControl('HOME', undefined, report));
  const publish=control.publish.bind(control);
  const feed=registry.register('FEED',new Feed(net,control,report,record));
  const media=registry.register('MEDIA',new Media(net,storage,publish,{
    readLaunch:feed.readLaunch.bind(feed),
    requestAdjacent:feed.requestAdjacent.bind(feed),
    report,record,batch:control.batch.bind(control)
  }));
  const search=registry.register('SEARCH',new Search(net,feed,publish));
  const settings=registry.register('SETTINGS',new Settings(storage,media,publish));

  for (const [name, module] of registry.entries()) {
    if (typeof module.execute !== 'function') continue;
    control.bindTarget(name, async (...args) => {
      try { return await module.execute(...args); }
      catch (error) { report(name, error); return rejected(error.message); }
    });
  }
  control.subscribeNavigation(media.observeNavigation.bind(media), 'MEDIA');
  control.subscribeNavigation(search.observeNavigation.bind(search), 'SEARCH');
  control.subscribeNavigation(feed.observeNavigation.bind(feed), 'FEED');
  feed.subscribeQueueAvailability(media.observeQueueAvailability.bind(media), error => report('MEDIA', error));
  media.subscribeSession(feed.observeMedia.bind(feed), error => report('FEED', error));
  media.observeNavigation(control.navigationSnapshot());
  control.publishBack();
  await supervisor.init();
  registry.register('SUPERVISOR',supervisor);
  return {control,feed,media,search,settings,supervisor,registry};
}
