import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createGoogleAuth} from '../src/net/google-auth.mjs';
import {Net} from '../src/net/net.mjs';
import {createApplication} from './support/test-application.mjs';
import {Net as DemoNet} from './support/demo-net.mjs';

const origin='http://localhost:8082';
const youtubeScope='https://www.googleapis.com/auth/youtube.readonly';
const channelId='UC'+'a'.repeat(22), otherId='UC'+'b'.repeat(22);
const row=id=>({snippet:{resourceId:{channelId:id},title:'Channel '+id,thumbnails:{default:{url:'https://example.com/avatar.jpg'}}}});
const json=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
function harness(env={GOOGLE_OAUTH_CLIENT_ID:'test-client',GOOGLE_OAUTH_CLIENT_SECRET:'test-secret'}){
 let now=10000, calls=[];
 const auth=createGoogleAuth({port:8082,env,now:()=>now,fetcher:async(url,options)=>{
   calls.push({url:String(url),options});
   if(String(url).includes('/token')){
     const body=options.body;
     if(body.get('grant_type')==='refresh_token'){assert.equal(body.get('refresh_token'),'test-refresh');return json({access_token:'refreshed-access',expires_in:3600});}
     return json({access_token:'test-access',refresh_token:'test-refresh',expires_in:60,scope:'openid profile '+youtubeScope});
   }
   if(String(url).includes('/userinfo'))return json({sub:'google-user',name:'Test User'});
   assert.match(String(url),/www.googleapis.com\/youtube\/v3\/subscriptions/);
   assert.ok(['Bearer test-access','Bearer refreshed-access'].includes(options.headers.authorization));
   return json({items:[row(channelId)],nextPageToken:'second'});
 }});
 function request(url,method='POST',cookie,requestOrigin=origin){return {url,method,headers:{host:'localhost:8082',origin:requestOrigin,...(cookie?{cookie}:{})}};}
 async function route(path,{method='POST',cookie,requestOrigin=origin}={}){
   let code,headers,body;
   const res={writeHead(c,h={}){code=c;headers=h;},end(v){body=v?JSON.parse(v):undefined;}};
   await auth.route(request(path,method,cookie,requestOrigin),res,new URL(path,origin).pathname);
   return {code,headers,body};
 }
 return {auth,request,route,calls,advance:ms=>now+=ms};
}
test('OAuth authorization is cookie-bound, single-use and PKCE protected; tokens stay server-side',async()=>{
 const h=harness();
 assert.deepEqual((await h.route('/api/auth/status')).body,{configured:true,authenticated:false,account:null});
 assert.equal((await h.route('/api/auth/start',{requestOrigin:'https://evil.example'})).code,403);
 const start=await h.route('/api/auth/start');
 assert.equal(start.code,200);
 const temporary=start.headers['set-cookie'].split(';')[0];
 assert.match(start.headers['set-cookie'],/HttpOnly; SameSite=Lax/);
 const url=new URL(start.body.url);
 assert.equal(url.origin,'https://accounts.google.com');
 assert.equal(url.searchParams.get('redirect_uri'),origin+'/api/auth/callback');
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 assert.ok(url.searchParams.get('scope').includes(youtubeScope));assert.ok(!start.body.url.includes('test-secret'));
 const cb='/api/auth/callback?code=sample-code&state='+url.searchParams.get('state');
 assert.equal((await h.route(cb,{method:'GET'})).code,400);
 assert.equal((await h.route('/api/auth/callback?code=x&state=bad',{method:'GET',cookie:temporary})).code,400);
 const result=await h.route(cb,{method:'GET',cookie:temporary});
 assert.equal(result.code,303);assert.equal(result.headers.location,'/?auth=connected');
 const session=result.headers['set-cookie'].split(';')[0];assert.notEqual(session,temporary);
 const exchange=h.calls[0].options.body;
 assert.equal(createHash('sha256').update(exchange.get('code_verifier')).digest('base64url'),url.searchParams.get('code_challenge'));
 assert.equal((await h.route(cb,{method:'GET',cookie:temporary})).code,400);
 const status=(await h.route('/api/auth/status',{cookie:session})).body;
 assert.deepEqual(status,{configured:true,authenticated:true,account:{name:'Test User'}});
 assert.ok(!JSON.stringify(status).includes('test-access'));
 await assert.rejects(h.auth.subscriptions(h.request('/api/net/account/subscriptions','POST',temporary),{}),/require sign-in/);
 assert.equal((await h.auth.subscriptions(h.request('/api/net/account/subscriptions','POST',session),{})).items.length,1);
 h.advance(60000);
 await h.auth.subscriptions(h.request('/api/net/account/subscriptions','POST',session),{continuation:'second'});
 assert.ok(h.calls.some(c=>c.options.body?.get('grant_type')==='refresh_token'));
 assert.match(h.calls.at(-1).url,/pageToken=second/);
 assert.equal((await h.route('/api/auth/logout',{cookie:session,requestOrigin:'https://evil.example'})).code,403);
 await h.route('/api/auth/logout',{cookie:session});
 assert.equal((await h.route('/api/auth/status',{cookie:session})).body.authenticated,false);
 await assert.rejects(h.auth.subscriptions(h.request('/api/net/account/subscriptions','POST',session),{}),/require sign-in/);
});
test('OAuth without configured credentials remains anonymous and cannot start',async()=>{
 const h=harness({});assert.equal((await h.route('/api/auth/status')).body.configured,false);
 assert.equal((await h.route('/api/auth/start')).code,503);assert.equal(h.calls.length,0);
});
test('NET publishes authorization commands and maps official subscription pages; logout clears session',async()=>{
 const calls=[],navigation=[];
 const net=new Net(async(e,b)=>{calls.push([e,b]);if(e==='auth/status')return {configured:true,authenticated:true,account:{name:'Test User'}};
   if(e==='auth/logout')return {authenticated:false};
   if(e==='account/subscriptions')return b.continuation?{items:[row(otherId)]}:{items:[row(channelId)],nextPageToken:'next'};
   throw Error('Unexpected request '+e);
 },{auth:true,navigate:url=>navigation.push(url)});
 await net.init();assert.equal(net.session.authenticated,true);
 let offers;net.commandOffers.subscribe(source=>offers=source);
 assert.equal(offers('SETTINGS')[0].action,'AUTH_LOGOUT');assert.deepEqual(offers('HOME'),[]);
 const context={kind:'subscriptions'};
 const a=await net.request('FEED','collection',{context});
 assert.equal(a.rows[0].kind,'channel');assert.equal(a.rows[0].channelId,channelId);
 const b=await net.request('FEED','continuation',{context,continuation:a.continuation});
 assert.equal(b.rows[0].id,otherId);assert.equal(b.continuation,null);
 await assert.rejects(net.request('FEED','continuation',{context:{kind:'home'},continuation:a.continuation}),/Invalid continuation context/);
 assert.equal((await net.execute('AUTH_LOGOUT')).accepted,true);assert.equal(net.session.authenticated,false);assert.deepEqual(navigation,['/']);
 await assert.rejects(net.request('FEED','continuation',{context,continuation:a.continuation}),/Invalid continuation context/);
});
test('subscription channel rows expose existing OPEN_CHANNEL commands and common pagination',async()=>{
 class SubscriptionNet extends DemoNet{
  async request(s,o,v,signal){
   if(v?.context?.kind==='subscriptions')return o==='collection'?{rows:[{id:channelId,kind:'channel',title:'Subscribed',channelId,channelName:'Subscribed'}],continuation:{value:'more'}}:{rows:[{id:otherId,kind:'channel',title:'Other',channelId:otherId,channelName:'Other'}],continuation:null};
   return super.request(s,o,v,signal);
  }
 }
 const app=await createApplication({getItem:()=>null,setItem(){}},new SubscriptionNet());
 const command=a=>app.control.snapshot().commands.find(c=>c.action===a);
 await app.control.activate(command('SUBSCRIPTIONS'));
 assert.equal(command('OPEN_CHANNEL').contentId,channelId);
 assert.equal(app.feed.channelInfo(channelId).name,'Subscribed');
 assert.ok(command('LOAD_MORE'));await app.control.activate(command('LOAD_MORE'));
 assert.equal(app.feed.collection().contentIds.length,2);assert.equal(command('LOAD_MORE'),undefined);
});
