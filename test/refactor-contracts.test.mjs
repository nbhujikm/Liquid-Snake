import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApplication} from './support/test-application.mjs';
import {Net as Fixture} from './support/demo-net.mjs';
import {NavigationControl} from '../src/control/navigation.mjs';
import {MetadataCache} from '../src/feed/metadata.mjs';
import {normalizeCollection} from '../src/net/normalize.mjs';
import {publicFile} from '../src/net/public-file.mjs';
import {Media} from '../src/media/media.mjs';

const backend={getItem:()=>null,setItem(){}};
const command=(app,action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
const run=(app,action,value,id)=>app.control.activate(command(app,action,id),value);

test('failed query preserves the committed search text and corresponding FEED continuation',async()=>{
  class Failing extends Fixture{
    async request(s,o,v,signal){if(s==='SEARCH'&&v==='failure')throw Error('offline');return super.request(s,o,v,signal);}
  }
  const app=await createApplication(backend,new Failing());
  try{
    await run(app,'SEARCH');await run(app,'QUERY','VID');
    const before=app.feed.collection();
    assert.equal((await run(app,'QUERY','failure')).accepted,false);
    assert.equal(app.search.query,'VID');
    assert.deepEqual(app.feed.collection(),before);
    assert.equal((await run(app,'LOAD_MORE')).accepted,true);
    assert.equal(app.feed.collection().requestContext.query,app.search.query);
  }finally{await app.supervisor.dispose();}
});

test('all collections retire a repeated cursor without deleting valid rows',async()=>{
  class Repeating extends Fixture{
    async request(s,o,v,signal){
      if(s==='FEED'&&v.context.kind==='home')return {rows:[{id:'VID1',kind:'video',title:'One'}],continuation:{value:'repeat'}};
      return super.request(s,o,v,signal);
    }
  }
  const app=await createApplication(backend,new Repeating());
  try{
    assert.ok(command(app,'LOAD_MORE'));
    await run(app,'LOAD_MORE');
    assert.deepEqual(app.feed.collection().contentIds,['VID1']);
    assert.equal(app.feed.collection().continuation,null);
    assert.equal(command(app,'LOAD_MORE'),undefined);
    await run(app,'REFRESH');
    assert.ok(command(app,'LOAD_MORE'));
  }finally{await app.supervisor.dispose();}
});

test('CONTROL rejects a withdrawn command after asynchronous preparation',async()=>{
  let deliveries=0;
  const gate=Promise.withResolvers();
  const control=new NavigationControl('HOME',new Map([['TARGET',()=>{deliveries++;return {accepted:true};}]]));
  const offer={group:'TEST',action:'OPEN',recipients:[{target:'TARGET'}],prepare:()=>gate.promise};
  control.publish('OWNER',context=>context==='HOME'?[offer]:[]);
  const pending=control.activate(control.snapshot().commands[0]);
  control.selectRoot('OTHER');
  gate.resolve();
  assert.equal((await pending).accepted,false);
  assert.equal(deliveries,0);
});

test('CONTROL normalizes input and fixed parameter recipients to a single descriptor contract',async()=>{
  const calls=[];
  const control=new NavigationControl('HOME',new Map([['TARGET',(a,v)=>{calls.push([a,v]);return {accepted:true};}]]));
  control.publish('OWNER',[
    {group:'TEST',action:'INPUT',target:'TARGET'},
    {group:'TEST',action:'FIXED',recipients:[{target:'TARGET',parameters:{id:'fixed'}}]}
  ]);
  for(const c of control.snapshot().commands){
    assert.equal(c.target,undefined);
    assert.equal(c.recipients.length,1);
    await control.activate(c,'user input');
  }
  assert.deepEqual(calls,[['INPUT','user input'],['FIXED',{id:'fixed'}]]);
});

test('SETTINGS discovers a new configuration owner without special wiring',async()=>{
  let value=false;
  const owner={settingActions:['EXAMPLE'],updateSetting(action,next){assert.equal(action,'EXAMPLE');value=next;return {accepted:true};}};
  const app=await createApplication(backend,undefined,{modules:[['EXAMPLE_OWNER',owner]]});
  try{
    await run(app,'SETTINGS');
    const cmd=command(app,'EXAMPLE');
    assert.equal(cmd.binding.owner,'EXAMPLE_OWNER');
    assert.equal((await app.control.activate(cmd,true)).accepted,true);
    assert.equal(value,true);
    assert.equal(app.media.config.pip,true);
  }finally{await app.supervisor.dispose();}
});

test('metadata retention releases unreferenced channels and keeps independently retained channels',()=>{
  const cache=new MetadataCache();
  cache.store({id:'A',channelId:'CA',channelName:'A'},'video');
  cache.store({id:'B',channelId:'CB',channelName:'B'},'video');
  cache.mergeChannel({id:'CC',name:'C'});
  cache.retain(new Set(['B']),new Set(['CC']));
  assert.equal(cache.get('A'),undefined);
  assert.equal(cache.channel('CA'),null);
  assert.equal(cache.channel('CB').name,'B');
  assert.equal(cache.channel('CC').name,'C');
});

test('NET rejects unrecognized provider envelopes, not recognized empty responses',()=>{
  const context={kind:'home'};
  const options={endpoint:'browse',continuation:false};
  assert.throws(()=>normalizeCollection({unexpected:true},context,options),/Unrecognized/);
  assert.deepEqual(normalizeCollection({contents:{richGridRenderer:{contents:[]}}},context,options),{rows:[],continuation:null});
});

test('local server only resolves public files, even after path decoding',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ls-public-'));
  try{
    await mkdir(join(root,'src'));await mkdir(join(root,'demo'));
    await writeFile(join(root,'index.html'),'public');
    await writeFile(join(root,'src','module.mjs'),'public');
    await writeFile(join(root,'private.mjs'),'synthetic sentinel');
    await writeFile(join(root,'demo','main.mjs'),'public');
    await writeFile(join(root,'demo','probe.mjs'),'private fixture');
    assert.equal(await publicFile(root,'/src/module.mjs'),join(root,'src','module.mjs'));
    assert.equal(await publicFile(root,'/'),join(root,'index.html'));
    for(const path of ['/src/%2e%2e%2fprivate.mjs','/src/%2e%2e%5cprivate.mjs','/private.mjs','/demo/probe.mjs','/src/.hidden.mjs','/src/%00module.mjs']){
      await assert.rejects(publicFile(root,path),e=>[403,404].includes(e.status));
    }
  }finally{await rm(root,{recursive:true,force:true});}
});

