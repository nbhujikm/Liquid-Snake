import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from '../src/application.mjs';
import {Net} from '../src/net/net.mjs';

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
test('GLOBAL and PLAY are independent; FEED owns NEXT and PREVIOUS even in settings',async()=>{
  const {feed,media,run,command,control,net}=await setup();
  const home=feed.collection();
  await run('PLAY','VID1');
  assert.equal(feed.globalContainer,'HOME');
  const play=feed.playContext;
  assert.equal(play.sourceId,'HOME');
  assert.equal(play.contentId,'VID1');
  assert.equal(play.containerId,feed.activeContainer);
  assert.deepEqual(command('NEXT').recipients.map(({target, action}) => [target, action]), [['MEDIA', 'PLAY']]);
  assert.equal(command('NEXT').provider,'FEED');
  assert.equal(command('PREVIOUS'),undefined);
  await run('BACK');
  await run('SETTINGS');
  assert.equal(feed.globalContainer,null);
  const globalCalls=net.calls.filter(c=>c.value?.context?.kind==='home').length;
  await run('NEXT');
  assert.equal(media.session.id,'VID2');
  assert.equal(feed.playContext.queueId,play.queueId);
  assert.equal(feed.playContext.contentId,'VID2');
  assert.equal(control.context,'SETTINGS');
  await run('NEXT');
  await run('NEXT');
  assert.equal(media.session.id,'VID4');
  assert.equal(feed.playContext.contentId,'VID4');
  assert.equal(net.calls.filter(c=>c.value?.context?.kind==='home').length,globalCalls+1);
  assert.deepEqual(feed.collection('HOME'),home);
  await run('PREVIOUS');
  assert.equal(media.session.id,'VID3');
  await run('EXPAND');
  assert.match(feed.activeContainer,/^WATCH:VID3:/);
  await run('STOP');
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(play.queueId),null);
  assert.equal(media.session,null);
  assert.equal(control.context,'SETTINGS');
});
test('root Shorts autoplays first and FEED advances the independent paginated queue',async()=>{
  const {feed,media,run,command,net}=await setup();
  await run('SHORTS');
  assert.equal(media.session.id,'SHORT1');
  assert.equal(feed.globalContainer,'SHORTS');
  assert.equal(feed.shortsView().id,'SHORT1');
  assert.equal(command('PREVIOUS'),undefined);
  assert.equal(command('NEXT').provider,'FEED');
  const root=feed.collection();
  const queueId=feed.playContext.queueId;
  for(let i=2;i<=12;i++){
    assert.equal((await run('NEXT')).accepted,true);
    assert.equal(media.session.id,'SHORT'+i);
    assert.equal(feed.shortsView().id,'SHORT'+i);
  }
  assert.equal(command('NEXT'),undefined);
  assert.equal(feed.shortsView().count,12);
  assert.deepEqual(feed.collection('SHORTS'),root);
  assert.equal(net.calls.filter(c=>c.source==='FEED'&&c.operation==='continuation'&&c.value.context.kind==='shorts').length,3);
  await run('PREVIOUS');
  assert.equal(media.session.id,'SHORT11');
  await run('STOP');
  assert.equal(feed.collection(queueId),null);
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
  assert.equal(command('NEXT').provider,'FEED');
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
  assert.ok(command('NEXT'));
  net.fail=false;
  await run('NEXT');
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
  const queue=feed.playContext.queueId;
  const pending=run('NEXT');
  assert.equal(command('NEXT'),undefined);
  await run('STOP');
  net.release();
  assert.equal((await pending).accepted,false);
  assert.equal(media.session,null);
  assert.equal(feed.playContext,null);
  assert.equal(feed.collection(queue),null);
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

test('one FEED NEXT skips unrelated, empty and duplicate-only pages in SETTINGS', async () => {
  class MixedPages extends Net {
    cursors = [];
    async request(source, operation, value, signal) {
      if (value?.context?.kind !== 'home') return super.request(source, operation, value, signal);
      const pages = [
        [{id: 'VID1', kind: 'video'}], [{id: 'SHORT1', kind: 'short'}], [],
        [{id: 'VID1', kind: 'video'}], [{id: 'VID2', kind: 'video', playbackContext: {stream: 2}}]
      ];
      const page = value.continuation ?? 0;
      this.cursors.push(page);
      return {rows: pages[page], continuation: page + 1 < pages.length ? page + 1 : null};
    }
  }
  const net = new MixedPages();
  const {run, command, feed, media, control} = await setup(net);
  await run('PLAY', 'VID1');
  const {queueId} = feed.playContext;
  await run('BACK');
  await run('SETTINGS');
  const calls = [];
  const execute = media.execute.bind(media);
  media.execute = (...args) => { calls.push(args[0]); return execute(...args); };
  const old = command('NEXT');
  assert.equal(old.group, queueId);
  assert.equal(old.provider, 'FEED');
  assert.equal((await control.activate(old)).accepted, true);
  assert.deepEqual(calls, ['PLAY']);
  assert.deepEqual(net.cursors, [0, 1, 2, 3, 4]);
  assert.equal(control.context, 'SETTINGS');
  assert.equal(media.session.id, 'VID2');
  assert.equal(feed.playContext.queueId, queueId);
  assert.equal(command('NEXT'), undefined);
  assert.equal((await control.activate(old)).accepted, false);
  assert.equal((await run('PREVIOUS')).accepted, true);
  assert.equal(media.session.id, 'VID1');
  assert.deepEqual(calls, ['PLAY', 'PLAY']);
});

test('a repeating continuation fails the step without replacing the confirmed item', async () => {
  class Cyclic extends Net {
    reads = 0;
    async request(source, operation, value, signal) {
      if (value?.context?.kind !== 'home') return super.request(source, operation, value, signal);
      if (operation === 'collection') return {rows: [{id:'VID1',kind:'video'}], continuation:'p'};
      this.reads++;
      if (this.reads > 2) throw Error('too many reads');
      return {rows: [], continuation: 'p'};
    }
  }
  const net = new Cyclic();
  const {run, media, feed} = await setup(net);
  await run('PLAY', 'VID1');
  const before = feed.playContext;
  const result = await run('NEXT');
  assert.equal(result.accepted, false);
  assert.match(result.reason, /повторил/);
  assert.equal(net.reads, 1);
  assert.deepEqual(feed.playContext, before);
  assert.equal(media.session.id, 'VID1');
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
    if (replace) await run('PLAY', 'VID3');
    else await run('STOP');
    net.release();
    assert.equal((await pending).accepted, false);
    assert.equal(media.session?.id, replace ? 'VID3' : undefined);
    assert.equal(feed.playContext?.contentId, replace ? 'VID3' : undefined);
    assert.equal(feed.collection(before.queueId), null);
  }
});

test('exhausting pages without a suitable item withdraws NEXT and keeps the confirmed session', async () => {
  class LastShortPage extends Net {
    async request(source, operation, value, signal) {
      if (value?.context?.kind !== 'home') return super.request(source, operation, value, signal);
      return operation === 'collection'
        ? {rows: [{id:'VID1',kind:'video'}], continuation:'p'}
        : {rows: [{id:'SHORT1',kind:'short'}], continuation:null};
    }
  }
  const {run, media, feed, command} = await setup(new LastShortPage());
  await run('PLAY','VID1');
  const before = media.session;
  assert.equal((await run('NEXT')).accepted, false);
  assert.deepEqual(media.session, before);
  assert.equal(feed.playContext.contentId, before.id);
  assert.equal(command('NEXT'), undefined);
  assert.equal(command('PREVIOUS'), undefined);
});
