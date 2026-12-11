import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCollection} from '../src/net/normalize.mjs';
const context={kind:'comments',contentId:'abcdefghijk',initialToken:'first'};
const normalize=response=>normalizeCollection(response,context,{endpoint:'next',continuation:false});
const cursor=token=>({continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token}}}});
const thread=(key,id)=>({commentThreadRenderer:{commentViewModel:{commentViewModel:{commentKey:key,commentId:id}},replies:{commentRepliesRenderer:{subThreads:[cursor('reply-only')]}}}});
const entity=(key,id,text)=>({entityKey:key,payload:{commentEntityPayload:{key,properties:{commentId:id,content:{content:text},publishedTime:'Yesterday'},author:{displayName:'Author '+id,avatarThumbnailUrl:'https://example.com/a.jpg'},toolbar:{likeCountNotliked:'4.8M'}}}});
const page=(items,targetId='comments-section')=>({reloadContinuationItemsCommand:{targetId,continuationItems:items}});
test('comment page joins entities by key, maintains thread order and excludes reply cursors',()=>{
  const out=normalize({onResponseReceivedEndpoints:[page([{commentsHeaderRenderer:{countText:{simpleText:'12,345 Comments'}}}]),page([thread('b','B'),thread('a','A'),cursor('next')]),page([cursor('reply')],'comment-replies-item-A')],frameworkUpdates:{entityBatchUpdate:{mutations:[entity('a','A','First'),entity('b','B','Second'),entity('c','C','Unreferenced')]}}});
  assert.deepEqual(out.rows.map(r=>[r.id,r.text,r.author]),[['B','Second','Author B'],['A','First','Author A']]);
  assert.equal(out.rows[0].likes,'4.8M');assert.equal(out.rows[0].published,'Yesterday');assert.equal(out.rows[0].avatar,'https://example.com/a.jpg');assert.equal(out.count,12345);assert.equal(out.continuation.value,'next');
});
test('legacy comment rows remain supported; reply-only continuation is not a next page',()=>{
  const out=normalize({onResponseReceivedActions:[page([{commentThreadRenderer:{comment:{commentRenderer:{commentId:'A',authorText:{simpleText:'Author'},contentText:{runs:[{text:'Comment'}]},voteCount:{simpleText:'7'}}},replies:{commentRepliesRenderer:{subThreads:[cursor('reply')]}}}}])]});
  assert.equal(out.rows[0].text,'Comment');assert.equal(out.rows[0].likes,'7');assert.equal(out.continuation,null);
});
test('missing comment entities report a load failure rather than silently render blank rows',()=>{
  assert.throws(()=>normalize({onResponseReceivedEndpoints:[page([thread('a','A')])]}),/comment entities unavailable/);
});
test('empty known comments page is a valid empty collection',()=>{
  assert.deepEqual(normalize({onResponseReceivedEndpoints:[page([{commentsHeaderRenderer:{countText:{simpleText:'0 Comments'}}}])]}),{rows:[],continuation:null,count:0});
});
