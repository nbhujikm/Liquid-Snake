import test from 'node:test';
import assert from 'node:assert/strict';
import {createApplication} from './support/test-application.mjs';
import {Net as DemoNet} from './support/demo-net.mjs';
import {Net} from '../src/net/net.mjs';

async function setup(net=new DemoNet()){
 const app=await createApplication({getItem:()=>null,setItem(){}},net);
 const command=(a)=>app.control.snapshot().commands.find(c=>c.action===a);
 return {...app,command,run:(a,v)=>{assert.ok(command(a),a);return app.control.activate(command(a),v);}};
}
test('search appends pages to the same collection and withdraws LOAD_MORE at exhaustion',async()=>{
 const app=await setup();await app.run('SEARCH');await app.run('QUERY','VID');
 const id=app.feed.activeContainer;const first=app.feed.collection();
 assert.equal(first.contentIds.length,3);assert.ok(first.continuation);
 await app.run('LOAD_MORE');assert.equal(app.feed.activeContainer,id);
 assert.equal(app.feed.collection().contentIds.length,6);
 assert.deepEqual(app.feed.collection().contentIds.slice(0,3),first.contentIds);
 for(let i=0;i<20&&app.command('LOAD_MORE');i++)await app.run('LOAD_MORE');
 assert.equal(app.command('LOAD_MORE'),undefined);assert.equal(app.feed.collection().continuation,null);
 assert.equal(new Set(app.feed.collection().contentIds).size,app.feed.collection().contentIds.length);
});
test('new query invalidates a pending search continuation without affecting its new results',async()=>{
 const gate=Promise.withResolvers();
 class Delayed extends DemoNet{
   async request(s,o,v,signal){if(o==='continuation'&&v.context.kind==='search'){await gate.promise;return super.request(s,o,v);}return super.request(s,o,v,signal);}
 }
 const app=await setup(new Delayed());await app.run('SEARCH');await app.run('QUERY','VID');
 const old=app.feed.activeContainer;const pending=app.run('LOAD_MORE');assert.equal(app.command('LOAD_MORE'),undefined);
 await app.run('QUERY','SHORT');const expected=app.feed.collection();gate.resolve();
 assert.equal((await pending).accepted,false);assert.equal(app.feed.collection(old),null);assert.deepEqual(app.feed.collection(),expected);
});
test('search continuation is bound to its original query and uses only the top-level cursor',async()=>{
 const cursor=t=>({continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:t}}}});
 const video=id=>({videoRenderer:{videoId:id,title:{simpleText:id}}});
 const calls=[];
 const net=new Net(async(e,b)=>{calls.push([e,b]);return b.continuation?{onResponseReceivedCommands:[{appendContinuationItemsAction:{continuationItems:[{itemSectionRenderer:{contents:[video('bbbbbbbbbbb')]}},cursor('page3')]}}]}:{contents:{twoColumnSearchResultsRenderer:{primaryContents:{sectionListRenderer:{contents:[{itemSectionRenderer:{contents:[video('aaaaaaaaaaa'),{shelfRenderer:{content:{gridRenderer:{items:[cursor('shelf')]}}}}]}},cursor('page2')]}}}}};});
 const context={kind:'search',query:'cats'};const first=await net.request('SEARCH','query',context.query);
 assert.equal(first.continuation.value,'page2');
 await assert.rejects(net.request('FEED','continuation',{context:{...context,query:'dogs'},continuation:first.continuation}),/Invalid continuation context/);
 const second=await net.request('FEED','continuation',{context,continuation:first.continuation});
 assert.deepEqual(second.rows.map(r=>r.id),['bbbbbbbbbbb']);assert.equal(second.continuation.value,'page3');
 assert.deepEqual(calls[1],['search',{continuation:'page2'}]);
});
