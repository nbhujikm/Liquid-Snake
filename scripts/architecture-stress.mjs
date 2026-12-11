// Run from the Liquid-Snake repository root: node scripts/architecture-stress.mjs
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const fromRepo = path => import(pathToFileURL(resolve(path)));
const {createApplication} = await fromRepo('src/application.mjs');
const {Net} = await fromRepo('test/support/demo-net.mjs');
const {UI} = await fromRepo('src/ui/ui.mjs');
const flush = () => new Promise(resolve => setImmediate(resolve));
const records = {};
const defer = () => Promise.withResolvers();

async function setup(adapter = new Net()) {
  const values = new Map();
  const app = await createApplication({
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  }, adapter);
  app.commands = () => app.control.snapshot().commands;
  app.cmd = (action, id) => app.commands().find(c => c.action === action && (!id || id === c.contentId));
  app.run = (action, id, parameter) => {
    const c = app.cmd(action, id);
    assert.ok(c, 'Missing command ' + [action, id].join(' '));
    return Promise.resolve(app.control.activate(c, parameter));
  };
  return app;
}
class ScriptedNet extends Net {
  constructor(hook) { super(); this.hook = hook; }
  async request(source, op, value, signal) {
    return await this.hook(source, op, value, signal) ?? super.request(source, op, value, signal);
  }
}

// Slow first Shorts page. Re-enter the same root before its original response.
{
  const gate = defer();
  const app = await setup(new ScriptedNet(async (src, op, v) => {
    if (src === 'FEED' && v.context.kind === 'shorts') await gate.promise;
  }));
  const first = app.run('SHORTS');
  await app.run('SETTINGS');
  const second = app.run('SHORTS');
  const settled = app.control.navigationSettled();
  gate.resolve();
  const [entered, observed] = await Promise.all([second, settled, first]);
  await flush();
  records.shortsReentry = {context:app.control.context, entered:entered.accepted, observer:observed,
    collection:app.feed.collection().loadState, cards:app.feed.items().length, session:app.media.session?.id ?? null};
}

// Only the UI render fails once, while another observer is waiting for the same change.
{
  const app = await setup();
  await app.run('PLAY','VID1');
  let armed = false;
  const ui = new UI(app.control, () => {
    if (armed) { armed = false; throw Error('test render failure'); }
  });
  let notified = 0;
  const unsubscribe = app.control.subscribe(() => notified++);
  armed = true;
  const pause = await app.run('PAUSE');
  const after = {accepted:pause.accepted,state:app.media.session.state,notified,
    faults:app.supervisor.errors.map(e => e.module)};
  ui.dispose();
  unsubscribe();
  const recovery = await app.supervisor.recover('MEDIA');
  records.renderFailure = {after, explicitRecovery:recovery.accepted,session:app.media.session,context:app.control.context};
}

// Visibility is an input for both activation and in-flight playback.
{
  const app = await setup();
  await app.run('SHORTS');
  app.supervisor.lifecycle(false);
  const onHide = app.media.session.state;
  const resume = app.cmd('RESUME');
  const result = await app.control.activate(resume);
  records.hiddenShort = {onHide, resumeOffered:!!resume,accepted:result.accepted,after:app.media.session.state};
}

// Repeat a real stream failure, then play another item before recovering the module.
{
  let fail = true;
  const app = await setup(new ScriptedNet((s, op, v) => {
    if (s === 'MEDIA' && (v.id ?? v) === 'VID2' && fail) throw Error('bad stream');
  }));
  await app.run('PLAY','VID1');
  const bad = await app.run('NEXT');
  fail = false;
  await app.run('RETRY_STREAM');
  const before = app.media.session.id;
  const recovered = await app.supervisor.recover('MEDIA');
  records.lateRecovery = {failure:bad.accepted,before,explicitRecovery:recovered.accepted,after:app.media.session?.id ?? null,context:app.control.context};
}

// A conditional reply separates the successful media operation from a failed card PLAY.
{
  const gate = defer();
  const app = await setup(new ScriptedNet(async(s,op,v) => {
    if(s==='FEED' && v.context.kind==='watch'){await gate.promise; throw Error('recommendations unavailable');}
  }));
  let completed = false;
  const play = app.run('PLAY','VID1').then(x=>{completed=true;return x});
  await flush();
  const before = {completed, id:app.media.session?.id, pauseOffered:!!app.cmd('PAUSE')};
  gate.resolve();
  const result = await play;
  await flush();
  records.partialPlay = {before,accepted:result.accepted,media:result.results.MEDIA.accepted,feed:result.results.FEED?.accepted,
    container:app.feed.collection().loadState,id:app.media.session.id};
}

