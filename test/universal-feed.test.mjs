import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from '../src/application.mjs';
import {Net} from './support/demo-net.mjs';

class RecordingNet extends Net {
  calls=[];
  async request(source,operation,value,signal){
    this.calls.push({source,operation,value});
    return super.request(source,operation,value,signal);
  }
}
async function setup(net=new RecordingNet()){
  const app=await createApplication({getItem:()=>null,setItem:()=>{}},net);
  const command=(action,id,group)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id)&&(!group||c.group===group));
  const run=(action,id,value,group)=>app.control.activate(command(action,id,group),value);
  return {...app,net,command,run};
}
test('generic NET sections support nesting and ancestor switches without replacing root cache',async()=>{
  class NestedNet extends RecordingNet{
    async request(source,operation,value,signal){
      if(value?.context?.kind==='nested')return {rows:[{id:'VID3',kind:'video',title:'Видео 3'}],continuation:null};
      const result=await super.request(source,operation,value,signal);
      if(value?.context?.kind==='home_tab'&&operation==='collection'){
        result.sections=[{id:'all',label:'Все',requestContext:value.context},
          {id:'nested',label:'Динамическая',requestContext:{kind:'nested'}}];
        result.defaultSection='all';
      }
      return result;
    }
  }
  const {feed,run,command,net}=await setup(new NestedNet());
  const root=feed.collection();
  await run('SELECT_SECTION','discover');
  const child=feed.collection();
  assert.equal(child.parent,'HOME');
  assert.equal(feed.globalContainer,child.id);
  assert.ok(command('SELECT_SECTION','nested',child.id));
  await run('SELECT_SECTION','nested',undefined,child.id);
  const nested=feed.collection();
  assert.equal(nested.parent,child.id);
  assert.deepEqual(nested.contentIds,['VID3']);
  assert.equal(feed.sectionMenus().length,2);
  const calls=net.calls.length;
  await run('SELECT_SECTION','all',undefined,'HOME');
  assert.deepEqual(feed.collection(),root);
  await run('SELECT_SECTION','discover',undefined,'HOME');
  assert.deepEqual(feed.collection(),nested);
  assert.equal(net.calls.length,calls);
  await run('SELECT_SECTION','all',undefined,child.id);
  assert.deepEqual(feed.collection(),child);
});
test('GLOBAL and PLAY are independent; MEDIA owns NEXT and PREVIOUS even in settings',async()=>{
  const {feed,media,run,command,control,net}=await setup();
  const home=feed.collection();
  await run('PLAY','VID1');
  assert.equal(feed.globalContainer,'HOME');
  const play=feed.playContext;
  assert.equal(play.sourceId,'HOME');
  assert.equal(play.contentId,'VID1');
  assert.equal(play.containerId,feed.activeContainer);
  assert.equal(command('NEXT').target, 'MEDIA');
  assert.equal(command('NEXT').provider,'MEDIA');
  assert.equal(command('PREVIOUS'),undefined);
  await run('BACK');
  await run('SETTINGS');
  assert.equal(feed.globalContainer,null);
  const globalCalls=net.calls.filter(c=>c.value?.context?.kind==='home').length;
  await run('NEXT');
  assert.equal(media.session.id,'VID2');
  assert.equal(feed.playContext.containerId,play.containerId);
  assert.equal(feed.playContext.contentId,'VID2');
  assert.equal(control.context,'SETTINGS');
  await run('NEXT');
  await run('NEXT');
  assert.equal(media.session.id,'VID4');
  assert.equal(feed.playContext.contentId,'VID4');
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='home').length,globalCalls);
  assert.deepEqual(feed.collection('HOME'),home);
  await run('PREVIOUS');
  assert.equal(media.session.id,'VID3');
  await run('EXPAND');
  assert.equal(feed.activeContainer,play.containerId);
  assert.equal(feed.collection().requestContext.contentId,'VID3');
  await run('STOP');
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(play.containerId),null);
  assert.equal(media.session,null);
  assert.equal(control.context,'SETTINGS');
});
test('root Shorts autoplays first and extends the original paginated sequence',async()=>{
  const {feed,media,run,command,net}=await setup();
  await run('SHORTS');
  assert.equal(media.session.id,'SHORT1');
  assert.equal(feed.globalContainer,'SHORTS');
  assert.equal(feed.shortsView().id,'SHORT1');
  assert.equal(command('PREVIOUS'),undefined);
  assert.equal(command('NEXT').provider,'MEDIA');
  const root=feed.collection();
  const containerId=feed.playContext.containerId;
  for(let i=2;i<=12;i++){
    assert.equal((await run('NEXT')).accepted,true);
    assert.equal(media.session.id,'SHORT'+i);
    assert.equal(feed.shortsView().id,'SHORT'+i);
  }
  assert.equal(command('NEXT'),undefined);
  assert.equal(feed.shortsView().count,12);
  assert.equal(feed.collection('SHORTS').id,root.id);
  assert.equal(feed.collection('SHORTS').contentIds.length,12);
  assert.equal(net.calls.filter(c=>c.source==='FEED'&&c.operation==='continuation'&&c.value.context.kind==='shorts').length,3);
  await run('PREVIOUS');
  assert.equal(media.session.id,'SHORT11');
  await run('STOP');
  assert.equal(containerId,'SHORTS');assert.ok(feed.collection(containerId));
  assert.equal(command('NEXT'),undefined);
});
test('channel Shorts uses author sequence; restored video retains original queue and position',async()=>{
  const {feed,media,run,command}=await setup();
  await run('PLAY','VID1');
  await run('SEEK',undefined,42);
  await run('PAUSE');
  const session=media.session,play=feed.playContext;
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('SELECT_CHANNEL_TAB','shorts');
  assert.equal(media.session.id,'SHORT1');
  assert.equal(feed.playContext.sourceId,'CHANNEL:CHANNEL1:TAB:shorts');
  await run('NEXT');
  assert.equal(media.session.id,'SHORT3');
  await run('NEXT');
  await run('NEXT');
  assert.equal(media.session.id,'SHORT7');
  await run('RESTORE');
  assert.deepEqual(media.session,session);
  assert.deepEqual(feed.playContext,play);
  assert.equal(feed.playContext.sourceId,'HOME');
  assert.equal(feed.shortsView().active,false);
  assert.equal(command('NEXT').provider,'MEDIA');
  await run('NEXT');
  assert.equal(media.session.id,'VID2');
});
test('failed NEXT preserves confirmed item and can be retried',async()=>{
  class FailingNet extends RecordingNet{
    fail=true;
    async request(source,operation,value,signal){
      if(source==='MEDIA'&&(typeof value==='string'?value:value.id)==='SHORT2'&&this.fail)throw Error('unavailable');
      return super.request(source,operation,value,signal);
    }
  }
  const net=new FailingNet();
  const {feed,media,run,command}=await setup(net);
  await run('SHORTS');
  const before=feed.playContext;
  assert.equal((await run('NEXT')).accepted,false);
  assert.equal(media.session.id,'SHORT1');
  assert.deepEqual(feed.playContext,before);
  assert.ok(command('RETRY_STREAM'));
  net.fail=false;
  await run('RETRY_STREAM');
  assert.equal(media.session.id,'SHORT2');
});
test('obsolete continuation cannot resurrect a stopped PLAY',async()=>{
  class DelayedNet extends RecordingNet{
    release;
    async request(source,operation,value,signal){
      if(source==='FEED'&&operation==='continuation'&&value.context.kind==='shorts')await new Promise(r=>{this.release=r;});
      return super.request(source,operation,value); // deliberately ignores cancellation
    }
  }
  const net=new DelayedNet();
  const {feed,media,run,command}=await setup(net);
  await run('SHORTS');
  await run('NEXT');await run('NEXT');
  const queue=feed.playContext.containerId;
  const pending=run('NEXT');
  assert.equal(command('NEXT'),undefined);
  await run('STOP');
  net.release();
  assert.equal((await pending).accepted,false);
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(queue,'SHORTS');assert.ok(feed.collection(queue));
});
test('COMMENTS is a real child collection loaded with the common FEED loader',async()=>{
  const {feed,run}=await setup();
  await run('PLAY','VID1');
  const watch=feed.activeContainer;
  const id=watch+':COMMENTS';
  assert.equal(feed.collection(id).loadState,'IDLE');
  await run('OPEN_COMMENTS');
  assert.equal(feed.collection(id).parent,watch);
  assert.equal(feed.collection(id).loadState,'READY');
  assert.deepEqual(feed.items(id),feed.comments().rows);
  assert.equal(feed.globalContainer,'HOME');
  assert.equal(feed.activeContainer,watch);
});

