import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';

const authorizationEndpoint='https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint='https://oauth2.googleapis.com/token';
const profileEndpoint='https://openidconnect.googleapis.com/v1/userinfo';
const youtubeScope='https://www.googleapis.com/auth/youtube.readonly';
const cookieName='ls_oauth';
const sessionMs=8*60*60*1000, attemptMs=10*60*1000;
const random=()=>randomBytes(32).toString('base64url');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function cookie(req){return req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);}
function send(res,code,body,headers={}){res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer',...headers});res.end(JSON.stringify(body));}
function redirect(res,location,headers={}){res.writeHead(303,{'location':location,'cache-control':'no-store','referrer-policy':'no-referrer',...headers});res.end();}
function error(message,status=400){return Object.assign(new Error(message),{status});}
function cookieHeader(id,age=sessionMs/1000){return cookieName+'='+id+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age;}
export function createGoogleAuth({port=8080,env=process.env,fetcher=fetch,now=Date.now}={}){
  const clientId=env.GOOGLE_OAUTH_CLIENT_ID,secret=env.GOOGLE_OAUTH_CLIENT_SECRET;
  const redirectUri=env.GOOGLE_OAUTH_REDIRECT_URI??`http://localhost:${port}/api/auth/callback`;
  const configured=!!(clientId&&secret);
  const callback=new URL(redirectUri);
  if(callback.protocol!=='http:'||!['localhost','127.0.0.1'].includes(callback.hostname)||callback.port!==String(port)||callback.pathname!=='/api/auth/callback'||callback.search||callback.hash||callback.username||callback.password)throw Error('OAuth redirect URI must use the local server port and /api/auth/callback');
  const sessions=new Map(),attempts=new Map();
  const origin=callback.origin;
  const sweep=()=>{for(const [key,s] of sessions)if(s.until<=now())sessions.delete(key);for(const [key,a] of attempts)if(a.until<=now())attempts.delete(key);};
  const find=req=>sessions.get(cookie(req));
  const status=req=>{sweep();const s=find(req);return {configured,authenticated:!!s,account:s?.account??null};};
  const validOrigin=req=>req.headers.origin===origin&&req.headers.host===callback.host;
  async function upstream(url,options,message){
    const response=await fetcher(url,{...options,signal:options.signal??AbortSignal.timeout(15000)});
    if(!response.ok)throw error(message,response.status===401?401:502);
    try{return await response.json();}catch{throw error(message,502);}
  }
  async function exchange(fields){
    return upstream(tokenEndpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:secret,...fields})},'Google authorization failed');
  }
  async function tokenFor(s){
    if(s.expires>now()+30_000)return s.access;
    if(!s.refresh)throw error('Google session expired. Sign in again.',401);
    if(!s.renewing)s.renewing=(async()=>{
      const t=await exchange({grant_type:'refresh_token',refresh_token:s.refresh});
      if(!t.access_token)throw error('Google session expired. Sign in again.',401);
      s.access=t.access_token;s.expires=now()+Number(t.expires_in??3600)*1000;s.refresh=t.refresh_token??s.refresh;
      return s.access;
    })().finally(()=>{s.renewing=null;});
    return s.renewing;
  }
  async function route(req,res,path){
    sweep();
    try{
      if(path==='/api/auth/callback'){
        if(req.method!=='GET'||req.headers.host!==callback.host){send(res,400,{error:'Invalid OAuth callback'});return;}
        const query=new URL(req.url,origin).searchParams;
        const id=cookie(req),attempt=attempts.get(id);
        if(!attempt||attempt.used||!same(query.get('state'),attempt.state)){send(res,400,{error:'Invalid or expired OAuth state'});return;}
        attempt.used=true;
        if(query.has('error')||!query.get('code')){attempts.delete(id);redirect(res,'/?auth=cancelled');return;}
        const t=await exchange({grant_type:'authorization_code',code:query.get('code'),redirect_uri:redirectUri,code_verifier:attempt.verifier});
        if(!t.access_token||!String(t.scope??'').split(' ').includes(youtubeScope))throw error('YouTube read access was not granted',403);
        const profile=await upstream(profileEndpoint,{headers:{authorization:'Bearer '+t.access_token}},'Google account unavailable');
        if(!profile.sub)throw error('Google account unavailable',502);
        if(attempts.get(id)!==attempt||attempt.until<=now())throw error('OAuth attempt expired');
        attempts.delete(id);
        const key=random();
        sessions.delete(id);
        sessions.set(key,{access:t.access_token,refresh:t.refresh_token,expires:now()+Number(t.expires_in??3600)*1000,until:now()+sessionMs,account:{name:String(profile.name??'Google').slice(0,150)}});
        redirect(res,'/?auth=connected',{'set-cookie':cookieHeader(key)});return;
      }
      if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return;}
      if(path==='/api/auth/status'){send(res,200,status(req));return;}
      if(!validOrigin(req)){send(res,403,{error:'Invalid request origin. Open '+origin});return;}
      if(path==='/api/auth/start'){
        if(!configured)throw error('Google OAuth is not configured',503);
        if(sessions.size+attempts.size>=100)throw error('Too many local sessions',429);
        const id=random(),state=random(),verifier=random();
        attempts.delete(cookie(req));sessions.delete(cookie(req));
        attempts.set(id,{state,verifier,until:now()+attemptMs});
        const url=new URL(authorizationEndpoint);
        url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:'code',scope:'openid profile '+youtubeScope,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',access_type:'offline',prompt:'consent select_account'});
        send(res,200,{url:url.href},{'set-cookie':cookieHeader(id,attemptMs/1000)});return;
      }
      if(path==='/api/auth/logout'){sessions.delete(cookie(req));attempts.delete(cookie(req));send(res,200,{authenticated:false},{'set-cookie':cookieHeader('',0)});return;}
      send(res,404,{error:'Unknown authorization endpoint'});
    }catch(e){if(path==='/api/auth/callback'){redirect(res,'/?auth=failed');return;}send(res,e.status??502,{error:e.status?e.message:'Google authorization unavailable'});}
  }
  async function subscriptions(req,body,signal){
    sweep();
    if(!validOrigin(req))throw error('Invalid request origin',403);
    const s=find(req);if(!s)throw error('Subscriptions require sign-in',401);
    const params=new URLSearchParams({part:'snippet',mine:'true',maxResults:'50',order:'alphabetical'});
    if(body.continuation){if(typeof body.continuation!=='string'||body.continuation.length>4096)throw error('Invalid subscription continuation');params.set('pageToken',body.continuation);}
    try{const access=await tokenFor(s);
      if(find(req)!==s)throw error('Google session changed',401);
      const data=await upstream('https://www.googleapis.com/youtube/v3/subscriptions?'+params,{headers:{authorization:'Bearer '+access},signal},'YouTube subscriptions unavailable');
      if(find(req)!==s)throw error('Google session changed',401);
      return data;
    }catch(e){if(e.status===401)sessions.delete(cookie(req));throw e;}
  }
  return {route,subscriptions,status};
}
