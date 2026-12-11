import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsonResponse } from './http-response.mjs';
import {createGoogleAuth} from './google-auth.mjs';
const port=Number(process.env.PORT)||8080;
const auth=createGoogleAuth({port});

const root=resolve(fileURLToPath(new URL('../../',import.meta.url)));
const allowed=new Set(['browse','search','next','reel/reel_item_watch','reel/reel_watch_sequence','navigation/resolve_url']);
let session=null;
const userAgent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
function field(html,key){return html.match(new RegExp('"'+key+'":"([^"]+)"'))?.[1];}
function objectField(html,key){
  const marker='"'+key+'":',at=html.indexOf(marker);
  if(at<0)return null;
  const start=html.indexOf('{',at+marker.length);
  if(start<0)return null;
  let depth=0,quoted=false,escaped=false;
  for(let i=start;i<html.length;i++){
    const c=html[i];
    if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
    if(c==='"')quoted=true;
    else if(c==='{')depth++;
    else if(c==='}'&&!--depth){try{return JSON.parse(html.slice(start,i+1));}catch{return null;}}
  }
  return null;
}
async function anonymousSession(){
  if(session&&Date.now()-session.created<30*60_000)return session;
  const response=await fetch('https://www.youtube.com/',{headers:{'user-agent':userAgent,'accept-language':'en-US,en;q=0.9'}});
  if(!response.ok)throw Error('YouTube session bootstrap failed: HTTP '+response.status);
  const html=await response.text();
  const key=field(html,'INNERTUBE_API_KEY'),version=field(html,'INNERTUBE_CLIENT_VERSION');
  if(!key||!version)throw Error('YouTube client configuration unavailable');
  session={created:Date.now(),key,version,visitor:field(html,'VISITOR_DATA'),context:objectField(html,'INNERTUBE_CONTEXT')};
  return session;
}
async function upstream(endpoint,body,signal){
  const current=await anonymousSession();
  const context=current.context??{client:{hl:'en',gl:'RU',clientName:'WEB',clientVersion:current.version,
    ...(current.visitor?{visitorData:current.visitor}:{}),platform:'DESKTOP'}};
  const response=await fetch(`https://www.youtube.com/youtubei/v1/${endpoint}?key=${encodeURIComponent(current.key)}`,
    {method:'POST',signal,headers:{'content-type':'application/json','x-youtube-client-name':'1',
      'x-youtube-client-version':current.version,'origin':'https://www.youtube.com','user-agent':userAgent,
      ...(current.visitor?{'x-goog-visitor-id':current.visitor}:{})},body:JSON.stringify({...body,context})});
  return jsonResponse(response,endpoint);
}
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  try {
    if(!['localhost:'+port,'127.0.0.1:'+port].includes(req.headers.host)){res.writeHead(403);res.end();return;}
    if(path.startsWith('/api/auth/'))return await auth.route(req,res,path);
    if(path.startsWith('/api/net/')){
      const endpoint=path.slice('/api/net/'.length);
      if(req.method!=='POST'||!allowed.has(endpoint)&&endpoint!=='account/subscriptions'){res.writeHead(404);res.end();return;}
      let raw='';for await(const part of req){raw+=part;if(raw.length>65536)throw Error('Request too large');}
      const body=JSON.parse(raw);
      const signal=AbortSignal.timeout(20000);
      const result=endpoint==='account/subscriptions'?await auth.subscriptions(req,body,signal):await upstream(endpoint,body,signal);
      res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
      res.end(JSON.stringify(result));return;
    }
    if(path!=='/'&&!path.startsWith('/src/')&&!path.startsWith('/demo/')&&path!=='/index.html'){
      res.writeHead(404);res.end();return;
    }
    const file=resolve(root,'.'+(path==='/'?'/index.html':decodeURIComponent(path)));
    if(!file.startsWith(root+sep)&&file!==root){res.writeHead(403);res.end();return;}
    const data=await readFile(file);
    res.writeHead(200,{'content-type':types[extname(file)]??'application/octet-stream'});res.end(data);
  } catch(error){
    const code=error.status??(error.code==='ENOENT'?404:502);
    res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
    res.end(JSON.stringify({error:code===404?'Not found':error.message}));
  }
});
server.listen(port,'127.0.0.1',()=>console.log(`Liquid Snake: http://localhost:${port}`));