test('one MEDIA NEXT skips unrelated, empty and duplicate-only Shorts pages', async () => {
  class MixedPages extends Net {
    cursors = [];
    streams = [];
    async request(source, operation, value, signal) {
      if (source === 'MEDIA') this.streams.push(value);
      if (value?.context?.kind !== 'shorts') return super.request(source, operation, value, signal);
      const pages = [
        [{id: 'SHORT1', kind: 'short'}], [{id: 'VID1', kind: 'video'}], [],
        [{id: 'SHORT1', kind: 'short'}], [{id: 'SHORT2', kind: 'short', playbackContext: {stream: 2}}]
      ];
      const page = value.continuation ?? 0;
      this.cursors.push(page);
      return {rows: pages[page], continuation: page + 1 < pages.length ? page + 1 : null};
    }
  }
  const net = new MixedPages();
  const {run, command, feed, media, control} = await setup(net);
  await run('SHORTS');
  const {containerId} = feed.playContext;
  const calls = [];
  const execute = media.execute.bind(media);
  media.execute = (...args) => { calls.push(args[0]); return execute(...args); };
  const old = command('NEXT');
  assert.equal(old.group, 'PLAYER');
  assert.equal(old.provider, 'MEDIA');
  assert.equal((await control.activate(old)).accepted, true);
  assert.deepEqual(calls, ['NEXT']);
  assert.deepEqual(net.cursors, [0, 1, 2, 3, 4]);
  assert.equal(control.context, 'SHORTS');
  assert.equal(media.session.id, 'SHORT2');
  assert.equal(feed.playContext.containerId, containerId);
  assert.equal(command('NEXT'), undefined);
  assert.equal((await control.activate(old)).accepted, false);
  assert.equal((await run('PREVIOUS')).accepted, true);
  assert.equal(media.session.id, 'SHORT1');
  assert.deepEqual(calls, ['NEXT', 'PREVIOUS']);
  assert.deepEqual(net.streams, ['SHORT1', {id: 'SHORT2', context: {stream: 2}}, 'SHORT1']);
});

