import { normalizeCollection, normalizeSearch, normalizeStream, normalizeShortSeed } from './normalize.mjs';
import { jsonResponse } from './http-response.mjs';

export const contextKey = c => JSON.stringify([c.kind,c.contentId,c.channelId,c.section,c.params,c.initialToken,c.sequenceParams]);
function watchBody(id,context){
  const request={videoId:id,racyCheckOk:true,contentCheckOk:true,
    ...(context?.params?{params:context.params}:{}),...(context?.playlistId?{playlistId:context.playlistId}:{}),
    ...(Number.isInteger(context?.playlistIndex)?{playlistIndex:context.playlistIndex}:{})};
  return {playerRequest:request,watchNextRequest:request};
}

function collectionRequest(c, token) {
  if (!c || typeof c !== 'object') throw Error('Invalid collection context');
  if (token != null) {
    if (token.kind !== c.kind || token.key !== contextKey(c) || !token.value || !['browse','next','search','reel/reel_watch_sequence'].includes(token.endpoint))
      throw Error('Invalid continuation context');
    return [token.endpoint,{continuation:token.value}];
  }
  switch(c.kind) {
    case 'home': return ['browse',{browseId:'FEwhat_to_watch'}];
    case 'subscriptions': return ['browse',{browseId:'FEsubscriptions'}];
    case 'shorts': return ['navigation/resolve_url',{url:'https://www.youtube.com/shorts'}];
    case 'channel': return ['browse',{browseId:c.channelId}];
    case 'channel_tab': return ['browse',{browseId:c.channelId,params:c.params}];
    case 'home_tab': return ['browse',{browseId:'FEwhat_to_watch',params:c.params}];
    case 'watch': {
      const {playlistId,index,params,playerParams}=c.providerContext??{};
      return ['next',{videoId:c.contentId,...(playlistId?{playlistId}:{}),...(Number.isInteger(index)?{index}:{}),...(params?{params}:{}),...(playerParams?{playerParams}:{})}];
    }
    case 'comments': return [c.endpoint??'next',{continuation:c.initialToken}];
    case 'short_library': {
      const sequenceParams=c.providerContext?.sequenceParams??c.sequenceParams;
      if(!/^[\w-]{11}$/.test(c.contentId??''))throw Error('Invalid Short ID');
      return sequenceParams?['reel/reel_watch_sequence',{sequenceParams}]:['navigation/resolve_url',{url:'https://www.youtube.com/shorts/'+c.contentId}];
    }
    default: throw Error('Unknown collection context');
  }
}

async function browserTransport(endpoint, body, signal) {
  const response = await fetch('/api/net/'+endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});
  return jsonResponse(response, endpoint, {local:true});
}

export class Net {
  #session = 1;
  #active = new Set();
  #watchFlights = new Map();
  constructor(transport = browserTransport) { this.transport = transport; }
  get session() { return Object.freeze({id:`anonymous:${this.#session}`,authenticated:false}); }
  resetSession() { this.#session++; for(const controller of this.#active) controller.abort(); this.#active.clear(); return this.session; }
  dispose() { this.resetSession(); }
  #exchange(endpoint,body,signal){
    if(endpoint!=='get_watch')return this.transport(endpoint,body,signal);
    const key=JSON.stringify(body),old=this.#watchFlights.get(key);
    const flight=old&&!old.controller.signal.aborted?old:{controller:new AbortController(),users:0};
    if(flight!==old){
      flight.promise=Promise.resolve().then(()=>this.transport(endpoint,body,flight.controller.signal));
      this.#watchFlights.set(key,flight);
      flight.promise.then(()=>{if(this.#watchFlights.get(key)===flight)this.#watchFlights.delete(key);},
        ()=>{if(this.#watchFlights.get(key)===flight)this.#watchFlights.delete(key);});
    }
    flight.users++;
    return new Promise((resolve,reject)=>{
      let settled=false;
      const finish=(fn,value)=>{
        if(settled)return;
        settled=true;signal.removeEventListener('abort',abort);
        if(--flight.users===0&&!flight.controller.signal.aborted)flight.controller.abort();
        fn(value);
      };
      const abort=()=>finish(reject,new DOMException('Request aborted','AbortError'));
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted){abort();return;}
      flight.promise.then(value=>finish(resolve,value),error=>finish(reject,error));
    });
  }
  async request(source,operation,value,signal) {
    signal?.throwIfAborted();
    const generation=this.#session, controller=new AbortController();
    this.#active.add(controller);
    const abort=()=>controller.abort(); signal?.addEventListener('abort',abort,{once:true});
    try {
      let endpoint,body;
      if(source==='SEARCH'&&operation==='query') [endpoint,body]=['search',{query:value,params:'EgA%3D'}];
      else if(source==='FEED'&&['collection','continuation'].includes(operation))
        [endpoint,body]=collectionRequest(value.context,operation==='continuation'?value.continuation:null);
      else if(source==='MEDIA'&&operation==='stream') {
        const id=typeof value==='string'?value:value?.id;
        if(typeof id!=='string'||! /^[\w-]{11}$/.test(id))throw Error('Invalid video ID');
        [endpoint,body]=['get_watch',watchBody(id,typeof value==='object'?value.context:null)];
      } else throw Error('Unknown NET request');
      if(source==='FEED'&&operation==='collection'&&value.context.kind==='watch'){
        endpoint='get_watch';body=watchBody(value.context.contentId,value.context.providerContext);
      }
      let response=await this.#exchange(endpoint,body,controller.signal);
      if(endpoint==='navigation/resolve_url'&&source==='FEED'&&['shorts','short_library'].includes(value.context.kind)){
        controller.signal.throwIfAborted();
        const reel=response.endpoint?.reelWatchEndpoint;
        if(!reel)throw Error('YouTube Shorts entry unavailable');
        if(value.context.kind==='short_library'){
          if(!reel.sequenceParams)throw Error('YouTube Shorts sequence unavailable');
          endpoint='reel/reel_watch_sequence';
          response=await this.#exchange(endpoint,{sequenceParams:reel.sequenceParams},controller.signal);
        }else{
          endpoint='reel/reel_item_watch';
          response=await this.#exchange(endpoint,reel,controller.signal);
        }
      }
      controller.signal.throwIfAborted();
      if(generation!==this.#session)throw new DOMException('Network session changed','AbortError');
      if(source==='SEARCH')return normalizeSearch(response);
      if(source==='MEDIA')return normalizeStream(response,body.playerRequest.videoId);
      if(endpoint==='reel/reel_item_watch'){
        return normalizeShortSeed(response,value.context);
      }
      const collectionResponse=endpoint==='get_watch'&&Array.isArray(response)?
        response.find(x=>x.watchNextResponse)?.watchNextResponse:response;
      if(!collectionResponse)throw Error('Watch context unavailable');
      return normalizeCollection(collectionResponse,value.context,{endpoint,continuation:operation==='continuation'});
    } finally {signal?.removeEventListener('abort',abort);this.#active.delete(controller);}
  }
}