// Measure unique empty continuations and a repeat across user retries.
for (const mode of ['finite','cycle']) {
  let pages = 0;
  const app = await setup(new ScriptedNet((s,op,v) => {
    if (s !== 'FEED' || v.context.kind !== 'home') return;
    if (op === 'collection') return {rows:[{id:'VID1',kind:'video'}],continuation:'p0'};
    pages++;
    const token = Number(v.continuation.slice(1));
    return {rows:[], continuation:mode==='cycle'?'p0': token<255?'p'+(token+1):null};
  }));
  await app.run('PLAY','VID1');
  const result = await app.run('NEXT');
  const again = app.cmd('NEXT') ? await app.run('NEXT') : null;
  records['pagination_' + mode] = {pages, first:result.reason, retry:again?.reason ?? null,
    nextOffered:!!app.cmd('NEXT'),id:app.media.session.id,faults:app.supervisor.errors.map(e=>e.module)};
}

// Retention after repeated searches with identical results.
{
  const app = await setup();
  await app.run('SEARCH');
  for(let i=0;i<200;i++) await app.run('QUERY',null,'VID1');
  await app.run('BACK');
  const searches = app.feed.snapshot().containers.filter(c => c.id.startsWith('SEARCH:'));
  records.searchRetention = {queries:200, retained:searches.length, rows:searches.reduce((n,c)=>n+c.contentIds.length,0)};
}

// A delayed refresh races with a later, successful manual selection or stop.
for (const action of ['NEXT', 'STOP']) {
  const gate = defer();
  let block = false;
  const app = await setup(new ScriptedNet(async(s,op,v) => {
    if (block && s === 'FEED' && v.context.kind === 'shorts' && op === 'collection') await gate.promise;
  }));
  await app.run('SHORTS');
  block = true;
  const refresh = app.run('REFRESH');
  const step = await app.run(action);
  const before = app.media.session?.id ?? null;
  gate.resolve();
  const result = await refresh;
  records['refreshThen' + action] = {commandAccepted:step.accepted, before, refresh:result.accepted, after:app.media.session?.id ?? null};
}

// Check if bad persisted preferences isolate MEDIA or prevent all startup.
{
  try {
    await createApplication({getItem:()=>'{',setItem(){}});
    records.corruptPreferences = 'application started';
  } catch (error) {
    records.corruptPreferences = {startup:'rejected',errorType:error.name};
  }
}

// Two explicit recoveries share one retry after a genuine FEED error.
{
  let fail = true, attempts = 0;
  const gate = defer();
  const app = await setup(new ScriptedNet(async(s,op,v) => {
    if(s !== 'FEED' || op !== 'continuation' || v.context.kind !== 'watch') return;
    attempts++;
    if (fail) throw Error('temporary collection outage');
    await gate.promise;
  }));
  await app.run('PLAY','VID1');
  await app.run('SEEK',null,42);
  await app.run('PAUSE');
  const before = app.media.session, queue = app.feed.playContext.queueId;
  const unsolicited = await app.supervisor.recover('FEED');
  await app.run('LOAD_MORE');
  fail = false;
  const a = app.supervisor.recover('FEED'), b = app.supervisor.recover('FEED');
  gate.resolve();
  await Promise.all([a,b]);
  assert.deepEqual(app.media.session,before);
  assert.equal(app.feed.playContext.queueId,queue);
  records.feedRecovery = {withoutFault:unsolicited.accepted,attemptsIncludingFailure:attempts,
    recoveryShared:a===b,context:app.control.context,state:before.state,position:before.position};
}