test('SUPERVISOR does not implicitly dispose and initialize an owner without explicit recovery',async()=>{
  let starts=0,disposals=0,restarts=0;
  const owner={init(){starts++;},dispose(){disposals++;}};
  const app=await createApplication(backend,undefined,{modules:[['EXAMPLE',owner]]});
  try{
    app.supervisor.report('EXAMPLE',Error('fault'));
    await app.supervisor.recover('EXAMPLE',()=>{restarts++;});
    assert.deepEqual([starts,disposals,restarts],[1,0,1]);
  }finally{await app.supervisor.dispose();}
});

test('MEDIA can be constructed with a replacement platform engine without accessing YT',()=>{
  const engine={mount(){},destroy(){}};
  let events;
  const media=new Media({engineFactory:onEvent=>{events=onEvent;return engine;}});
  assert.equal(typeof events,'function');
  media.attachSurface({});
  media.detachSurface();
});
test('malformed search pages never replace the committed collection, cache or query',async()=>{
  const malformed=[
    {unexpected:true},
    {rows:null,continuation:null},
    {rows:[{id:'VID1',kind:'video',title:'must not overwrite'},null],continuation:null},
    {rows:[{id:'',kind:'video'}],continuation:null},
    {rows:[{id:'VID1',kind:'playlist'}],continuation:null},
    {rows:[],continuation:{value:42}},
    {rows:[{id:'VID1',collectionContext:{bad:1n}}],continuation:null},
    {rows:[]},
    {rows:new Array(1),continuation:null}
  ];
  class Failing extends Fixture{
    async request(s,o,v,signal){
      if(s==='SEARCH'&&v.startsWith('broken'))return malformed[Number(v.slice(6))];
      return super.request(s,o,v,signal);
    }
  }
  const app=await createApplication(backend,new Failing());
  try{
    await run(app,'SEARCH');await run(app,'QUERY','VID');
    const before=app.feed.collection(),metadata=app.feed.metadata('VID1'),play=command(app,'PLAY','VID1');
    const publications=[];
    const unsubscribe=app.control.subscribe(()=>publications.push([app.search.query,app.feed.collection()?.requestContext.query]));
    try{
      for(let i=0;i<malformed.length;i++){
        const result=await run(app,'QUERY','broken'+i);
        assert.equal(result.accepted,false);
        assert.equal(app.search.query,'VID');
        assert.deepEqual(app.feed.collection(),before);
        assert.deepEqual(app.feed.metadata('VID1'),metadata);
        assert.equal(command(app,'PLAY','VID1'),play);
        assert.ok(command(app,'LOAD_MORE'));
      }
      assert.equal((await run(app,'QUERY','zzzzz no matches')).accepted,true);
      assert.equal(app.search.query,'zzzzz no matches');
      assert.deepEqual(app.feed.collection().contentIds,[]);
      assert.equal(app.feed.collection().loadState,'READY');
      assert.equal(app.feed.collection(before.id),null);
      assert.ok(publications.length>0);
      assert.ok(publications.every(([query,collectionQuery])=>query===collectionQuery));
    }finally{unsubscribe();}
  }finally{await app.supervisor.dispose();}
});