test('a repeating continuation fails the step without replacing the confirmed item', async () => {
  class Cyclic extends Net {
    reads = 0;
    async request(source, operation, value, signal) {
      if (value?.context?.kind !== 'shorts') return super.request(source, operation, value, signal);
      if (operation === 'collection') return {rows: [{id:'SHORT1',kind:'short'}], continuation:'p'};
      this.reads++;
      if (this.reads > 2) throw Error('too many reads');
      return {rows: [], continuation: 'p'};
    }
  }
  const net = new Cyclic();
  const {run, media, feed} = await setup(net);
  await run('SHORTS');
  const before = feed.playContext;
  const result = await run('NEXT');
  assert.equal(result.accepted, false);
  assert.match(result.reason, /повторил/);
  assert.equal(net.reads, 1);
  assert.deepEqual(feed.playContext, before);
  assert.equal(media.session.id, 'SHORT1');
});

test('late candidate stream cannot undo STOP or replace a newer PLAY', async () => {
  class SlowCandidate extends Net {
    async request(source, operation, value, signal) {
      if (source === 'MEDIA' && value === 'VID2') {
        this.started();
        await new Promise(resolve => { this.release = resolve; });
        return super.request(source, operation, value);
      }
      return super.request(source, operation, value, signal);
    }
  }
  for (const replace of [false, true]) {
    const net = new SlowCandidate();
    const ready = new Promise(resolve => { net.started = resolve; });
    const {run, command, media, feed} = await setup(net);
    await run('PLAY', 'VID1');
    const before = feed.playContext;
    const pending = run('NEXT');
    await ready;
    assert.deepEqual(feed.playContext, before);
    assert.equal(command('NEXT'), undefined);
    if (replace) {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((await run('PLAY', 'VID3')).accepted, true);
    }
    else await run('STOP');
    net.release();
    assert.equal((await pending).accepted, false);
    assert.equal(media.session?.id, replace ? 'VID3' : undefined);
    assert.equal(feed.playContext?.contentId, replace ? 'VID3' : undefined);
    assert.equal(feed.collection(before.containerId), null);
  }
});