// A controlled scheduler delays NET replies and deliberately delivers obsolete ones.
// In each group new commands are selected only from the actual current offers.
class ControlledNet extends Net {
  enabled = false;
  waiting = [];
  unavailable = () => false;
  request(src,op,v,signal) {
    if (!this.enabled) return super.request(src,op,v,signal);
    const gate = defer();
    this.waiting.push(() => this.unavailable() ? gate.reject(Error("simulated NET outage")) : gate.resolve(super.request(src,op,v)));
    return gate.promise;
  }
}
// Same controlled scheduler, but the fixture now models provider-owned transitions.
class ProviderControlledNet extends ControlledNet {
  async request(src,op,v,signal){
    const result=await super.request(src,op,v,signal);
    const adapt=row=>row.kind==='video'?{...row,sequenceMode:'recommended'}:row.kind==='short'?{...row,sequenceMode:'shorts'}:row;
    if(Array.isArray(result))return result.map(adapt);
    if(!result?.rows)return result;
    const out={...result,rows:result.rows.map(adapt)};
    if(v?.context?.kind==='watch'&&op==='collection'){
      const n=Number(v.context.contentId.slice(3));
      const next='VID'+((n+5)%12+1);
      out.playback={next:adapt({id:next,kind:'video',title:next}),previous:null,delaySeconds:5};
    }
    if(v?.context?.kind==='short_library'&&op==='collection'){
      const n=Number(v.context.contentId.slice(5));
      out.rows=Array.from({length:5},(_,i)=>adapt({id:'SHORT'+((n+i)%12+1),kind:'short',title:'Short '+(i+1)}));
      out.continuation=null;
    }
    return out;
  }
}
function random(seed) {
  let state = seed;
  return n => {state = (Math.imul(state,1664525) + 1013904223) >>> 0; return Math.floor(state / 4294967296*n);};
}
for (const mode of ['ordinary', 'withOutages','provider','providerWithOutages']) {
const provider=mode.startsWith('provider');
const campaign = {outages:0,seeds:100,batches:0,commands:0,netReplies:0,violations:{},first:{}};
for(let seed=1;seed<=campaign.seeds;seed++) {
  const rand = random(seed), net = provider?new ProviderControlledNet():new ControlledNet(), app = await setup(net);
  net.enabled = true;
  if (mode === 'withOutages'||mode==='providerWithOutages') {
    const failure = random(98765 + seed);
    net.unavailable = () => {
      if (failure(12) !== 0) return false;
      campaign.outages++; return true;
    };
  }
  for(let batch=0;batch<30;batch++) {
    campaign.batches++;
    const tasks = [], trace = [];
    async function release() {
      const [send] = net.waiting.splice(rand(net.waiting.length),1);
      send();campaign.netReplies++;await flush();
    }
    const burst = 2+rand(6);
    for(let i=0;i<burst;i++) {
      const commands=app.commands();
      const c=commands[rand(commands.length)];
      const p=({QUERY:'VID',SEEK:42,PIP_ENABLED:!app.media.config.pip,BACKGROUND:!app.media.config.background,AUTOPLAY:!app.media.config.autoplay})[c.action];
      trace.push([c.action,c.contentId].filter(Boolean).join(' '));
      tasks.push(Promise.resolve(app.control.activate(c,p)));
      campaign.commands++;
      if(net.waiting.length && rand(3)===0) await release();
    }
    await flush();
    while(net.waiting.length) await release();
    await Promise.all(tasks);await flush();
    const m=app.media.session, f=app.feed.playContext, ctx=app.control.context, snap=app.feed.snapshot();
    const note=(type) => {campaign.violations[type]=(campaign.violations[type]??0)+1;
      campaign.first[type]??={seed,batch,trace,ctx,media:m,feed:f};};
    if (app.cmd('RETRY_STREAM') && (!m || (provider ? !app.media.playbackError?.contentId : app.feed.collection(app.feed.selectedLibrary)?.requestContext.contentId !== app.media.playbackError?.contentId))) note('staleRetry');
    if(provider&&f&&f.queueId!==f.containerId)note('duplicatePlaybackContainer');
    if (!m && snap.containers.some(c=>c.id.startsWith('SHORT_LIBRARY:'))) note('orphanShortLibrary');
    if ((m?.sessionId??null)!==(f?.sessionId??null) || m?.id!==f?.contentId) note('mediaFeedMismatch');
    if (m?.kind==='short' && (!app.feed.shortScope||m.scope!==app.feed.shortScope)) note('shortOutsideScope');
    if (!app.media.config.pip && m?.kind==='video' && ctx!=='WATCH') note('videoOutsideWatch');
    if(ctx==='WATCH'&&(!m||m.kind!=='video'||!app.feed.collection()))note('emptyWatch');
    if(f?.queueId&&!app.feed.collection(f.queueId))note('missingQueue');
    if(!m&&snap.containers.some(c=>c.id.startsWith('PLAY:QUEUE:')||c.id.startsWith('WATCH:')))note('orphanPlay');
    if(app.commands().filter(c=>c.action==='BACK').length!==Number(app.control.snapshot().canGoBack))note('backCount');
  }
}
records[mode]=campaign;
}
assert.equal(records.shortsReentry.session, 'SHORT1');
assert.equal(records.partialPlay.id, 'VID1');
assert.equal(records.partialPlay.container, 'ERROR');
assert.equal(records.lateRecovery.explicitRecovery, false);
assert.equal(records.lateRecovery.after, 'VID2');
assert.equal(records.searchRetention.retained, 1);
assert.equal(records.hiddenShort.after, 'PAUSED');
assert.equal(records.hiddenShort.resumeOffered, false);
console.log(JSON.stringify(records,null,2));

for (const mode of ['ordinary','withOutages','provider','providerWithOutages']) assert.deepEqual(records[mode].violations, {});
