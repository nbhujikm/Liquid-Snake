import test from 'node:test';
import assert from 'node:assert/strict';
import { Net } from '../src/net/net.mjs';

const base=process.env.NET_REAL_URL;
const real=base?test:test.skip;
function net(){return new Net(async(endpoint,body,signal)=>{
  const response=await fetch(new URL('/api/net/'+endpoint,base),{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal});
  const value=await response.json();
  if(!response.ok)throw Error(value.error);
  return value;
});}
real('real anonymous search, watch context, continuation, and comments',async()=>{
  const client=net();
  const search=await client.request('SEARCH','query','nature documentary');
  assert.ok(search.length>0);
  assert.match(search[0].id,/^[\w-]{11}$/);
  const context={kind:'watch',contentId:search[0].id};
  const watch=await client.request('FEED','collection',{context});
  assert.ok(watch.rows.length>0);
  assert.ok(watch.continuation);
  const more=await client.request('FEED','continuation',{context,continuation:watch.continuation});
  assert.ok(more.rows.length>0);
  if(watch.comments){
    const comments=await client.request('FEED','collection',{context:watch.comments.requestContext});
    assert.ok(comments.rows.length>0);
    assert.equal(comments.rows[0].kind,'comment');
  }
});
real('real anonymous home and subscriptions report service limits',async()=>{
  const client=net();
  await assert.rejects(client.request('FEED','collection',{context:{kind:'home'}}),/anonymous home feed/);
  await assert.rejects(client.request('FEED','collection',{context:{kind:'subscriptions'}}),/require sign-in/);
});
real('real channel and playback status are normalized without fixtures',async()=>{
  const client=net();
  const found=await client.request('SEARCH','query','nature documentary');
  const first=found.find(row=>row.channelId);
  assert.ok(first);
  const channel=await client.request('FEED','collection',{context:{kind:'channel',channelId:first.channelId}});
  assert.ok(channel.rows.length>0);
  assert.equal(channel.channel.id,first.channelId);
  assert.ok(channel.sections.length>0);
  const videos=channel.sections.find(section=>section.id==='videos');
  if(videos){
    const tab=await client.request('FEED','collection',{context:videos.requestContext});
    assert.ok(tab.rows.length>0);
    if(tab.continuation){
      const more=await client.request('FEED','continuation',{context:videos.requestContext,continuation:tab.continuation});
      assert.ok(more.rows.length>0);
    }
  }
  try {
    const stream=await client.request('MEDIA','stream',first.id);
    assert.ok(stream.formats.length>0);
    assert.ok(stream.duration>0);
  } catch(error) {
    assert.match(error.message,/page needs to be reloaded|unavailable|No directly available media formats/i);
  }
});

test('NET keeps independent requests and rejects obsolete network sessions',async()=>{
  const pending=[];
  const client=new Net((endpoint,body,signal)=>new Promise((resolve,reject)=>{
    pending.push({endpoint,resolve,reject,signal});
  }));
  const search=client.request('SEARCH','query','first');
  const watch=client.request('FEED','collection',{context:{kind:'watch',contentId:'JkaxUblCGz0'}});
  await Promise.resolve();
  assert.equal(pending.length,2);
  pending[0].resolve({contents:{twoColumnSearchResultsRenderer:{primaryContents:{sectionListRenderer:{contents:[
    {itemSectionRenderer:{contents:[{videoRenderer:{videoId:'JkaxUblCGz0',title:{simpleText:'First'}}}]}}]}}}}});
  assert.equal((await search)[0].title,'First');
  client.resetSession();
  pending[1].resolve({contents:{}});
  await assert.rejects(watch,/AbortError|aborted/);
  assert.equal(client.session.authenticated,false);
});
test('aborting one NET operation leaves an unrelated one active',async()=>{
  const pending=[];
  const client=new Net((endpoint,body,signal)=>new Promise(resolve=>pending.push({endpoint,resolve,signal})));
  const abort=new AbortController();
  const search=client.request('SEARCH','query','one',abort.signal);
  const watch=client.request('FEED','collection',{context:{kind:'watch',contentId:'JkaxUblCGz0'}});
  await Promise.resolve();
  abort.abort();
  assert.equal(pending[0].signal.aborted,true);
  assert.equal(pending[1].signal.aborted,false);
  pending[0].resolve({});pending[1].resolve({contents:{}});
  await assert.rejects(search,/AbortError|aborted/);
  assert.deepEqual((await watch).rows,[]);
});
test('FEED requests only next; direct stream requests only player; independent cancellation',async()=>{
  const pending=[];
  const client=new Net((endpoint,body,signal)=>new Promise(resolve=>pending.push({endpoint,body,resolve,signal})));
  const cancel=new AbortController();
  const context={kind:'watch',contentId:'JkaxUblCGz0',providerContext:{playlistId:'PLexample',index:2,params:'opaque',playerParams:'player-opaque'}};
  const media=client.request('MEDIA','stream',context.contentId,cancel.signal);
  const feed=client.request('FEED','collection',{context});
  assert.deepEqual(pending.map(x=>x.endpoint),['player','next']);
  assert.equal(pending[1].body.index,2);assert.equal(pending[1].body.playlistId,'PLexample');
  assert.equal(pending[1].body.playerParams,'player-opaque');assert.equal(pending[1].body.params,'opaque');
  cancel.abort();
  assert.equal(pending[0].signal.aborted,true);assert.equal(pending[1].signal.aborted,false);
  pending[0].resolve({});pending[1].resolve({contents:{twoColumnWatchNextResults:{secondaryResults:{secondaryResults:{results:[
    {videoRenderer:{videoId:'bbOmdbJdMa8',title:{simpleText:'Next'}}}]}}}}});
  await assert.rejects(media,/AbortError|aborted/);
  assert.equal((await feed).rows[0].title,'Next');
});
test('an unplayable stream does not discard an independent next response',async()=>{
  const calls=[];
  const client=new Net(async endpoint=>{calls.push(endpoint);return endpoint==='player'?{playabilityStatus:{status:'UNPLAYABLE',reason:'Playback unavailable'}}:
    {contents:{twoColumnWatchNextResults:{secondaryResults:{secondaryResults:{results:[
      {videoRenderer:{videoId:'bbOmdbJdMa8',title:{simpleText:'Recommendation'}}}]}}}}};});
  const context={kind:'watch',contentId:'JkaxUblCGz0'};
  const [library,stream]=await Promise.allSettled([
    client.request('FEED','collection',{context}),client.request('MEDIA','stream',context.contentId)]);
  assert.deepEqual(calls,['next','player']);
  assert.equal(library.status,'fulfilled');
  assert.equal(library.value.rows[0].title,'Recommendation');
  assert.equal(stream.status,'rejected');
  assert.match(stream.reason.message,/Playback unavailable/);
});
test('continuation cannot be reused for another playlist occurrence of the same video',async()=>{
  const context={kind:'watch',contentId:'JkaxUblCGz0',providerContext:{playlistId:'PLexample',index:2}};
  const client=new Net(async()=>({contents:{twoColumnWatchNextResults:{secondaryResults:{secondaryResults:{results:[{continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'next'}}}}]}}}}}));
  const first=await client.request('FEED','collection',{context});
  assert.ok(first.continuation);
  await assert.rejects(client.request('FEED','continuation',{context:{...context,providerContext:{playlistId:'PLexample',index:4}},continuation:first.continuation}),/Invalid continuation context/);
});