test('exhausting pages without a suitable item withdraws NEXT and keeps the confirmed session', async () => {
  class LastShortPage extends Net {
    async request(source, operation, value, signal) {
      if (value?.context?.kind !== 'shorts') return super.request(source, operation, value, signal);
      return operation === 'collection'
        ? {rows: [{id:'SHORT1',kind:'short'}], continuation:'p'}
        : {rows: [{id:'VID1',kind:'video'}], continuation:null};
    }
  }
  const {run, media, feed, command} = await setup(new LastShortPage());
  await run('SHORTS');
  const before = media.session;
  assert.equal((await run('NEXT')).accepted, false);
  assert.deepEqual(media.session, before);
  assert.equal(feed.playContext.contentId, before.id);
  assert.equal(command('NEXT'), undefined);
  assert.equal(command('PREVIOUS'), undefined);
});

for (const kind of ['video', 'short']) {
  for (const action of ['NEXT', 'PREVIOUS']) {
    test(action + ' retains confirmed ' + kind + ' collection and retries only the stream', async () => {
      const stream = Promise.withResolvers();
      class SplitNet extends RecordingNet {
        blocked = false;
        async request(source, operation, value, signal) {
          const result = await super.request(source, operation, value, signal);
          if (this.blocked && source === 'MEDIA') {
            await stream.promise;
            throw new Error('test stream failure');
          }
          return result;
        }
      }
      const net = new SplitNet();
      const {media, feed, run, command, control} = await setup(net);
      if (kind === 'video') await run('PLAY', 'VID1');
      else await run('SHORTS');
      if (action === 'PREVIOUS') await run('NEXT');
      const before = media.session;
      const id = (kind === 'video' ? 'VID' : 'SHORT') + (action === 'NEXT' ? 2 : 1);
      const old = feed.playContext.containerId;
      net.calls.length = 0;
      net.blocked = true;
      const pending = run(action);
      await new Promise(resolve => setImmediate(resolve));
      const selected = feed.playContext.containerId;
      assert.equal(selected,old);
      assert.equal(feed.collection(selected).loadState,'READY');
      assert.deepEqual(media.session,before);
      if(kind==='video')assert.equal(feed.collection(selected).requestContext.contentId,before.id);
      assert.deepEqual(net.calls.map(c=>[c.source,c.operation]),[['MEDIA','stream']]);
      assert.equal(net.calls[0].value,id);
      stream.resolve();
      assert.equal((await pending).accepted, false);
      assert.deepEqual(media.playbackError, {contentId:id, message:'test stream failure'});
      assert.equal(feed.playContext.containerId, selected);
      assert.deepEqual(media.session, before);
      const retry = command('RETRY_STREAM');
      assert.equal(retry.provider, 'MEDIA');
      assert.equal((await control.activate(retry)).accepted, false);
      assert.equal((await control.activate(retry)).accepted, false);
      net.blocked = false;
      assert.equal((await run('RETRY_STREAM')).accepted, true);
      assert.deepEqual(net.calls.map(c=>c.source),kind==='video'?['MEDIA','MEDIA','MEDIA','FEED']:['MEDIA','MEDIA','MEDIA']);
      assert.equal(media.playbackError, null);
      assert.equal(command('RETRY_STREAM'), undefined);
      assert.equal(media.session.id, id);
      assert.equal(feed.playContext.containerId, selected);
    });
  }
}

test('library failure belongs to FEED and leaves successful stream and selection intact', async () => {
  const gate = Promise.withResolvers();
  class OfflineWatch extends RecordingNet {
    async request(source, operation, value, signal) {
      if (value?.context?.kind === 'watch' && value.context.contentId === 'VID2') {
        await gate.promise;
        throw Error('library unavailable');
      }
      return super.request(source, operation, value, signal);
    }
  }
  const {run, media, feed, supervisor, command} = await setup(new OfflineWatch());
  await run('PLAY','VID1');
  assert.equal((await run('NEXT')).accepted, true);
  assert.equal(feed.collection().loadState, 'LOADING');
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(feed.collection().loadState, 'ERROR');
  assert.equal(supervisor.errors.at(-1).module, 'FEED');
  assert.equal(command('RETRY_STREAM'), undefined);
  assert.equal(media.session.id, 'VID2');
});

