import { normalizeCollection, normalizeSearch, normalizeStream, normalizeShortSeed } from './normalize.mjs';
import { jsonResponse } from './http-response.mjs';

export const contextKey = c => JSON.stringify([c.kind,c.contentId,c.channelId,c.section,c.params,c.initialToken,c.sequenceParams,c.providerContext??null]);
function videoBody(id,context){
  const request={videoId:id,racyCheckOk:true,contentCheckOk:true,
    ...(context?.params?{params:context.params}:{}),...(context?.playlistId?{playlistId:context.playlistId}:{}),
    ...(Number.isInteger(context?.index??context?.playlistIndex)?{index:context.index??context.playlistIndex}:{}),
    ...(context?.playerParams?{playerParams:context.playerParams}:{})};
  return request;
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
    case 'watch': return ['next',videoBody(c.contentId,c.providerContext)];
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
  constructor(transport = browserTransport) { this.transport = transport; }
  get session() { return Object.freeze({id:`anonymous:${this.#session}`,authenticated:false}); }
  resetSession() { this.#session++; for(const controller of this.#active) controller.abort(); this.#active.clear(); return this.session; }
  dispose() { this.resetSession(); }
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
        [endpoint,body]=['player',videoBody(id,typeof value==='object'?value.context:null)];
      } else throw Error('Unknown NET request');
      let response=await this.transport(endpoint,body,controller.signal);
      if(endpoint==='navigation/resolve_url'&&source==='FEED'&&['shorts','short_library'].includes(value.context.kind)){
        controller.signal.throwIfAborted();
        const reel=response.endpoint?.reelWatchEndpoint;
        if(!reel)throw Error('YouTube Shorts entry unavailable');
        if(value.context.kind==='short_library'){
          if(!reel.sequenceParams)throw Error('YouTube Shorts sequence unavailable');
          endpoint='reel/reel_watch_sequence';
          response=await this.transport(endpoint,{sequenceParams:reel.sequenceParams},controller.signal);
        }else{
          endpoint='reel/reel_item_watch';
          response=await this.transport(endpoint,reel,controller.signal);
        }
      }
      controller.signal.throwIfAborted();
      if(generation!==this.#session)throw new DOMException('Network session changed','AbortError');
      if(source==='SEARCH')return normalizeSearch(response);
      if(source==='MEDIA')return normalizeStream(response,body.videoId);
      if(endpoint==='reel/reel_item_watch'){
        return normalizeShortSeed(response,value.context);
      }
      if(!response)throw Error('Collection context unavailable');
      return normalizeCollection(response,value.context,{endpoint,continuation:operation==='continuation'});
    } finally {signal?.removeEventListener('abort',abort);this.#active.delete(controller);}
  }
}