test('NET rejects unknown collection layouts and malformed continuation pages for their actual request type',()=>{
  const cases=[
    [{kind:'search',query:'x'},'search',false,{contents:{unrecognizedRenderer:{}}}],
    [{kind:'search',query:'x'},'search',false,{contents:{twoColumnSearchResultsRenderer:{primaryContents:{unrecognizedRenderer:{}}}}}],
    [{kind:'home'},'browse',false,{contents:{unrecognizedRenderer:{}}}],
    [{kind:'channel',channelId:'UCexample'},'browse',false,{contents:{twoColumnBrowseResultsRenderer:{tabs:[{tabRenderer:{selected:true,content:{unrecognizedRenderer:{}}}}]}}}],
    [{kind:'watch',contentId:'abcdefghijk'},'next',false,{contents:{twoColumnWatchNextResults:{secondaryResults:{unrecognizedRenderer:{}}}}}],
    [{kind:'search',query:'x'},'search',true,{onResponseReceivedCommands:[{unrecognizedCommand:{}}]}],
    [{kind:'home'},'browse',true,{onResponseReceivedActions:[{appendContinuationItemsAction:{continuationItems:null}}]}],
    [{kind:'short_library',contentId:'abcdefghijk'},'reel/reel_watch_sequence',false,{entries:{}}],
    [{kind:'comments',contentId:'abcdefghijk'},'next',false,{onResponseReceivedEndpoints:[{reloadContinuationItemsCommand:{targetId:'comments-section'}}]}]
  ];
  for(const [context,endpoint,continuation,payload] of cases)
    assert.throws(()=>normalizeCollection(payload,context,{endpoint,continuation}),/Unrecognized|comments response unavailable/);
});

test('NET accepts recognized empty search, browse, watch, Shorts and continuation pages',()=>{
  const cases=[
    [{kind:'search',query:'x'},'search',false,{contents:{twoColumnSearchResultsRenderer:{primaryContents:{sectionListRenderer:{contents:[]}}}}}],
    [{kind:'home'},'browse',false,{contents:{richGridRenderer:{contents:[]}}}],
    [{kind:'watch',contentId:'abcdefghijk'},'next',false,{contents:{twoColumnWatchNextResults:{secondaryResults:{secondaryResults:{results:[]}}}}}],
    [{kind:'short_library',contentId:'abcdefghijk'},'reel/reel_watch_sequence',false,{entries:[]}],
    [{kind:'search',query:'x'},'search',true,{onResponseReceivedActions:[{unrelatedAction:{}}],onResponseReceivedCommands:[{appendContinuationItemsAction:{continuationItems:[]}}]}]
  ];
  for(const [context,endpoint,continuation,payload] of cases){
    const result=normalizeCollection(payload,context,{endpoint,continuation});
    assert.deepEqual(result.rows,[]);assert.equal(result.continuation,null);
  }
});
