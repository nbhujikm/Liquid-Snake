import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonResponse } from '../src/net/http-response.mjs';

test('NET rejects HTML and malformed JSON without exposing response bodies', async () => {
  await assert.rejects(jsonResponse(new Response('<html>private</html>',
    {headers:{'content-type':'text/html'}}), 'get_watch'), /expected JSON, received text\/html/);
  await assert.rejects(jsonResponse(new Response('{',
    {headers:{'content-type':'application\/json'}}), 'browse'), /invalid JSON/);
});

test('NET parses JSON success and preserves HTTP errors', async () => {
  assert.deepEqual(await jsonResponse(new Response('{"ok":true}',
    {headers:{'content-type':'application\/json; charset=utf-8'}}), 'search'), {ok:true});
  await assert.rejects(jsonResponse(new Response('blocked', {status:403}), 'player'), /HTTP 403/);
});

test('browser transport reports unexpected HTML and preserves local JSON errors', async () => {
  const {Net} = await import('../src/net/net.mjs');
  const fetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('<!DOCTYPE html>private', {status:501,headers:{'content-type':'text/html'}});
    await assert.rejects(new Net().request('SEARCH','query','test'), /NET search: HTTP 501/);
    globalThis.fetch = async () => new Response('<html>', {headers:{'content-type':'text/html'}});
    await assert.rejects(new Net().request('SEARCH','query','test'), /expected JSON/);
    globalThis.fetch = async () => new Response(JSON.stringify({error:'service unavailable'}), {status:502,headers:{'content-type':'application/json'}});
    await assert.rejects(new Net().request('SEARCH','query','test'), /service unavailable/);
  } finally {globalThis.fetch=fetch;}
});
