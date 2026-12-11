import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCollection} from '../src/net/normalize.mjs';
import {Net} from '../src/net/net.mjs';
const channelId='UCexample', thumb='https://i.ytimg.com/example.jpg';
const context=section=>({kind:'channel_tab',channelId,section});
const normalize=(response,section,continuation=false)=>normalizeCollection(response,context(section),{endpoint:'browse',continuation});
const cursor={continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'next'}}}};
const playlist={lockupViewModel:{contentId:'PLexample123456789',contentType:'LOCKUP_CONTENT_TYPE_PLAYLIST',
  contentImage:{collectionThumbnailViewModel:{primaryThumbnail:{thumbnailViewModel:{image:{sources:[{url:thumb}]},
    overlays:[{thumbnailOverlayBadgeViewModel:{thumbnailBadges:[{thumbnailBadgeViewModel:{text:'117 videos'}}]}}]}}}},
  metadata:{lockupMetadataViewModel:{title:{content:'Playlist title'}}}}};
const post={backstagePostThreadRenderer:{post:{backstagePostRenderer:{postId:'UgkExample',authorText:{runs:[{text:'Author'}]},
  authorEndpoint:{browseEndpoint:{browseId:channelId}},authorThumbnail:{thumbnails:[{url:'//yt3.googleusercontent.com/avatar'}]},
  publishedTimeText:{simpleText:'1 day ago'},contentText:{runs:[{text:'First line\nSecond line'}]},
  backstageAttachment:{backstageImageRenderer:{image:{thumbnails:[{url:thumb}]}}}}}}};
test('playlist lockup retains title, image, count and nested grid continuation',()=>{
  const result=normalize({contents:{sectionListRenderer:{contents:[{itemSectionRenderer:{contents:[{gridRenderer:{items:[playlist,cursor]}}]}}]}}},'playlists');
  assert.equal(result.rows.length,1);assert.equal(result.rows[0].kind,'playlist');assert.equal(result.rows[0].thumbnail,thumb);
  assert.equal(result.rows[0].videoCountText,'117 videos');assert.equal(result.continuation.value,'next');
});
test('posts retain content and HTTPS author image; continuation keeps posts only',()=>{
  const result=normalize({onResponseReceivedActions:[{appendContinuationItemsAction:{continuationItems:[post,{videoRenderer:{videoId:'abcdefghijk'}},cursor]}}]},'posts',true);
  assert.equal(result.rows.length,1);const row=result.rows[0];assert.equal(row.text,'First line\nSecond line');
  assert.equal(row.channelAvatar,'https://yt3.googleusercontent.com/avatar');assert.deepEqual(row.images,[thumb]);
  assert.equal(row.published,'1 day ago');assert.equal(result.continuation.value,'next');
});
test('channel default is the selected tab rather than first tab; IDs use provider URLs',()=>{
  const tab=(title,slug,selected)=>({tabRenderer:{title,selected,...(selected?{content:{richGridRenderer:{contents:[]}}}:{}),endpoint:{browseEndpoint:{browseId:channelId,params:slug},
    commandMetadata:{webCommandMetadata:{url:'/channel/'+channelId+'/'+slug}}}}});
  const r=normalizeCollection({contents:{twoColumnBrowseResultsRenderer:{tabs:[tab('Видео','videos'),tab('Записи','posts',true),tab('Плейлисты','playlists')]}}},{kind:'channel',channelId},{endpoint:'browse',continuation:false});
  assert.equal(r.defaultSection,'posts');assert.deepEqual(r.sections.map(s=>s.id),['videos','posts','playlists']);
  assert.equal(r.sections[1].requestContext.kind,'channel');assert.equal(r.sections[0].requestContext.kind,'channel_tab');
});
const base=process.env.NET_REAL_URL;
(base?test:test.skip)('real channel playlist and post tabs contain actual entries and post continuation',async()=>{
  const client=new Net(async(e,b,signal)=>{const r=await fetch(new URL('/api/net/'+e,base),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b),signal});const j=await r.json();if(!r.ok)throw Error(j.error);return j;});
  const root=await client.request('FEED','collection',{context:{kind:'channel',channelId:'UCW_X3-IRNdOl9vrZ-zGthlQ'}});
  for(const [id,kind] of [['playlists','playlist'],['posts','post']]){
    const section=root.sections.find(s=>s.id===id);assert.ok(section);
    const result=await client.request('FEED','collection',{context:section.requestContext});
    assert.ok(result.rows.length>0);assert.ok(result.rows.every(r=>r.kind===kind));
    assert.ok(result.rows.some(r=>kind==='playlist'?r.thumbnail:r.text||r.images?.length));
    if(id==='posts'&&result.continuation){const more=await client.request('FEED','continuation',{context:section.requestContext,continuation:result.continuation});assert.ok(more.rows.some(r=>!result.rows.some(o=>o.id===r.id)));}
  }
});
