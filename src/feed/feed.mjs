import { CommandOffers, accepted, navigationOffer, offer, rejected, immutableData } from '../infrastructure/runtime.mjs';
import { MetadataCache } from './metadata.mjs';

const maxQueuePagesPerStep = 8;
const roots = ['HOME', 'SUBSCRIPTIONS', 'SHORTS'];
const browseLinks = roots.map(id=>navigationOffer(id));
const expandOffer=offer('PLAYER','EXPAND','FEED');

export class Feed {
  #collections = new Map();
  #catalog = new MetadataCache();
  #selected = new Map();
  #playContext = null;
  #savedPlayContext = null;
  #channelRoutes = new Map();
  // Exactly one playback transition owns provisional collection resources.
  #operation = null;
  // CONTROL may deliver FEED after MEDIA has settled. This is a one-shot
  // delivery receipt, not another owner of a playback transition.
  #deliveries = new WeakMap();
  #availability = Object.freeze({sessionId: null, next: false, previous: false});
  #queueListeners = new Map();
  #loadErrors = new WeakSet();
  #search = null;
  #shortModalSource=null;
  #serial = 0;
  #playIntent = 0;

  commandOffers = new CommandOffers();
  #unsubscribeNavigation;
  #unsubscribeSession;

  connect(registry) {
    this.net = registry.get('NET');
    this.control = registry.get('CONTROL');
    this.supervisor = registry.get('SUPERVISOR');
    this.#unsubscribeNavigation = this.control.subscribeNavigation(this.observeNavigation.bind(this), 'FEED');
    this.#unsubscribeSession = registry.get('MEDIA').subscribeSession(this.observeMedia.bind(this),
      error => this.supervisor.report('FEED', error));
  }

  disconnect() {
    this.#unsubscribeNavigation?.();
    this.#unsubscribeSession?.();
  }

  #create(id, requestContext, retention = 'session', parent = null) {
    const c = { id, requestContext: immutableData(requestContext), parent, retention, ownerId:null,
      entries: [], items: [], sections: [], defaultSection: null, tabOffers: new Map(), channelOffers: new Map(), continuation: null, readCursors:new Set(), loadState: 'IDLE', request: null, error: null,
      more: offer(id, 'LOAD_MORE', 'FEED'), refresh: offer(id, 'REFRESH', 'FEED') };
    this.#collections.set(id, c);
    return c;
  }

  #resolve(context = this.control.context) {
    let id = context === 'SHORT_VIEW' ? this.#shortModalSource : context === 'WATCH' ? this.#watchContainer : context === 'SEARCH' ? this.#search : this.#channelRoutes.get(context)?.id ?? context;
    const seen = new Set();
    while (id && this.#selected.has(id) && !seen.has(id)) {
      seen.add(id); id=this.#selected.get(id);
    }
    return id;
  }

  get globalContainer() {
    const id=this.#resolve(this.control.globalContext);
    return this.#collections.has(id)?id:null;
  }

  get #pending() {
    return this.#operation?.type === 'selection' ? this.#operation : null;
  }

  get #step() { return this.#operation?.type === 'adjacent' ? this.#operation : null; }

  #takePending() {
    const pending = this.#pending;
    if (this.#operation?.type === 'selection') this.#operation = null;
    return pending;
  }

  get #confirmedWatch() {
    const context=this.#playContext?.kind==='video'?this.#playContext:this.#savedPlayContext;
    return context?.kind==='video'?context.containerId:null;
  }

  get #watchContainer() {
    return (this.#pending?.kind==='video'?this.#pending.queue.id:null) ?? this.#confirmedWatch;
  }

  get playContext() {return immutableData(this.#playContext); }

  #isShorts(c) {
    return c?.id==='SHORTS' || c?.presentation==='shorts';
  }

  get shortScope() {
    const c=this.#collections.get(this.activeContainer);
    return c&&(this.control.context==='SHORT_VIEW'||this.#isShorts(c))?
      this.control.navigationSnapshot().scope:null;
  }

  get activeContainer() {
    const id = this.#resolve();
    return this.#collections.has(id) ? id : null;
  }

  collection(id = this.activeContainer) {
    const c = this.#collections.get(id);
    return c ? immutableData({id:c.id,retention:c.retention,parent:c.parent,requestContext:c.requestContext,contentIds:c.items.map(e=>e.id),continuation:c.continuation,loadState:c.loadState,error:c.error}) : null;
  }

  items(id = this.activeContainer) {
    return immutableData((this.#collections.get(id)?.items??[]).map(row=>({...this.#catalog.get(row.id),...row})));
  }

  shortsView() {
    const c=this.#collections.get(this.activeContainer);
    if (!c || (!this.#isShorts(c)&&this.control.context!=='SHORT_VIEW')) return null;
    const play=this.#playContext?.kind==='short'&&(this.#playContext.sourceId===c.id||this.#playContext.containerId===c.id) ? this.#playContext : null;
    const queue=play && this.#collections.get(play.containerId);
    const entries=queue?.entries ?? c.entries.filter(e=>e.recipients[0].parameters.kind==='short');
    const step = play && this.#step?.play === this.#playContext ? this.#step : null;
    const pending=this.#pending;
    const selecting=pending?.kind==='short'&&(pending.sourceId===c.id||pending.queue.id===c.id);
    const selected=selecting ? pending.contentId : (step?.item?.contentId ?? play?.contentId);
    const index=entries.findIndex(e=>e.contentId===selected);
    const row=this.metadata(entries[index<0?0:index]?.contentId);
    return {id:row?.id??null,title:row?.title??'',channelName:row?.channelName??'',channelId:row?.channelId,
      index:index<0?0:index,count:entries.length,active:!!play,continuation:(queue??c).continuation!==null,
      selecting:!!step?.item,
      loading:c.loadState==='LOADING'||queue?.loadState==='LOADING'||!!selecting,
      error:c.error??queue?.error??this.#collections.get(play?.containerId)?.error??null};
  }

  async startShorts() {
    const c=this.#collections.get(this.activeContainer);
    if (!this.#isShorts(c) || !c.entries.length) return rejected('No Shorts available');
    const command=this.control.snapshot().commands.find(cmd=>cmd.group===c.id&&cmd.action==='PLAY');
    return command ? this.control.activate(command) : rejected('Short unavailable');
  }

  // Each playback uses one collection: recommendations, native playlist or Shorts.
  #createPlaybackCollection(source,value,row) {
    if(value.kind==='video'){
      const c=this.#itemLibrary({contentId:row.id,kind:'video',collectionContext:row.collectionContext},source.requestContext.kind==='watch'?source.parent:source.id);
      c.sequenceMode=value.playlist?'native':'recommended';c.current=row;
      if(c.sequenceMode==='recommended'){
        c.history=[];c.forward=[];c.playback=null;
        if(source.sequenceMode==='recommended'&&source.id===this.#playContext?.containerId&&source.current?.id!==row.id)c.history=[...source.history,source.current].slice(-50);
      }
      this.#updateChannelOffers(c);
      return c;
    }
    if(value.kind==='short'&&this.#isShorts(source)){
      // A provider-owned Shorts sequence is already the browsing collection.
      // Playback refers to it; it does not copy its items or continuation.
      source.sequenceMode='shorts';
      return source;
    }
    if(value.kind==='short'&&source.sequenceMode==='shorts')return source;
    if(value.kind==='short'){
      const c=this.#itemLibrary({contentId:row.id,kind:'short',collectionContext:row.collectionContext},source.id);
      c.sequenceMode='shorts';c.seed=row;
      this.#setRows(c,[row],false);
      return c;
    }
    throw Error('Unsupported playback content');
  }

  readLaunch(dispatch) {
    const operation = this.#pending;
    if (!operation || operation.dispatch !== dispatch) return null;
    const launch = operation.launch;
    if (!launch || (launch.kind === 'short' && (!launch.scope || launch.scope !== this.shortScope))) return null;
    return launch;
  }

  subscribeQueueAvailability(listener, reportError = error => this.supervisor.report('FEED', error)) {
    const notify = availability => {
      try { Promise.resolve(listener(availability)).catch(reportError); }
      catch (error) { reportError(error); }
    };
    this.#queueListeners.set(listener, notify);
    notify(this.#availability);
    return () => this.#queueListeners.delete(listener);
  }

  #publishQueueAvailability() {
    const play = this.#playContext;
    const queue = this.#collections.get(play?.containerId);
    const ready = queue && !this.#operation && queue.sequenceMode!=='native';
    const recommended=queue?.sequenceMode==='recommended';
    const index = ready&&!recommended ? queue.items.findIndex(item => item.id === play.contentId) : -1;
    const previous = !!(ready&&(recommended?(queue.history.length||queue.playback?.previous):index>0));
    const next = !!(ready&&(recommended?(queue.forward.length||queue.playback?.next):index>=0&&(index+1<queue.items.length||queue.continuation!==null)));
    const autoplay = !!(ready&&recommended&&queue.playback?.next);
    const delaySeconds=autoplay?queue.playback.delaySeconds:null;
    const sessionId = play?.sessionId ?? null;
    const old = this.#availability;
    if (old.sessionId === sessionId && old.next === next && old.previous === previous && old.autoplay===autoplay && old.delaySeconds===delaySeconds) return;
    this.#availability = Object.freeze({sessionId, next, previous,autoplay,delaySeconds});
    for (const notify of this.#queueListeners.values()) notify(this.#availability);
  }

  #cancelStep() {
    const step = this.#step;
    if (!step) return;
    this.#operation = null;
    step.lifetime.abort();
    if (step.request && step.queue.request === step.request) {
      step.request.abort();
      step.queue.request = null;
      step.queue.loadState = 'READY';
    }
  }

  async requestAdjacent(action, sessionId, dispatch) {
    const play = this.#playContext;
    const queue = this.#collections.get(play?.containerId);
    if (!queue || !['NEXT', 'PREVIOUS'].includes(action) || sessionId !== play.sessionId ||
        this.#operation) throw new Error('Очередь недоступна');
    if(queue.sequenceMode==='recommended')return this.#requestRecommended(queue,play,action,dispatch);
    if(queue.sequenceMode!=='shorts')throw Error('Sequence belongs to the player');
    const index = queue.items.findIndex(item => item.id === play.contentId);
    const target = index + (action === 'NEXT' ? 1 : -1);
    if (index < 0 || target < 0) throw new Error('Нет предыдущего ролика');
    const step = {type:'adjacent', dispatch, queue, play, lifetime: new AbortController()};
    this.#playIntent++;
    this.#operation = step;
    this.#publish();
    try {
      let pages = 0;
      while (target >= queue.items.length && queue.continuation !== null) {
        if (pages === maxQueuePagesPerStep)
          throw new Error('Подходящий ролик пока не найден. Нажмите «Следующий», чтобы продолжить поиск.');
        pages++;
        if (queue.request) throw new Error('Очередь уже загружается');
        const loading = this.#load(queue, true);
        step.request = queue.request;
        const result = await loading;
        if (this.#step !== step) throw new Error('Переход по очереди отменён');
        if (!result.accepted) throw new Error(result.reason);
        if (target >= queue.items.length && queue.error) throw new Error(queue.error);
      }
      const row = queue.items[target];
      if (!row) throw new Error('Конец очереди');
      step.item = {contentId: row.id, kind: row.kind, collectionContext: row.collectionContext};
      step.launch = Object.freeze({contentId: row.id, kind: row.kind,
        containerId: queue.id, sessionId: play.sessionId, signal: step.lifetime.signal, scope: row.kind === 'short' ? this.shortScope : null});
      return step.launch;
    } catch (error) {
      if (this.#step === step) { this.#cancelStep(); this.#publish(); }
      throw error;
    }
  }

  #requestRecommended(queue,play,action,dispatch){
    const previous=action==='PREVIOUS';
    const trail=previous?queue.history:queue.forward;
    const row=trail.at(-1)??(previous?queue.playback?.previous:queue.playback?.next);
    if(!row?.id||row.id===play.contentId)throw Error('Provider transition unavailable');
    const step={type:'adjacent',dispatch,queue,play,action,row,fromHistory:!!trail.length,lifetime:new AbortController()};
    step.item={contentId:row.id,kind:'video',collectionContext:row.collectionContext};
    step.launch=Object.freeze({contentId:row.id,kind:'video',containerId:queue.id,sessionId:play.sessionId,signal:step.lifetime.signal,scope:null});
    this.#playIntent++;this.#operation=step;this.#publish();return step.launch;
  }

  #confirmRecommended(step,event){
    const {queue,row,action,fromHistory,play}=step;
    if(action==='PREVIOUS'){
      if(fromHistory)queue.history.pop();
      queue.forward.push(queue.current);
    }else{
      if(fromHistory)queue.forward.pop();else queue.forward=[];
      queue.history.push(queue.current);
    }
    queue.history=queue.history.slice(-50);queue.forward=queue.forward.slice(-50);
    return this.#replacePlaybackItem(queue,row,event,play);
  }

  #replacePlaybackItem(queue,row,event,play){
    queue.request?.abort();queue.request=null;queue.loading=null;
    this.#closeComments(queue.id);
    if(queue.comments){this.#dropCollection(queue.comments.id);queue.comments=null;}
    queue.current=row;
    if(queue.sequenceMode==='recommended')queue.playback=null;
    queue.requestContext=immutableData({kind:'watch',contentId:row.id,...(row.collectionContext?{providerContext:row.collectionContext}:{})});
    queue.items=[];queue.entries=[];queue.playlistOffers=new Map();queue.continuation=null;queue.readCursors.clear();queue.error=null;queue.loadState='IDLE';
    this.#catalog.store(row,'video');
    this.#reconcileSessions(event.active,event.suspended,{...play,sessionId:event.active.sessionId,contentId:row.id});
    this.#updateChannelOffers(queue);this.#collectUnused();this.#publish();
    void this.#load(queue).catch(error=>this.supervisor.report('FEED',error));
    return accepted;
  }

  // Browsing provenance (parent/sourceId) is not ownership. Cached roots
  // survive browsing; search collections survive while selected.
  // Session resources survive only while a confirmed or provisional context owns them.
  #collectUnused() {
    const retained=new Set([this.#search]);
    const keep=(context)=>{
      if(!context)return;
      retained.add(context.containerId);
    };
    keep(this.#playContext);keep(this.#savedPlayContext);
    const pending=this.#pending;
    if(pending)keep({containerId:pending.queue.id});
    for(const c of [...this.#collections.values()]){
      if((c.retention==='session'||c.retention==='source')&&!retained.has(c.id))this.#dropCollection(c.id);
    }
    this.#pruneMetadata();
  }

  #itemLibrary(item, parent) {
    const video = item.kind === 'video';
    return this.#create((video ? 'WATCH:' : 'SHORT_LIBRARY:') + item.contentId + ':' + ++this.#serial, {
      kind: video ? 'watch' : 'short_library', contentId: item.contentId,
      ...(item.collectionContext ? {providerContext: item.collectionContext} : {})
    }, 'session', parent);
  }

  comments(id = this.activeContainer) {
    const state = this.#collections.get(id)?.comments;
    if (!state) return null;
    return immutableData({count:state.count,preview:state.preview,open:state.open,rows:state.items,continuation:state.continuation,loadState:state.loadState,error:state.error});
  }

  snapshot() {
    return { activeContainer: this.activeContainer, globalContainer:this.globalContainer, playContext:this.playContext, watchContainer: this.#watchContainer,
      containers: [...this.#collections.keys()].map(id => this.collection(id)) };
  }

  metadata(id) { return this.#catalog.get(id); }
  channelInfo(id) { return this.#catalog.channel(id); }
  channel(id = this.activeContainer) {
    const c = this.#collections.get(id);
    if (!c || (c.requestContext.kind !== 'channel' && c.channelId == null)) return null;
    const info = this.#collections.get('CHANNEL:'+(c.channelId ?? c.requestContext.channelId));
    const channelMenu=this.sectionMenus(id).find(menu=>menu.ownerId===info?.id);
    return {...this.channelInfo(c.channelId ?? c.requestContext.channelId), loadState:c.loadState, error:c.error,
      sections: (info?.sections ?? []).map(({id,label})=>({id,label})),
      sectionOwner:channelMenu?.ownerId, activeSection: channelMenu?.activeSection ?? info?.defaultSection,
      items: this.items(c.id).filter(row => !['video','short'].includes(row.kind))};

  }

  async init() {
    for (const id of roots) {
      if (!this.#collections.has(id)) this.#create(id, {kind: id.toLowerCase()}, 'cache');
    }
    return this.ensureActive();
  }

  async recover(error) {
    if (!this.#loadErrors.has(error)) throw error;
    const failed = [...this.#collections.values()].filter(c => c.loadState === 'ERROR');
    for (const collection of failed) {
      if (this.#collections.get(collection.id) !== collection || collection.loadState !== 'ERROR') continue;
      const result = await this.#load(collection, collection.retryAppend);
      if (!result.accepted && collection.loadState === 'ERROR' && this.#collections.has(collection.id))
        throw new Error(result.reason);
    }
  }

  dispose() {
    this.#cancelStep();
    this.#operation = null;
    this.#deliveries = new WeakMap();
    for (const c of this.#collections.values()) { c.request?.abort(); c.comments?.request?.abort(); }
    this.#channelRoutes.clear();
    this.#selected.clear();this.#shortModalSource=null;
    this.#playContext=this.#savedPlayContext=null;
    this.#collections.clear();
    this.#catalog.clear();
    this.#search = null;
    this.#publish();
  }

  #publish() {
    this.control.batch(() => {
      this.#publishQueueAvailability();
      this.commandOffers.publish(this.#offers);
    });
  }

  #offers = (context) => {
    const c = this.#collections.get(this.#resolve(context));
    const commands = c ? [...(context==='SHORT_VIEW'?c.entries.filter(e=>e.recipients[0].parameters.kind==='short'):c.entries), ...c.channelOffers.values()] : [];
    if(c && context!=='SHORT_VIEW'){
      commands.push(...(c.playlistOffers?.values()??[]));
      for(const menu of this.sectionMenus(c.id)){
        const owner=this.#collections.get(menu.ownerId);
        for(const section of menu.sections){
          if(section.id===menu.activeSection)continue;
          const action=menu.action,key=action+':'+section.id;
          if(!owner.tabOffers.has(key))owner.tabOffers.set(key,Object.freeze({group:owner.id,action,target:'FEED',contentId:section.id}));
          commands.push(owner.tabOffers.get(key));
        }
      }
      if(c.loadState!=='LOADING'&&!(c.sequenceMode==='shorts'&&(this.#playContext?.containerId===c.id||this.#pending?.queue?.id===c.id))){
        if(!this.#isShorts(c)&&c.continuation!==null)commands.push(c.more);
        if(c.requestContext.kind!=='search')commands.push(c.refresh);
      }
    }
    if (context === 'WATCH' && c?.id === this.#watchContainer && !this.#pending && this.#playContext?.kind === 'video' && c.comments) {
      const state = c.comments;
      if (state.open) {
        commands.push(state.close);
        if (state.loadState === 'ERROR') commands.push(state.retry);
        else if (state.loadState === 'READY' && state.continuation !== null) commands.push(state.more);
      } else commands.push(state.show);
    }
    if(context!=='WATCH'&&context!=='SHORT_VIEW'&&this.#confirmedWatch&&this.#playContext?.kind==='video'&&!this.#pending)commands.push(expandOffer);
    commands.push(...browseLinks.filter(link=>this.#collections.has(link.action)));
    return commands;
  };

  #setRows(c, rows, append) {
    const entries = append ? [...c.entries] : [];
    const items = append ? [...c.items] : [];
    const seen = new Set(items.map(e => e.id));
    for (const row of rows) {
      const kind=row.kind??(c.requestContext.kind==='comments'?'comment':c.sequenceMode==='shorts'||this.#isShorts(c)?'short':'video');
      if(c.sequenceMode==='shorts'&&kind!=='short')continue;
      const item=this.#catalog.store(row,kind);
      if (!seen.has(row.id)) {
        items.push(Object.freeze(item));
        if (kind === 'video' || kind === 'short') entries.push(Object.freeze({ group: c.id, action: 'PLAY', contentId: row.id, prepare: this.#preparePlay, resultTarget: 'MEDIA',
          recipients: Object.freeze([
            Object.freeze({ target: 'FEED', parameters: Object.freeze({ contentId: row.id, kind,
              collectionContext: immutableData(row.collectionContext ?? null) }) }),
            Object.freeze({target: 'MEDIA'})
          ]) }));
        seen.add(row.id);
      }
    }
    c.entries = entries;
    c.items = items;
    const offers=new Map();
    for(const row of items){
      const launch=row.playlistLaunch;
      if(row.kind!=='playlist'||!launch)continue;
      const old=c.playlistOffers?.get(row.id);
      const previous=old&&JSON.stringify(old.recipients[0].parameters.playlist)===JSON.stringify(launch)?old:null;
      offers.set(row.id,previous??Object.freeze({group:c.id,action:'PLAY_PLAYLIST',contentId:row.id,prepare:this.#preparePlay,resultTarget:'MEDIA',recipients:Object.freeze([Object.freeze({target:'FEED',parameters:Object.freeze({contentId:launch.videoId,kind:'video',playlist:launch})}),Object.freeze({target:'MEDIA'})])}));
    }
    c.playlistOffers=offers;
    this.#updateChannelOffers(c);
    this.#pruneMetadata();
  }

  #pruneMetadata(){
    const retained = new Set([...this.#collections.values()].flatMap(x => x.items.map(e => e.id)));
    for (const x of this.#collections.values()) if (x.requestContext.kind === 'watch') {
      retained.add(x.requestContext.contentId);
      for(const row of [...(x.history??[]),...(x.forward??[])])retained.add(row.id);
    }
    const channels=new Set([...this.#collections.values()].flatMap(c=>[c.channelId,c.requestContext.channelId]).filter(Boolean));
    this.#catalog.retain(retained,channels);
  }

  #updateChannelOffers(c) {
    const ids = new Set([...c.items.filter(row=>row.kind==='channel').map(row=>row.id),...c.entries.map(e => this.#catalog.get(e.contentId)?.channelId),
      this.#catalog.get(c.requestContext.contentId)?.channelId].filter(Boolean));
    ids.delete(c.requestContext.channelId);
    c.channelOffers = new Map([...ids].map(id => [id, c.channelOffers.get(id) ??
      Object.freeze({group: c.id, action: 'OPEN_CHANNEL', target: 'FEED', contentId: id})]));
  }

  #load(c, append = false) {
    if (append && (c.request || c.continuation === null)) return Promise.resolve(rejected('No continuation available'));
    c.request?.abort();
    const request = new AbortController();
    c.request = request;
    c.loading = this.#readPage(c, request, append);
    return c.loading;
  }

  async #readPage(c, request, append) {
    c.loadState = 'LOADING';
    c.error = null;
    this.#publish();
    try {
      const response = immutableData(await this.net.request('FEED', append ? 'continuation' : 'collection',
        { context: c.requestContext, ...(append ? { continuation: c.continuation } : {}) }, request.signal));
      if (c.request !== request || this.#collections.get(c.id) !== c) return rejected('Obsolete collection response');
      if (!Array.isArray(response?.rows) || !('continuation' in response)) throw new Error('Invalid collection response');
      if(!append && Array.isArray(response.sections)) this.#setSections(c,response);
      if(!append&&response.current&&response.current.id===c.requestContext.contentId)this.#catalog.store(response.current,'video');
      this.#setRows(c,!append&&c.seed?[c.seed,...response.rows]:response.rows,append);
      if(!append&&c.sequenceMode==='recommended'){
        c.playback=response.playback??null;
        if(c.playback?.next?.id===c.requestContext.contentId)c.playback={...c.playback,next:null};
      }
      if (c.requestContext.kind === 'channel' && !append && response.channel?.id === c.requestContext.channelId) {
        this.#catalog.mergeChannel(response.channel);
      }
      if (!append && c.requestContext.kind === 'watch' && response.comments) {
        const data = response.comments;
        if (!c.comments && data.requestContext && data.count !== 0) {
          const child=this.#create(c.id+':COMMENTS',data.requestContext,'child',c.id);
          child.ownerId=c.id;
          child.count=data.count;child.preview=data.preview;child.open=false;
          child.show=offer(c.id,'OPEN_COMMENTS','FEED');child.close=offer(c.id,'CLOSE_COMMENTS','FEED');
          child.more=offer(c.id,'LOAD_MORE_COMMENTS','FEED');child.retry=offer(c.id,'RETRY_COMMENTS','FEED');
          c.comments=child;
        } else if (c.comments) {
          if(data.count!=null)c.comments.count=data.count;
          if(data.preview)c.comments.preview=data.preview;
        }
      }
      if(c.requestContext.kind==='comments'){
        if(response.count!=null)c.count=response.count;
        if(!append&&c.items.length)c.preview=c.items[0];
        if(c.count==null&&response.continuation==null)c.count=c.items.length;
      }
      if (append) c.readCursors.add(JSON.stringify(c.continuation));
      else c.readCursors.clear();
      c.continuation = response.continuation ?? null;
      if (c.continuation !== null && c.readCursors.has(JSON.stringify(c.continuation))) {
        const error = new Error('Источник повторил токен продолжения');
        c.continuation = null;
        c.error = error.message;
        this.supervisor.record('FEED', error);
      }
      c.loadState = 'READY';
      return accepted;
    } catch (error) {
      if (c.request !== request || request.signal.aborted || this.#collections.get(c.id) !== c)
        return rejected('Obsolete collection request');
      c.retryAppend = append;
      c.loadState = 'ERROR';
      const failure = error instanceof Error ? error : new Error(String(error));
      c.error = failure.message;
      this.#loadErrors.add(failure);
      this.supervisor.report('FEED', failure);
      return rejected(failure.message);
    } finally {
      if (c.request === request && this.#collections.get(c.id) === c) {
        c.request = null;
        c.loading = null;
        this.#publish();
      }
    }
  }

  // NET describes tabs for any collection, not only channels. A default section
  // is represented by the initial response; other sections are loaded lazily.
  #setSections(c,response) {
    const sections=response.sections.map(tab=>{
      if(typeof tab.id!=='string'||!tab.id||typeof tab.label!=='string'||!tab.requestContext||typeof tab.requestContext!=='object')
        throw Error('Invalid collection section');
      return {id:tab.id,label:tab.label,requestContext:immutableData(tab.requestContext),presentation:tab.presentation??null};
    });
    if(new Set(sections.map(t=>t.id)).size!==sections.length ||
      (sections.length&&!sections.some(t=>t.id===response.defaultSection)))throw Error('Invalid collection sections');
    const previous=c.sections;
    c.sections=sections;c.defaultSection=response.defaultSection??null;
    for(const tab of previous){
      const next=sections.find(t=>t.id===tab.id);
      if(next&&next.id!==c.defaultSection&&JSON.stringify(next.requestContext)===JSON.stringify(tab.requestContext))continue;
      const id=c.id+':TAB:'+encodeURIComponent(tab.id);
      if(this.#collections.has(id)){
        this.#dropCollection(id);
        if(this.#selected.get(c.id)===id)this.#selected.delete(c.id);
        for(const route of this.#channelRoutes.values())if(route.id===id)route.id=c.id;
      }
    }
    c.tabOffers.clear();
  }

  #dropCollection(id) {
    const c=this.#collections.get(id);
    if(!c)return;
    for(const child of [...this.#collections.values()])if(child.ownerId===id)this.#dropCollection(child.id);
    c.request?.abort();this.#selected.delete(id);this.#collections.delete(id);
  }

  sectionMenus(id=this.activeContainer) {
    const menus=[];
    let c=this.#collections.get(id),child=null;
    const seen=new Set();
    while(c&&!seen.has(c.id)){
      seen.add(c.id);
      if(c.sections.length)menus.unshift({ownerId:c.id,
        action:'SELECT_SECTION',
        sections:c.sections.map(({id,label})=>({id,label})),
        activeSection:child?.sectionId??c.defaultSection});
      child=c;c=this.#collections.get(c.ownerId);
    }
    return menus;
  }

  sections(id=this.activeContainer) {return this.sectionMenus(id).at(-1)??null;}

  async #selectSection(c,tabId,ownerId) {
    const route=this.#channelRoutes.get(this.control.context);
    if(!this.sectionMenus(c.id).some(menu=>menu.ownerId===ownerId))return rejected('Inactive section owner');
    const owner=this.#collections.get(ownerId);
    const tab=owner?.sections.find(t=>t.id===tabId);
    if(!tab)return rejected('Section unavailable');
    const id=tabId===owner.defaultSection?owner.id:owner.id+':TAB:'+encodeURIComponent(tabId);
    if(id===c.id)return rejected('Section already active');
    if(!this.#collections.has(id)){
      // Reject a provider descriptor that would recreate an ancestor context.
      let ancestor=owner;
      while(ancestor){
        if(JSON.stringify(ancestor.requestContext)===JSON.stringify(tab.requestContext))return rejected('Cyclic collection context');
        ancestor=this.#collections.get(ancestor.ownerId);
      }
      const child=this.#create(id,tab.requestContext,'child',owner.id);
      child.ownerId=owner.id;child.sectionId=tab.id;child.presentation=tab.presentation;
      if(owner.requestContext.kind==='channel'||owner.channelId){
        child.channelId=owner.channelId??owner.requestContext.channelId;
      }
    }
    if(route && owner.id==='CHANNEL:'+route.channelId)route.id=id;
    else if(id===owner.id)this.#selected.delete(owner.id);
    else this.#selected.set(owner.id,id);
    this.control.setViewKey(this.activeContainer??id);
    return this.control.navigationSettled();
  }

  async #loadComments(c,append=false) {
    const state=c.comments;
    if(!state||state.request)return rejected('Comments request unavailable');
    const result=await this.#load(state,append);
    if(!result.accepted)state.retryAppend=append;
    return result;
  }

  #closeComments(id = this.#watchContainer) {
    const state = this.#collections.get(id)?.comments;
    if (state) state.open = false;
  }

  // A navigation notification is distinct from a command-registry publication.
  async observeNavigation(next,previous){
    const scope=this.shortScope;
    for(const id of this.#channelRoutes.keys())if(!next.path.includes(id))this.#channelRoutes.delete(id);
    if(next.context!=='SHORT_VIEW')this.#shortModalSource=null;
    if(next.context==='WATCH'){
      if(this.#confirmedWatch&&!this.#pending){
        const watch=this.#collections.get(this.#confirmedWatch);
        if(watch)watch.parent=this.globalContainer;
      }
      this.#publish();
      return accepted;
    }
    if(next.context==='SHORT_VIEW'){this.#publish();return accepted;}
    const intent = this.#playIntent;
    const result = await this.ensureActive();
    if (result.accepted && scope && intent === this.#playIntent &&
        next.revision === this.control.navigationSnapshot().revision &&
        !['WATCH', 'SHORT_VIEW'].includes(previous?.context)) return this.startShorts();
    return result;
  }

  observeMedia(event){
    if (event.type === 'position' || event.type === 'playback-state') return;
    if (this.#step && this.#step.dispatch !== event.dispatch &&
        this.#step.play.sessionId !== event.active?.sessionId) this.#cancelStep();
    switch(event.type){
      case 'playlist-item': {
        const active=event.active,play=this.#playContext;
        const queue=this.#collections.get(play?.containerId);
        if(!active?.playlist||queue?.sequenceMode!=='native'||active.containerId!==queue.id||this.#operation)return;
        const context={playlistId:active.playlist.id,index:active.playlist.index};
        return this.#replacePlaybackItem(queue,{id:active.id,kind:'video',collectionContext:context},event,play);
      }
      case 'play-settled': {
        if (this.#step && this.#step.dispatch === event.dispatch) {
          const {play, item} = this.#step;
          if (event.result.accepted && this.#playContext === play) {
            const step=this.#step;
            this.#operation = null;
            if(step.queue.sequenceMode==='recommended')return this.#confirmRecommended(step,event);
            this.#reconcileSessions(event.active,event.suspended,{...play,contentId:item.contentId,sessionId:event.active.sessionId});
            this.#collectUnused();this.#publish();return accepted;
          }
          if (!event.result.retryable) this.#cancelStep();
          this.#publish();
          return;
        }
        return this.settlePlay(event.dispatch, event.result, event.active,event.suspended);
      }
      case 'sessions-changed': return this.#observeLifetime(event);
    }
  }

  ensureActive() {
    if (this.control.context !== 'WATCH') this.#closeComments();
    const c = this.#collections.get(this.activeContainer);
    if (this.shortScope && c?.loading && c.loadState === 'LOADING') return c.loading;
    if (c?.loadState === 'IDLE' && c.requestContext.kind !== 'search') return this.#load(c);
    this.#publish();
    return Promise.resolve(accepted);
  }

  replace(context, page, requestContext = {}) {
    if (context !== 'SEARCH') throw new Error('Only SEARCH may supply a result collection');
    // Validate the complete detached page before changing any live collection.
    const data=immutableData(page);
    const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
    const text=value=>typeof value==='string'&&value.trim().length>0;
    if(!record(data)||!Array.isArray(data.rows)||!Object.hasOwn(data,'continuation')||
       !(data.continuation===null||text(data.continuation)||(record(data.continuation)&&text(data.continuation.value)))||
       !Array.from(data.rows).every(row=>record(row)&&text(row.id)&&
         (row.kind===undefined||['video','short'].includes(row.kind))&&
         (row.channelId==null||text(row.channelId))&&
         (row.collectionContext==null||record(row.collectionContext))))
      throw Error('Invalid search page');
    // JSON-valued command parameters must be serializable (no cycles or BigInt).
    JSON.stringify(data);
    const id = 'SEARCH:' + ++this.#serial;
    const c = this.#create(id, { kind: 'search', ...requestContext },'source');
    this.#setRows(c, data.rows, false);
    c.continuation=data.continuation;
    c.loadState = 'READY';
    this.#search = id;
    this.#collectUnused();
    this.#publish();
  }

  async execute(action, value, command, dispatch) {
    const c = this.#collections.get(this.activeContainer);
    if (action === 'PLAY'||action==='PLAY_PLAYLIST') {
      const prepared = this.#deliveries.get(dispatch);
      if (!prepared || prepared.contentId !== value?.contentId || prepared.sourceId !== command?.group)
        return rejected('Unprepared PLAY');
      this.#deliveries.delete(dispatch);
      const collection=this.#collections.get(prepared.containerId);
      if(!collection)return rejected('Obsolete PLAY context');
      if(collection.loadState==='IDLE')void this.#load(collection).catch(error=>this.supervisor.report('FEED',error));
      return accepted;
    }
    if (action === 'EXPAND') return this.expand();
    if(c && action==='SELECT_SECTION')return this.#selectSection(c,value,command?.group);
    if (!c || command?.group !== c.id) return rejected('Inactive collection');
    if (action === 'OPEN_CHANNEL') {
      if (!c.channelOffers.has(value)) return rejected('Channel unavailable');
      return this.#openChannel(value);
    }
    if (['OPEN_COMMENTS','CLOSE_COMMENTS','LOAD_MORE_COMMENTS','RETRY_COMMENTS'].includes(action)) {
      const state = c.comments;
      if (!state || this.control.context !== 'WATCH' || c.id !== this.#watchContainer || this.#pending || this.#playContext?.kind !== 'video')
        return rejected('Comments unavailable');
      if (action === 'OPEN_COMMENTS' && !state.open) {
        state.open = true;
        this.#publish();
        return state.loadState === 'IDLE' ? this.#loadComments(c) : accepted;
      }
      if (!state.open) return rejected('Comments closed');
      if (action === 'CLOSE_COMMENTS') { state.open = false; this.#publish(); return accepted; }
      if (action === 'LOAD_MORE_COMMENTS' && state.loadState === 'READY') return this.#loadComments(c, true);
      if (action === 'RETRY_COMMENTS' && state.loadState === 'ERROR') return this.#loadComments(c, state.retryAppend);
      return rejected('Comments action unavailable');
    }
    if (action === 'LOAD_MORE') return this.#load(c, true);
    if (action === 'REFRESH' && c.requestContext.kind !== 'search'&&!(c.sequenceMode==='shorts'&&(this.#playContext?.containerId===c.id||this.#pending?.queue?.id===c.id))) {c.readCursors?.clear();return this.#load(c);}
    return rejected('Unknown FEED action');
  }

  #openChannel(channelId) {
    // A channel collection is cached by author ID; a route has its own return context.
    const id = 'CHANNEL:' + channelId;
    if(!this.#collections.has(id))this.#create(id,{kind:'channel',channelId},'cache');
    const fromWatch = this.control.context === 'WATCH';
    const fromShort = this.control.context === 'SHORT_VIEW';
    const routeId = id + ':' + ++this.#serial;
    const returnWatch=fromWatch?this.#confirmedWatch:null;
    const route={id,channelId};
    this.#channelRoutes.set(routeId, route);
    if (!this.control.push(routeId,{dismissModal:fromWatch||fromShort,viewKey:id,
      returnModal:returnWatch?()=>this.#confirmedWatch===returnWatch&&this.#playContext?.kind==='video'&&!this.#pending:null})) {
      this.#channelRoutes.delete(routeId);
      return rejected('Channel navigation unavailable');
    }
    return this.control.navigationSettled();
  }

  #preparePlay = (command, dispatch) => {
    const source = this.#collections.get(this.activeContainer);
    const value = command.recipients.find(recipient => recipient.target === 'FEED')?.parameters;
    if (!source || source.id !== command.group || !(command.action==='PLAY_PLAYLIST'?source.playlistOffers?.get(command.contentId)?.recipients[0].parameters.contentId===value?.contentId:source.entries.some(e => e.contentId === value?.contentId)))
      throw new Error('Inactive PLAY selection');
    // Capture the selected row before cancelling a provisional source.
    const row = value.playlist?{id:value.contentId,kind:'video',collectionContext:{playlistId:value.playlist.playlistId,index:value.playlist.index}}:source.items.find(item => item.id === value.contentId);
    if(value.playlist)this.#catalog.store(row,'video');
    const queue=this.#createPlaybackCollection(source,value,row);
    this.#playIntent++;
    this.#cancelStep();
    this.#closeComments();
    const fromWatch = source.requestContext.kind === 'watch';
    const operation = {type:'selection', dispatch, fromWatch, kind: value.kind, contentId:value.contentId,sourceId:source.id,queue };
    this.#operation = operation;
    const delivery = {contentId:value.contentId,sourceId:source.id,containerId:queue.id};
    this.#deliveries.set(dispatch,delivery);
    const playback = immutableData({contentId:row.id,kind:value.kind,...(value.playlist?{playlist:{id:value.playlist.playlistId,index:value.playlist.index}}:{})});

    this.#collectUnused();
    if (value.kind === 'short') {
      if(!this.#isShorts(source)&&this.control.context!=='SHORT_VIEW'){
        const returnWatch=fromWatch?this.#confirmedWatch:null;
        this.#shortModalSource=queue.id;
        this.control.openModal('SHORT_VIEW',{viewKey:source.id,returnModal:returnWatch?()=>this.#confirmedWatch===returnWatch:null});
      }
      if(this.control.context==='SHORT_VIEW')this.#shortModalSource=queue.id;
      this.#pending.launch = Object.freeze({...playback, containerId: queue.id, scope: this.shortScope});
      this.#publish();
      return;
    }
    this.control.openModal('WATCH');
    operation.launch=Object.freeze({...playback,containerId:queue.id,scope:this.control.navigationSnapshot().scope});
    this.#publish();
  };

  // Observe the confirmed MEDIA result of the independently dispatched PLAY.
  #reconcileSessions(active,suspended,confirmed=null){
    const known=[confirmed,this.#playContext,this.#savedPlayContext];
    const match=session=>session?known.find(c=>c?.sessionId===session.sessionId&&c.containerId===session.containerId&&c.contentId===session.id)??null:null;
    this.#playContext=match(active);this.#savedPlayContext=match(suspended);
  }

  settlePlay(dispatch, result, session, suspended) {
    const pending = this.#pending;
    if (!pending || pending.dispatch !== dispatch) { this.#publish(); return; }
    this.#takePending();
    if (result.accepted) {
      this.#reconcileSessions(session,suspended,{containerId:pending.queue.id,sourceId:pending.queue.id===pending.sourceId?pending.sourceId:pending.queue.parent,sessionId:session.sessionId,contentId:pending.contentId,kind:pending.kind});
      this.#collectUnused();
    } else {
      this.#collectUnused();
      if(this.control.context==='SHORT_VIEW'&&this.#playContext?.kind==='short')this.#shortModalSource=this.#playContext.containerId;
      if(pending.kind==='short' && this.control.context==='SHORT_VIEW' && this.#playContext?.kind!=='short')this.control.back();
      if (this.control.context === 'WATCH' && !(pending.fromWatch && this.#confirmedWatch && this.#playContext?.kind === 'video'))
        this.control.back();
    }
    this.#publish();
  }

  expand() {
    const c = this.#collections.get(this.#confirmedWatch);
    if (!c || this.#playContext?.kind !== 'video' || this.#pending || this.control.context==='SHORT_VIEW') return rejected('No matching video collection');
    c.parent = this.activeContainer;
    return this.control.openModal('WATCH') ? accepted : rejected('Already open');
  }

  #observeLifetime({active,suspended,cause,cancelledKind,closed,reason}) {
    const stopped=cause==='stopped';
    if(stopped||cause==='shorts-closed')this.#playIntent++;
    if(stopped){this.#cancelStep();this.#operation=null;}
    else if(cancelledKind&&this.#pending?.kind===cancelledKind)this.#takePending();
    // Preserve the existing restoration/cancellation and navigation policies.
    if(cause==='shorts-closed'&&closed&&active?.kind==='video')this.#takePending();
    this.#reconcileSessions(active,suspended);
    this.#collectUnused();
    if(stopped||cause==='video-ended')this.#closeComments();
    if(stopped){
      this.control.dismissModal('WATCH');
      this.control.dismissModal('SHORT_VIEW');
      this.#shortModalSource=null;
    }
    this.#publish();
    if(cause==='shorts-closed'&&reason==='explicit'&&this.control.context==='SHORT_VIEW')this.control.back();
  }

}