test('closing a failed Shorts transition revokes retry and preserves the cached sequence', async () => {
  const gate = Promise.withResolvers();
  class DelayedLibrary extends RecordingNet {
    async request(source, operation, value, signal) {
      if (source === 'MEDIA' && value === 'SHORT2') throw Error('offline');
      if (value?.context?.kind === 'short_library') await gate.promise;
      return super.request(source, operation, value);
    }
  }
  const {run, command, control, media, feed} = await setup(new DelayedLibrary());
  await run('SHORTS');
  assert.equal((await run('NEXT')).accepted, false);
  const retry = command('RETRY_STREAM'), library = feed.playContext.containerId;
  await run('HOME');
  assert.equal(command('RETRY_STREAM'), undefined);
  assert.equal((await control.activate(retry)).accepted, false);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(library,'SHORTS');assert.ok(feed.collection(library));
  assert.equal(media.playbackError, null);
  assert.equal(media.session, null);
});

test('playing a recommendation after a stream failure revokes retry and preserves its launch context', async () => {
  class OfflineVideo extends RecordingNet {
    async request(source, operation, value, signal) {
      if (source === 'MEDIA' && value === 'VID2') throw Error('stream unavailable');
      const result = await super.request(source, operation, value, signal);
      if (value?.context?.kind === 'watch' && value.context.contentId === 'VID1') {
        result.rows = [{id: 'VID9', kind: 'video', title: 'Recommendation', playbackContext: {from: 'VID1'}}];
      }
      return result;
    }
  }
  const {run, command, control, media, feed, net} = await setup(new OfflineVideo());
  await run('PLAY', 'VID1');
  assert.equal((await run('NEXT')).accepted, false);
  const retry = command('RETRY_STREAM');
  const library = feed.playContext.containerId;
  assert.ok(retry);
  assert.equal((await run('PLAY', 'VID9', undefined, library)).accepted, true);
  assert.equal(media.session.id, 'VID9');
  assert.equal(feed.playContext.contentId, 'VID9');
  assert.equal(feed.metadata('VID9').title, 'Видео 9'); // confirmed current metadata supersedes card title
  assert.deepEqual(net.calls.filter(call => call.source === 'MEDIA').at(-1).value,
    {id: 'VID9', context: {from: 'VID1'}});
  const calls = net.calls.length;
  assert.equal((await control.activate(retry)).accepted, false);
  assert.equal(net.calls.length, calls);
  assert.equal(media.playbackError, null);
});


test('channel tabs remain cached independently of temporary media collections',async()=>{
  const {feed,run,command,media,net}=await setup();
  await run('PLAY','VID1');
  const ordinary=feed.playContext;
  await run('OPEN_CHANNEL','CHANNEL1');
  await run('SELECT_CHANNEL_TAB','playlists');
  const playlists=feed.activeContainer;
  assert.ok(feed.channel().items.length>0);
  assert.ok(feed.channel().items.every(row=>row.kind==='playlist'));
  await run('SELECT_CHANNEL_TAB','posts');
  const posts=feed.activeContainer;
  assert.ok(feed.channel().items.every(row=>row.kind==='post'));
  const reads=net.calls.filter(c=>c.value?.context?.kind==='channel_tab').length;
  await run('SELECT_CHANNEL_TAB','playlists');
  assert.equal(feed.activeContainer,playlists);
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='channel_tab').length,reads);
  await run('STOP');
  assert.equal(media.session,null);
  assert.equal(feed.collection(ordinary.containerId),null);
  assert.equal(feed.collection(ordinary.containerId),null);
  assert.ok(feed.collection(playlists));assert.ok(feed.collection(posts));
  assert.equal(feed.activeContainer,playlists);
  assert.ok(command('SELECT_CHANNEL_TAB','posts'));
});
