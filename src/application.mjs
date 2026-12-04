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

  target('FEED', (action, value, command, dispatch) => {
    if (['PLAY', 'OPEN_CHANNEL'].includes(action) && control.context === 'SEARCH') search.cancel();
    return feed.execute(action, value, command, dispatch);
  });
  target('MEDIA', async (action, value, command, dispatch) => {
    if (action === 'PLAY') {
      let result,queue=null;
      try {
        queue=feed.preparePlayback(command.group,value);
        result = await media.play(value.contentId, value.kind, null, value.playbackContext,queue,null,value.kind==='short'?feed.shortScope:null);
      } catch (error) {
        supervisor.report('MEDIA', error);
        result = rejected(error.message);
      }
      feed.settlePlay(dispatch, result,queue);
      return result;
    }
    if(action==='STOP' && media.session?.kind==='short'){
      const closed=media.leaveShorts(null,true);
      feed.onShortsClosed(closed);
      feed.closeShortView(closed.restored);
      return accepted;
    }
    const result = await media.execute(action, value);
    if (result.accepted && action === 'RESTORE') {feed.onMediaRestored();feed.closeShortView(true);}
    return result;
  });
  target('SEARCH', (action, value) => search.execute(action, value));
  target('SETTINGS', (action, value) => settings.execute(action, value));
  target('CONTROL', async action => {
    if (control.context === 'SEARCH') search.cancel();
    let moved;
    const previous=control.context;
    if(action==='BACK'&&previous==='SHORT_VIEW'){
      const result=media.leaveShorts(null,true);
      if(result.closed||result.cancelled)feed.onShortsClosed(result);
      moved=feed.closeShortView(media.session?.kind==='video');
    } else if (action === 'BACK') {
      moved = control.back();
    } else if (action === 'SEARCH') moved = control.push('SEARCH');
    else moved = control.selectRoot(action);
    if (moved) {
      const loaded=await feed.ensureActive();
      if (loaded.accepted && feed.shortScope && (action==='SHORTS'||(action==='BACK'&&!['WATCH','SHORT_VIEW'].includes(previous)))) await feed.startShorts();
    }
    return moved ? accepted : rejected('Переход недоступен');
  });

  const control = registry.register('CONTROL', new NavigationControl('HOME', targets));
  const publish = control.publish.bind(control);
  const feed = registry.register('FEED', new Feed(registry.get('NET'), control, supervisor.report.bind(supervisor)));
  const media = registry.register('MEDIA', new Media(registry.get('NET'), registry.get('PERSISTENT_STORAGE'), publish, () => feed.onMediaStopped(), id=>feed.continuePlayback(id), (queue,item)=>feed.onQueueItem(queue,item)));
  feed.onViewingScopeChanged=scope=>{
    const result=media.leaveShorts(scope);
    if(result.closed||result.cancelled)feed.onShortsClosed(result);
  };
  const search = registry.register('SEARCH', new Search(registry.get('NET'), registry.get('FEED'), publish));
  const settings = registry.register('SETTINGS', new Settings(registry.get('PERSISTENT_STORAGE'), registry.get('MEDIA'), publish));
  const roots = ['HOME', 'SHORTS', 'SUBSCRIPTIONS', 'SETTINGS'];
  const navigation = [...roots, 'SEARCH', 'BACK'].map(action => offer('NAV', action, 'CONTROL'));
  publish('CONTROL', context => navigation.filter(({ action }) => {
    if (context.startsWith('CHANNEL:')) return false;
    if (context === 'SEARCH' || context === 'WATCH' || context === 'SHORT_VIEW') return action === 'BACK';
    return action !== 'BACK' && action !== context;
  }));
  await supervisor.init();
  registry.register('SUPERVISOR', supervisor);
  return { control, feed, media, search, settings, supervisor, registry };
}
