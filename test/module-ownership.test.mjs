import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from './support/test-application.mjs';
import {Net} from './support/demo-net.mjs';

function storage(initial={}){
  const values=new Map(Object.entries(initial));
  return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
}
async function setup(backend=storage(),net=new Net()){
  const app=await createApplication(backend,net);
  const command=(action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
  const run=(action,id,value)=>app.control.activate(command(action,id),value);
  return {...app,command,run};
}

test('BACK has a single owner in every hierarchical context; no separate PIP command',async()=>{
  const {control,run,command}=await setup();
  assert.equal(command('BACK'),undefined);
  for(const open of [()=>run('SEARCH'),()=>run('OPEN_CHANNEL','CHANNEL1'),()=>run('PLAY','VID1')]){
    await open();
    const backs=control.snapshot().commands.filter(c=>c.action==='BACK');
    assert.equal(backs.length,1);
    assert.equal(backs[0].provider,'CONTROL');
    assert.equal(backs[0].target,'CONTROL');
    assert.equal(command('PIP'),undefined);
    await run('BACK');
    assert.equal(control.context,'HOME');
  }
});
test('navigation observers are not notified by command publication or media seek',async()=>{
  const {control,media,run}=await setup();
  const navigation=[],sessions=[];
  const offNav=control.subscribeNavigation((next,previous)=>navigation.push([previous.context,next.context]));
  const offMedia=media.subscribeSession(event=>sessions.push(event.type));
  await run('PLAY','VID1');
  assert.deepEqual(navigation,[['HOME','WATCH']]);
  assert.deepEqual(sessions,['play-settled']);
  await run('SEEK',undefined,35);
  await run('PAUSE');
  assert.equal(navigation.length,1);
  assert.deepEqual(sessions,['play-settled','position','playback-state']);
  await run('BACK');
  assert.deepEqual(navigation.at(-1),['WATCH','HOME']);
  assert.equal(sessions.length,3);
  offNav();offMedia();
});
test('direct CONTROL navigation changes drive MEDIA and FEED independently of command executor',async()=>{
  const {control,feed,media}=await setup();
  assert.equal(control.selectRoot('SHORTS'),true);
  await control.navigationSettled();
  const queue=feed.playContext.containerId;
  assert.equal(media.session.kind,'short');
  assert.equal(control.selectRoot('HOME'),true);
  await control.navigationSettled();
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(queue,'SHORTS');assert.ok(feed.collection(queue));
});
test('PiP setting migrates old configuration, persists, and BACK closes ordinary session when disabled',async()=>{
  const backend=storage({'liquid-snake.MEDIA':JSON.stringify({background:false})});
  const {control,feed,media,run,command}=await setup(backend);
  assert.equal(media.config.pip,true);
  assert.equal(media.capabilities.background,false);
  await run('SETTINGS');
  await run('PIP_ENABLED',undefined,false);
  assert.equal(media.config.pip,false);
  assert.deepEqual(JSON.parse(backend.getItem('liquid-snake.MEDIA')),{pip:false,autoplay:true});
  assert.equal((await setup(backend)).media.config.pip,false);
  await run('HOME');
  await run('PLAY','VID1');
  const queue=feed.playContext.containerId;
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(queue),null);
  assert.equal(command('EXPAND'),undefined);
});
test('disabling PiP while ordinary video is minimized ends session immediately',async()=>{
  const {control,feed,media,run,command}=await setup();
  await run('PLAY','VID1');
  await run('BACK');
  const queue=feed.playContext.containerId;
  assert.equal(media.session.id,'VID1');
  await run('SETTINGS');
  await run('PIP_ENABLED',undefined,false);
  assert.equal(control.context,'SETTINGS');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(queue),null);
  assert.equal(command('EXPAND'),undefined);
  await run('PIP_ENABLED',undefined,true);
  await run('HOME');await run('PLAY','VID2');await run('BACK');
  assert.equal(media.session.id,'VID2');
  assert.ok(command('EXPAND'));
});
test('PiP disabled: opening a channel from WATCH cannot restore the ended session',async()=>{
  const {control,feed,media,run}=await setup();
  await run('SETTINGS');await run('PIP_ENABLED',undefined,false);
  await run('HOME');await run('PLAY','VID1');
  await run('OPEN_CHANNEL','CHANNEL1');
  assert.equal(feed.channel().id,'CHANNEL1');
  assert.equal(media.session,null);
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.equal(feed.activeContainer,'HOME');
});
test('PiP disabled: BACK cancels pending media and late response cannot resurrect session',async()=>{
  class LateNet extends Net{
    release;
    async request(source,operation,value,signal){
      if(source==='IFRAME')await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value);
    }
  }
  const net=new LateNet();
  const {control,feed,media,run}=await setup(storage({'liquid-snake.MEDIA':JSON.stringify({background:true,pip:false})}),net);
  const play=run('PLAY','VID1');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof net.release,'function');
  await run('BACK');
  net.release();
  assert.equal((await play).results.MEDIA.accepted,false);
  assert.equal(control.context,'HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.snapshot().containers.filter(c=>['watch','short_library'].includes(c.requestContext.kind)).length,0);
});
test('Shorts close independently of PiP configuration',async()=>{
  const {feed,media,run}=await setup(storage({'liquid-snake.MEDIA':JSON.stringify({background:true,pip:false})}));
  await run('SHORTS');await run('NEXT');await run('HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  await run('SEARCH');await run('QUERY',undefined,'SHORT');await run('PLAY','SHORT1');
  await run('BACK');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
});

test('PiP disabled: a Short opened from WATCH survives ending the ordinary video',async()=>{
  class MixedNet extends Net{
    async request(source,operation,value,signal){
      const result=await super.request(source,operation,value,signal);
      if(source==='FEED'&&operation==='collection'&&value.context.kind==='watch')
        return {...result,rows:[...result.rows,{id:'SHORT1',kind:'short',title:'Short 1'}]};
      return result;
    }
  }
  const {control,feed,media,run}=await setup(storage({'liquid-snake.MEDIA':JSON.stringify({background:true,pip:false})}),new MixedNet());
  await run('PLAY','VID1');
  const old=feed.playContext.containerId;
  assert.equal((await run('PLAY','SHORT1')).accepted,true);
  assert.equal(control.context,'SHORT_VIEW');
  assert.equal(media.session.kind,'short');
  assert.equal(feed.playContext.kind,'short');
  assert.equal(feed.collection(old),null);
  await run('BACK');
  assert.equal(control.context,'HOME');
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
});
test('PiP enabled: a Short opened from WATCH returns to the original ordinary session',async()=>{
  class MixedNet extends Net{
    async request(source,operation,value,signal){
      const result=await super.request(source,operation,value,signal);
      if(source==='FEED'&&operation==='collection'&&value.context.kind==='watch')
        return {...result,rows:[...result.rows,{id:'SHORT1',kind:'short',title:'Short 1'}]};
      return result;
    }
  }
  const {control,feed,media,run}=await setup(storage(),new MixedNet());
  await run('PLAY','VID1');await run('SEEK',undefined,42);await run('PAUSE');
  const original=media.session,play=feed.playContext;
  await run('PLAY','SHORT1');
  assert.equal(control.context,'SHORT_VIEW');
  assert.equal(media.session.kind,'short');
  await run('BACK');
  assert.equal(control.context,'WATCH');
  assert.deepEqual(media.session,original);
  assert.deepEqual(feed.playContext,play);
});

test('command delivery uses bound executors after startup and never requests recovery', async () => {
  const {registry, supervisor, control, run, media} = await setup();
  const lookups = [];
  const get = registry.get.bind(registry);
  registry.get = name => { lookups.push(name); return get(name); };
  let recoveries = 0;
  supervisor.recover = () => { recoveries++; };
  await run('PLAY', 'VID1');
  await run('PAUSE');
  await run('BACK');
  assert.equal(media.session.state, 'PAUSED');
  assert.equal(control.context, 'HOME');
  assert.equal(recoveries, 0);
  assert.deepEqual(lookups, []);
});

for (const pip of [true, false]) {
  test('healthy FEED stays in WATCH and a failed continuation is recovered in place, pip=' + pip, async () => {
    class FailingContinuation extends Net {
      fail = true;
      attempts = 0;
      async request(source, operation, value, signal) {
        if (operation === 'continuation' && value.context.kind === 'watch') {
          this.attempts++;
          if (this.fail) throw new Error('lost recommendations connection');
        }
        return super.request(source, operation, value, signal);
      }
    }
    const net = new FailingContinuation();
    const {run, control, media, feed, supervisor, command} = await setup(
      storage({'liquid-snake.MEDIA': JSON.stringify({background: true, pip})}), net);
    await run('PLAY', 'VID1');
    await run('SEEK', undefined, 41);
    await run('PAUSE');
    const session = media.session, play = feed.playContext, nav = control.navigationSnapshot();
    const ids = feed.collection().contentIds;
    assert.equal((await supervisor.recover('FEED')).accepted, false);
    assert.equal((await run('LOAD_MORE')).accepted, false);
    assert.equal(feed.collection().loadState, 'ERROR');
    assert.equal(net.attempts, 1);
    net.fail = false;
    const attempts = await Promise.all([supervisor.recover('FEED'), supervisor.recover('FEED')]);
    assert.ok(attempts.every(r => r.accepted));
    assert.equal(net.attempts, 2);
    assert.equal((await supervisor.recover('FEED')).accepted, false);
    assert.deepEqual(control.navigationSnapshot(), nav);
    assert.deepEqual(feed.playContext, play);
    assert.deepEqual(media.session, session);
    assert.deepEqual(feed.collection().contentIds.slice(0, ids.length), ids);
    assert.equal(feed.collection().contentIds.length, 6);
    assert.ok(command('OPEN_COMMENTS'));
    for (let i = 0; i < 3; i++) assert.equal((await run('NEXT')).accepted, true);
    assert.equal(media.session.id, 'VID4');
    assert.equal(feed.playContext.containerId, play.containerId);
  });
}

test('already retried collection does not cause another reload or host restart', async () => {
  class RetryNet extends Net {
    fail = false;
    watchReads = 0;
    async request(source, operation, value, signal) {
      if (value?.context?.kind === 'watch') {
        this.watchReads++;
        if (this.fail) throw new Error('WATCH refresh failed');
      }
      return super.request(source, operation, value, signal);
    }
  }
  const net = new RetryNet();
  const {run, supervisor, control, media} = await setup(storage(), net);
  await run('PLAY', 'VID1');
  net.fail = true;
  assert.equal((await run('REFRESH')).accepted, false);
  net.fail = false;
  assert.equal((await run('REFRESH')).accepted, true);
  const reads = net.watchReads;
  let restarts = 0;
  assert.equal((await supervisor.recover('FEED', () => { restarts++; })).accepted, true);
  assert.equal(restarts, 0);
  assert.equal(net.watchReads, reads);
  assert.equal(control.context, 'WATCH');
  assert.equal(media.session.id, 'VID1');
});

test('PLAY reports MEDIA confirmation even while FEED delivery is held', async () => {
  const {feed, media, control, run} = await setup();
  const gate = Promise.withResolvers(), delivered = Promise.withResolvers();
  const execute = feed.execute.bind(feed);
  feed.execute = async (...args) => {
    await gate.promise;
    const result = await execute(...args);
    delivered.resolve(result);
    return result;
  };
  const result = await run('PLAY', 'VID1');
  assert.equal(result.accepted, true);
  assert.equal(result.results.MEDIA.accepted, true);
  assert.equal(result.results.FEED, undefined);
  assert.equal(feed.playContext.contentId, 'VID1');
  gate.resolve();
  assert.equal((await delivered.promise).accepted, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(control.context, 'WATCH');
  assert.equal(feed.collection().loadState, 'READY');
  assert.equal(feed.playContext.containerId, media.session.containerId);
});

test('failed playback preparation releases tentative PLAY before a late FEED delivery', async () => {
  const {feed, media, control, run} = await setup();
  const gate = Promise.withResolvers(), delivered = Promise.withResolvers();
  const execute = feed.execute.bind(feed);
  feed.execute = async (...args) => {
    await gate.promise;
    const result = await execute(...args);
    delivered.resolve(result);
    return result;
  };
  media.readLaunch = () => null;
  const result = await run('PLAY', 'VID1');
  assert.equal(result.accepted, false);
  assert.equal(result.results.MEDIA.accepted, false);
  gate.resolve();
  assert.equal((await delivered.promise).accepted, false);
  assert.equal(control.context, 'HOME');
  assert.equal(media.session, null);
  assert.equal(feed.playContext, null);
  assert.ok(feed.snapshot().containers.every(c => c.permanent));
});

test('delayed delivery of PLAY cannot start a Short after leaving its viewing context', async () => {
  const {media, feed, run, control} = await setup();
  await run('SEARCH');
  await run('QUERY', undefined, 'SHORT');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const execute = media.execute.bind(media);
  media.execute = async (...args) => { await gate; return execute(...args); };
  const pending = run('PLAY', 'SHORT1');
  await run('BACK');
  release();
  assert.equal((await pending).results.MEDIA.accepted, false);
  assert.equal(control.context, 'SEARCH');
  assert.equal(media.session, null);
  assert.equal(feed.playContext, null);
  assert.ok(feed.snapshot().containers.every(c => !c.id.startsWith('PLAY:')));
});

test('slow recommendations do not block PREVIOUS; late rows cannot overwrite the current container', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  class SlowWatch extends Net {
    async request(source, operation, value, signal) {
      if (value?.context?.kind === 'watch' && value.context.contentId === 'VID2') {
        await gate;
        return super.request(source, operation, value);
      }
      return super.request(source, operation, value, signal);
    }
  }
  const {run, media, feed, command} = await setup(storage(), new SlowWatch());
  await run('PLAY', 'VID1');
  const first = run('NEXT');
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(media.session.id, 'VID2');
    const obsolete = feed.activeContainer;
    assert.equal(feed.collection().loadState, 'LOADING');
    assert.equal(command('NEXT'),undefined);
    assert.ok(command('PREVIOUS'));
    assert.equal((await first).accepted, true);
    assert.equal((await run('PREVIOUS')).accepted, true);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(media.session.id, 'VID1');
    assert.equal(feed.playContext.contentId, 'VID1');
    assert.equal(feed.activeContainer,obsolete);
    assert.equal(feed.collection(obsolete).requestContext.contentId,'VID1');
    assert.deepEqual(feed.collection(obsolete).contentIds,['VID2','VID3','VID4']);
  } finally { release(); }
});

