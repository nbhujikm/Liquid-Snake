import { jsonResponse } from './http-response.mjs';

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
export async function upstream(endpoint,body,signal){
  const current=await anonymousSession();
  const context=current.context??{client:{hl:'en',gl:'RU',clientName:'WEB',clientVersion:current.version,
    ...(current.visitor?{visitorData:current.visitor}:{}),platform:'DESKTOP'}};
  const response=await fetch(`https://www.youtube.com/youtubei/v1/${endpoint}?key=${encodeURIComponent(current.key)}`,
    {method:'POST',signal,headers:{'content-type':'application/json','x-youtube-client-name':'1',
      'x-youtube-client-version':current.version,'origin':'https://www.youtube.com','user-agent':userAgent,
      ...(current.visitor?{'x-goog-visitor-id':current.visitor}:{})},body:JSON.stringify({...body,context})});
  return jsonResponse(response,endpoint);
}
