import { normalizeCollection, normalizeShortSeed, normalizeSubscriptions } from './normalize.mjs';
import { jsonResponse } from './http-response.mjs';

import { contextKey } from './context.mjs';
import {CommandOffers,accepted,rejected,immutableData,offer} from '../infrastructure/runtime.mjs';

function videoBody(id,context){
  const request={videoId:id,racyCheckOk:true,contentCheckOk:true,
    ...(context?.params?{params:context.params}:{}),...(context?.playlistId?{playlistId:context.playlistId}:{}),
    ...(Number.isInteger(context?.index)?{index:context.index}:{}),
    ...(context?.playerParams?{playerParams:context.playerParams}:{})};
  return request;
}

function collectionRequest(c, token, authenticated=false) {
  if (!c || typeof c !== 'object') throw Error('Invalid collection context');
  if (token != null) {
    if (token.kind !== c.kind || token.key !== contextKey(c) || !token.value || !['browse','next','search','reel/reel_watch_sequence',...(authenticated&&c.kind==='subscriptions'?['account/subscriptions']:[])].includes(token.endpoint) || (authenticated&&c.kind==='subscriptions'&&token.endpoint!=='account/subscriptions'))
      throw Error('Invalid continuation context');
    return [token.endpoint,{continuation:token.value}];
  }
  switch(c.kind) {
    case 'home': return ['browse',{browseId:'FEwhat_to_watch'}];
    case 'subscriptions': return authenticated?['account/subscriptions',{}]:['browse',{browseId:'FEsubscriptions'}];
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
  const response = await fetch((endpoint.startsWith('auth/')?'/api/':'/api/net/')+endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});
  return jsonResponse(response, endpoint, {local:true});
}

export class Net {
  #session = 1;
  #active = new Set();
  #auth={configured:false,authenticated:false,account:null};
  #authEnabled;
  #navigate;
  #authBusy=false;
  commandOffers=new CommandOffers();
  constructor(transport=browserTransport,{auth=transport===browserTransport,navigate=url=>location.assign(url)}={}){
    this.transport=transport;this.#authEnabled=auth;this.#navigate=navigate;
  }
  get session(){return immutableData({id:(this.#auth.authenticated?'account:':'anonymous:')+this.#session,authenticated:this.#auth.authenticated,account:this.#auth.account,configured:this.#auth.configured});}
  async init(){
    if(!this.#authEnabled)return;
    try{const status=await this.transport('auth/status',{},AbortSignal.timeout(5000));
      this.#auth=immutableData({configured:status.configured===true,authenticated:status.authenticated===true,account:status.account?.name?{name:String(status.account.name)}:null});
    }catch{this.#auth={configured:false,authenticated:false,account:null};}
    this.#publishAuth();
  }
  #publishAuth(){
    const action=this.#auth.authenticated?'AUTH_LOGOUT':'AUTH_LOGIN';
    const entry=offer('ACCOUNT',action,'NET');
    this.commandOffers.publish(context=>this.#authBusy?[]:(context==='SETTINGS'||context==='SUBSCRIPTIONS'&&!this.#auth.authenticated)?[entry]:[]);
  }
  async execute(action){
    if(!this.#authEnabled||this.#authBusy)return rejected('Authorization unavailable');
    if(action==='AUTH_LOGIN'&&!this.#auth.authenticated){
      if(!this.#auth.configured)return rejected('Настройте Google OAuth Client ID и Client Secret на локальном сервере.');
      this.#authBusy=true;
      try{const result=await this.transport('auth/start',{},AbortSignal.timeout(15000));
        const url=new URL(result.url);
        if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth')throw Error('Invalid Google authorization URL');
        this.#navigate(url.href);return accepted;
      }catch(error){return rejected(error.message);}finally{this.#authBusy=false;}
    }
    if(action==='AUTH_LOGOUT'&&this.#auth.authenticated){
      this.#authBusy=true;
      try{await this.transport('auth/logout',{},AbortSignal.timeout(15000));
        this.#auth={configured:this.#auth.configured,authenticated:false,account:null};
        this.resetSession();this.#navigate('/');return accepted;
      }catch(error){return rejected(error.message);}finally{this.#authBusy=false;this.#publishAuth();}
    }
    return rejected('Authorization command unavailable');
  }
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
        [endpoint,body]=collectionRequest(value.context,operation==='continuation'?value.continuation:null,this.#auth.authenticated);
      else throw Error('Unknown NET request');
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
      if(endpoint==='account/subscriptions')return normalizeSubscriptions(response,value.context);
      if(source==='SEARCH')return normalizeCollection(response,{kind:'search',query:value},{endpoint,continuation:false});
      if(endpoint==='reel/reel_item_watch'){
        return normalizeShortSeed(response,value.context);
      }
      if(!response)throw Error('Collection context unavailable');
      return normalizeCollection(response,value.context,{endpoint,continuation:operation==='continuation'});
    } finally {signal?.removeEventListener('abort',abort);this.#active.delete(controller);}
  }
}