test('MEDIA rejects delayed player commands at delivery after a new PLAY', async () => {
  const {run, media, feed, command, control} = await setup();
  await run('PLAY', 'VID1');
  const old = command('PAUSE'), oldPlay = feed.playContext;
  const execute = media.execute.bind(media);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  media.execute = async (...args) => {
    if (args[0] === 'PAUSE') await gate;
    return execute(...args);
  };
  const pause = control.activate(old);
  await run('PLAY','VID3');
  release();
  assert.equal((await pause).accepted, false);
  assert.equal(media.session.state, 'PLAYING');
  assert.equal(feed.playContext.contentId, 'VID3');
  assert.equal(feed.collection().requestContext.contentId, 'VID3');
  assert.equal(feed.collection(oldPlay.containerId), null);
  assert.equal(control.context, 'WATCH');
  await run('BACK');
  assert.equal((await run('EXPAND')).accepted, true);
  await run('STOP');
  assert.equal(feed.playContext, null);
});

test('late failure of superseded PLAY cannot close WATCH during a newer PLAY with PiP disabled', async () => {
  class GatedStreams extends Net {
    waiting = new Map();
    async request(source, operation, value, signal) {
      if (source === 'IFRAME') await new Promise(resolve => this.waiting.set(value, resolve));
      return super.request(source, operation, value, signal);
    }
  }
  const net = new GatedStreams();
  const {run, media, feed, control} = await setup(
    storage({'liquid-snake.MEDIA': JSON.stringify({background: true, pip: false})}), net);
  const old = run('PLAY', 'VID1');
  await new Promise(resolve=>setImmediate(resolve));
  const newer = run('PLAY','VID3');
  net.waiting.get('VID1')();
  assert.equal((await old).results.MEDIA.accepted, false);
  assert.equal(control.context, 'WATCH');
  net.waiting.get('VID3')();
  assert.equal((await newer).accepted, true);
  assert.equal(media.session.id, 'VID3');
  assert.equal(feed.playContext.contentId, 'VID3');
  assert.equal(feed.collection().requestContext.contentId, 'VID3');
  const queues=feed.snapshot().containers.filter(c=>c.requestContext.kind==='watch');
  assert.deepEqual(queues.map(c=>c.id),[feed.playContext.containerId]);
});

test('feature modules offer entry actions and may withdraw them independently of UI and navigation', async () => {
  const {control, run, command} = await setup();
  assert.equal(command('SHORTS').provider, 'FEED');
  assert.equal(command('SETTINGS').provider, 'SETTINGS');
  const search = command('SEARCH');
  assert.equal(search.provider, 'SEARCH');
  assert.deepEqual(control.snapshot().commandsByProvider.get('CONTROL'), []);
  control.publish('SEARCH', []);
  assert.equal(control.activate(search).accepted, false);
  assert.equal(command('SEARCH'), undefined);
  assert.equal((await run('PLAY', 'VID1')).accepted, true);
  assert.equal(command('BACK').provider, 'CONTROL');
  assert.equal(command('SETTINGS'), undefined);
  assert.equal(command('NEXT').provider, 'MEDIA');
});
