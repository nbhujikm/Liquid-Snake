import { CommandOffers, accepted, navigationOffer, offer, rejected } from '../infrastructure/runtime.mjs';
import { MetadataCache } from './metadata.mjs';

function streamRequest(id, context) {
  return context ? Object.freeze({id, context}) : id;
}

const maxQueuePagesPerStep = 8;
const roots = ['HOME', 'SUBSCRIPTIONS', 'SHORTS'];
const browseLinks = roots.map(id => navigationOffer(id, 'SELECT_ROOT'));
const expandOffer=offer('PLAYER','EXPAND','FEED');

export class Feed {
  #collections = new Map();
  #catalog = new MetadataCache();
  #selected = new Map();
  #playContext = null;
  #savedPlayContext = null;
  #channelRoutes = new Map();
  #confirmedWatch = null;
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

  #create(id, requestContext, permanent = false, parent = null, retention = permanent ? 'cache' : 'session') {
    const c = { id, requestContext: Object.freeze({ ...requestContext }), permanent, parent, retention, ownerId:null,
      entries: [], items: [], sections: [], defaultSection: null, tabOffers: new Map(), channelOffers: new Map(), continuation: null, loadState: 'IDLE', request: null, error: null,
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
    return this.#operation?.type === 'selection' ? this.#operation : this.#operation?.provisional ?? null;
  }

  get #step() { return this.#operation?.type === 'adjacent' ? this.#operation : null; }

  #takePending() {
    const pending = this.#pending;
    if (this.#operation?.type === 'selection') this.#operation = null;
    else if (this.#operation?.type === 'direct') this.#operation.provisional = null;
    return pending;
  }

  get #watchContainer() {
    return (this.#step?.item?.kind === 'video' ? this.#step.library?.id : null) ?? this.#pending?.watch ?? this.#confirmedWatch;
  }

  get selectedLibrary() {
    return this.#step?.library?.id ?? this.#pending?.watch ?? this.#pending?.queue?.id ?? this.#playContext?.containerId ?? null;
  }

  get playContext() {return this.#playContext && {...this.#playContext};}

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
    return c ? { id: c.id, permanent: c.permanent, parent: c.parent,
      requestContext: { ...c.requestContext }, contentIds: c.items.map(e => e.id),
      continuation: c.continuation, loadState: c.loadState, error: c.error } : null;
  }

  items(id = this.activeContainer) {
    return (this.#collections.get(id)?.items ?? []).map(row => ({...this.#catalog.get(row.id),...row}));
  }

  shortsView() {
    const c=this.#collections.get(this.activeContainer);
    if (!c || (!this.#isShorts(c)&&this.control.context!=='SHORT_VIEW')) return null;
    const play=this.#playContext?.kind==='short'&&(this.#playContext.sourceId===c.id||this.#playContext.queueId===c.id) ? this.#playContext : null;
    const queue=play && this.#collections.get(play.queueId);
    const entries=queue?.entries ?? c.entries.filter(e=>e.recipients[0].parameters.kind==='short');
    const step = play && this.#step?.play === this.#playContext ? this.#step : null;
    const selected=(this.#pending?.shortContainer===c.id||this.#pending?.queue?.id===c.id) ? this.#pending.shortId : (step?.item?.contentId ?? play?.contentId);
    const index=entries.findIndex(e=>e.contentId===selected);
    const row=this.metadata(entries[index<0?0:index]?.contentId);
    return {id:row?.id??null,title:row?.title??'',channelName:row?.channelName??'',channelId:row?.channelId,
      index:index<0?0:index,count:entries.length,active:!!play,continuation:(queue??c).continuation!==null,
      selecting:!!step?.item,
      loading:c.loadState==='LOADING'||queue?.loadState==='LOADING'||step?.library?.loadState==='LOADING'||(this.#pending?.shortContainer===c.id||this.#pending?.queue?.id===c.id),
      error:c.error??queue?.error??this.#collections.get(step?.library?.id ?? play?.containerId)?.error??null};
  }

  async startShorts() {
    const c=this.#collections.get(this.activeContainer);
    if (!this.#isShorts(c) || !c.entries.length) return rejected('No Shorts available');
    const command=this.control.snapshot().commands.find(cmd=>cmd.group===c.id&&cmd.action==='PLAY');
    return command ? this.control.activate(command) : rejected('Short unavailable');
  }

  // A provider-driven video owns its recommendations, transition and history
  // in ONE collection. Ordered sources retain a sequence of row references.
  #createPlaybackCollection(source,value,row) {
    if(['recommended','native'].includes(row.sequenceMode)&&value.kind==='video'){
      const c=this.#itemLibrary({contentId:row.id,kind:'video',collectionContext:row.collectionContext??row.playbackContext},source.requestContext.kind==='watch'?source.parent:source.id);
      c.sequenceMode=row.sequenceMode;c.current=row;
      if(row.sequenceMode==='recommended'){
        c.history=[];c.forward=[];c.playback=null;
        if(source.sequenceMode==='recommended'&&source.id===this.#playContext?.containerId&&source.current?.id!==row.id)c.history=[...source.history,source.current].slice(-50);
      }
      this.#updateChannelOffers(c);
      return c;
    }
    if(row.sequenceMode==='shorts'&&value.kind==='short'&&!this.#isShorts(source)&&source.sequenceMode!=='shorts'){
      const c=this.#itemLibrary({contentId:row.id,kind:'short',collectionContext:row.collectionContext??row.playbackContext},source.id);
      c.queueKind='short';c.sequenceMode='shorts';c.readCursors=new Set();c.seed=row;
      this.#setRows(c,[row],false);
      return c;
    }
    const id='PLAY:QUEUE:'+ ++this.#serial;
    const queue=this.#create(id,source.requestContext,false,source.queueKind?source.parent:source.id);
    queue.queueKind=value.kind;
    queue.sequenceMode=row.sequenceMode??'ordered';
    queue.readCursors = new Set();
    queue.items=source.items.filter(row=>(row.kind??'video')===value.kind);
    queue.entries=source.entries.filter(entry=>entry.recipients[0].parameters.kind===value.kind).map(entry=>Object.freeze({...entry,group:id}));
    this.#updateChannelOffers(queue);
    queue.continuation=source.continuation;
    queue.loadState='READY';
    return queue;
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
    const queue = this.#collections.get(play?.queueId);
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
    if (step.library) {
      this.#dropCollection(step.library.id);
      this.#pruneMetadata();
    }
    if (step.request && step.queue.request === step.request) {
      step.request.abort();
      step.queue.request = null;
      step.queue.loadState = 'READY';
    }
  }

  async requestAdjacent(action, sessionId, dispatch) {
    const play = this.#playContext;
    const queue = this.#collections.get(play?.queueId);
    if (!queue || !['NEXT', 'PREVIOUS'].includes(action) || sessionId !== play.sessionId ||
        this.#operation) throw new Error('Очередь недоступна');
    if(queue.sequenceMode==='recommended')return this.#requestRecommended(queue,play,action,dispatch);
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
      step.launch = Object.freeze({contentId: row.id, kind: row.kind, streamRequest: streamRequest(row.id, row.playbackContext),
        queueId: queue.id, sessionId: play.sessionId, signal: step.lifetime.signal, scope: row.kind === 'short' ? this.shortScope : null});
      if(queue.sequenceMode!=='shorts'){
        const parent = this.#collections.get(this.#confirmedWatch)?.parent ?? play.sourceId;
        step.library = this.#itemLibrary(step.item, row.kind === 'short' ? queue.id : parent, queue.requestContext);
        void this.#load(step.library).catch(error => this.supervisor.report('FEED', error));
      }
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
    step.item={contentId:row.id,kind:'video',collectionContext:row.collectionContext??row.playbackContext};
    step.launch=Object.freeze({contentId:row.id,kind:'video',streamRequest:streamRequest(row.id,row.playbackContext),queueId:queue.id,sessionId:play.sessionId,signal:step.lifetime.signal,scope:null});
    this.#playIntent++;this.#operation=step;this.#publish();return step.launch;
  }

  #confirmRecommended(step,sessionId){
    const {queue,row,action,fromHistory,play}=step;
    if(action==='PREVIOUS'){
      if(fromHistory)queue.history.pop();
      queue.forward.push(queue.current);
    }else{
      if(fromHistory)queue.forward.pop();else queue.forward=[];
      queue.history.push(queue.current);
    }
    queue.history=queue.history.slice(-50);queue.forward=queue.forward.slice(-50);
    return this.#replacePlaybackItem(queue,row,sessionId,play);
  }

  #replacePlaybackItem(queue,row,sessionId,play){
    queue.request?.abort();queue.request=null;queue.loading=null;
    this.#closeComments(queue.id);
    if(queue.comments){this.#dropCollection(queue.comments.id);queue.comments=null;}
    queue.current=row;
    if(queue.sequenceMode==='recommended')queue.playback=null;
    queue.requestContext=Object.freeze({kind:'watch',contentId:row.id,...(row.collectionContext??row.playbackContext?{providerContext:row.collectionContext??row.playbackContext}:{})});
    queue.items=[];queue.entries=[];queue.continuation=null;queue.error=null;queue.loadState='IDLE';
    this.#catalog.store(row,'video');
    this.#playContext={...play,sessionId,contentId:row.id};
    this.#confirmedWatch=queue.id;
    this.#updateChannelOffers(queue);this.#collectUnused();this.#publish();
    void this.#load(queue).catch(error=>this.supervisor.report('FEED',error));
    return accepted;
  }

  // Browsing provenance (parent/sourceId) is not ownership. Cached roots
  // survive browsing; source collections survive while selected or pinned.
  // Session resources survive only while a confirmed or provisional context owns them.
  #collectUnused() {
    const retained=new Set([this.#search]);
    const keep=(context)=>{
      if(!context)return;
      retained.add(context.queueId);
      retained.add(context.containerId);
      if(this.#collections.get(context.sourceId)?.retention==='source')retained.add(context.sourceId);
    };
    keep(this.#playContext);keep(this.#savedPlayContext);
    const pending=this.#pending;
    if(pending)keep({queueId:pending.queue?.id,containerId:pending.watch,sourceId:pending.sourceId});
    const step=this.#step;
    if(step)keep({queueId:step.queue.id,containerId:step.library?.id});
    for(const c of [...this.#collections.values()]){
      if((c.retention==='session'||c.retention==='source')&&!retained.has(c.id))this.#dropCollection(c.id);
    }
    this.#pruneMetadata();
  }

  #itemLibrary(item, parent, sourceContext) {
    const video = item.kind === 'video';
    return this.#create((video ? 'WATCH:' : 'SHORT_LIBRARY:') + item.contentId + ':' + ++this.#serial, {
      kind: video ? 'watch' : 'short_library', contentId: item.contentId,
      ...(sourceContext ? {sourceContext} : {}),
      ...(item.collectionContext ? {providerContext: item.collectionContext} : {})
    }, false, parent);
  }

  #confirmItem(queueId, sourceId, item, sessionId, library = null) {
    this.#closeComments(this.#confirmedWatch);
    this.#playContext = {queueId, sourceId, sessionId, contentId: item.contentId, kind: item.kind, containerId: null};
    if (item.kind==='video') {
      const previous=this.#collections.get(this.#confirmedWatch);
      const watch = library ?? this.#itemLibrary(item, previous?.parent ?? sourceId);
      this.#confirmedWatch=watch.id;
      this.#playContext.containerId=watch.id;
      this.#updateChannelOffers(watch);
      this.#collectUnused();
      this.#publish();
      return library ? accepted : this.#load(watch);
    }
    this.#playContext.containerId = library?.id ?? queueId;
    this.#collectUnused();
    this.#publish();
    return accepted;
  }

  comments(id = this.activeContainer) {
    const state = this.#collections.get(id)?.comments;
    if (!state) return null;
    return { count: state.count, preview: state.preview && {...state.preview},
      open: state.open, rows: state.items.map(row => ({...row})),
      continuation: state.continuation, loadState: state.loadState, error: state.error };
  }

  snapshot() {
    return { activeContainer: this.activeContainer, globalContainer:this.globalContainer, playContext:this.playContext, watchContainer: this.#watchContainer, selectedLibrary: this.selectedLibrary,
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
      activeSection: channelMenu?.activeSection ?? info?.defaultSection,
      items: this.items(c.id).filter(row => !['video','short'].includes(row.kind))};

  }

  async init() {
    for (const id of roots) {
      if (!this.#collections.has(id)) this.#create(id, {kind: id.toLowerCase()}, true);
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
    this.#confirmedWatch = this.#search = null;
    this.#publish();
  }

  #publish() {
    this.control.batch(() => {
      this.#publishQueueAvailability();
      this.commandOffers.publish(this.#offers);
    });
  }

  #offers = (context, {atRoot}) => {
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
      if(c.requestContext.kind!=='search' && c.loadState!=='LOADING'){
        if(!this.#isShorts(c)&&c.continuation!==null)commands.push(c.more);
        commands.push(c.refresh);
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
    if (atRoot) commands.push(...browseLinks.filter(link => link.action !== context && this.#collections.has(link.action)));
    return commands;
  };

  #setRows(c, rows, append) {
    const entries = append ? [...c.entries] : [];
    const items = append ? [...c.items] : [];
    const seen = new Set(items.map(e => e.id));
    for (const row of rows) {
      const kind=row.kind??c.queueKind??(c.requestContext.kind==='comments'?'comment':this.#isShorts(c)?'short':'video');
      if(c.queueKind && kind!==c.queueKind)continue;
      const item=this.#catalog.store(row,kind);
      if (!seen.has(row.id)) {
        items.push(Object.freeze(item));
        if (kind === 'video' || kind === 'short') entries.push(Object.freeze({ group: c.id, action: 'PLAY', contentId: row.id, prepare: this.#preparePlay, resultTarget: 'MEDIA',
          recipients: Object.freeze([
            Object.freeze({ target: 'FEED', parameters: Object.freeze({ contentId: row.id, kind,
              collectionContext: row.collectionContext ?? null }) }),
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
    this.#catalog.retain(retained);
  }

  #updateChannelOffers(c) {
    const ids = new Set([...c.entries.map(e => this.#catalog.get(e.contentId)?.channelId),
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
      const response = await this.net.request('FEED', append ? 'continuation' : 'collection',
        { context: c.requestContext, ...(append ? { continuation: c.continuation } : {}) }, request.signal);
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
        if (!c.comments && data.requestContext && data.count > 0) {
          const child=this.#create(c.id+':COMMENTS',data.requestContext,false,c.id,'child');
          child.ownerId=c.id;
          child.count=data.count;child.preview=data.preview;child.open=false;
          child.show=offer(c.id,'OPEN_COMMENTS','FEED');child.close=offer(c.id,'CLOSE_COMMENTS','FEED');
          child.more=offer(c.id,'LOAD_MORE_COMMENTS','FEED');child.retry=offer(c.id,'RETRY_COMMENTS','FEED');
          c.comments=child;
        } else if (c.comments) {
          c.comments.count = data.count;
          c.comments.preview = data.preview;
        }
      }
      if (append && c.queueKind) c.readCursors.add(JSON.stringify(c.continuation));
      c.continuation = response.continuation ?? null;
      if (c.queueKind && c.continuation !== null && c.readCursors.has(JSON.stringify(c.continuation))) {
        const error = new Error('Источник повторил продолжение очереди');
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
      return {id:tab.id,label:tab.label,requestContext:Object.freeze({...tab.requestContext}),presentation:tab.presentation??null};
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
        action:c.requestContext.kind==='channel'?'SELECT_CHANNEL_TAB':'SELECT_SECTION',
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
      const child=this.#create(id,tab.requestContext,false,owner.id,'child');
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
        if(!active?.playlist||queue?.sequenceMode!=='native'||active.queueId!==queue.id||this.#operation)return;
        const context={playlistId:active.playlist.id,index:active.playlist.index};
        return this.#replacePlaybackItem(queue,{id:active.id,kind:'video',sequenceMode:'native',playbackContext:context,collectionContext:context},active.sessionId,play);
      }
      case 'play-settled': {
        if (this.#operation?.type === 'direct' && this.#operation.dispatch === event.dispatch) {
          const operation = this.#operation;
          this.#operation = operation.provisional;
          if (event.result.accepted) return this.#confirmDirect(event);
          return this.settlePlay(event.dispatch, event.result, event.active);
        }
        if (this.#step && this.#step.dispatch === event.dispatch) {
          const {play, item, library} = this.#step;
          if (event.result.accepted && this.#playContext === play) {
            const step=this.#step;
            this.#operation = null;
            if(step.queue.sequenceMode==='recommended')return this.#confirmRecommended(step,event.active.sessionId);
            return this.#confirmItem(play.queueId, play.sourceId, item, event.active.sessionId, library);
          }
          if (!event.result.retryable) this.#cancelStep();
          this.#publish();
          return;
        }
        return this.settlePlay(event.dispatch, event.result, event.active);
      }
      case 'direct-starting':
        this.#playIntent++;
        this.#cancelStep();
        // Preserve ownership of provisional resources while replacing the launch.
        const pending = this.#pending;
        this.#operation = {type:'direct', dispatch:event.dispatch, provisional:pending ? {...pending,dispatch:event.dispatch} : null};
        this.#publish();
        return;
      case 'shorts-closed':
        this.#playIntent++;
        this.onShortsClosed(event);
        if(event.reason==='explicit'&&this.control.context==='SHORT_VIEW')this.control.back();
        return;
      case 'stopped':
        this.#playIntent++;
        return this.onMediaStopped();
      case 'video-ended':return this.onVideoEnded(event);
      case 'suspended-ended':{
        this.#savedPlayContext=null;this.#confirmedWatch=null;
        this.#collectUnused();this.#publish();
      }
    }
  }

  #confirmDirect({active, suspended, dispatch}) {
    if(this.#pending?.dispatch===dispatch)this.#takePending();
    const saved = this.#savedPlayContext;
    this.#savedPlayContext = suspended
      ? (this.#playContext?.kind === 'video' ? this.#playContext : saved)
      : null;
    const item = {contentId: active.id, kind: active.kind};
    const source = this.#collections.get(active.queueId);
    const queue = source?.queueKind === active.kind ? source : null;
    const loading = this.#confirmItem(queue?.id ?? null, queue?.parent ?? this.globalContainer, item, active.sessionId);
    if (active.kind === 'video') this.control.dismissModal('SHORT_VIEW');
    return loading;
  }

  ensureActive() {
    if (this.control.context !== 'WATCH') this.#closeComments();
    const c = this.#collections.get(this.activeContainer);
    if (this.shortScope && c?.loading && c.loadState === 'LOADING') return c.loading;
    if (c?.loadState === 'IDLE' && c.requestContext.kind !== 'search') return this.#load(c);
    this.#publish();
    return Promise.resolve(accepted);
  }

  replace(context, rows, requestContext = {}) {
    if (context !== 'SEARCH') throw new Error('Only SEARCH may supply a result collection');
    const id = 'SEARCH:' + ++this.#serial;
    const c = this.#create(id, { kind: 'search', ...requestContext },false,null,'source');
    this.#search = id;
    this.#collectUnused();
    this.#setRows(c, rows, false);
    c.loadState = 'READY';
    this.#publish();
  }

  async execute(action, value, command, dispatch) {
    const c = this.#collections.get(this.activeContainer);
    if (action === 'PLAY'||action==='PLAY_PLAYLIST') {
      const prepared = this.#deliveries.get(dispatch);
      if (!prepared || prepared.contentId !== value?.contentId || prepared.sourceId !== command?.group)
        return rejected('Unprepared PLAY');
      this.#deliveries.delete(dispatch);
      if (!this.#collections.has(prepared.queueId)) return rejected('Obsolete PLAY context');
      if (!prepared.watchId) {
        const queue=this.#collections.get(prepared.queueId);
        if(queue?.sequenceMode==='shorts'&&queue.seed&&queue.loadState==='IDLE')void this.#load(queue).catch(error=>this.supervisor.report('FEED',error));
        return accepted;
      }
      const watch = this.#collections.get(prepared.watchId);
      if (!watch) return rejected('Obsolete WATCH context');
      // FEED acknowledges the launch. Recommendations have their own load state and retry.
      void this.#load(watch).catch(error => this.supervisor.report('FEED', error));
      return accepted;
    }
    if (action === 'EXPAND') return this.expand();
    if(c && (action==='SELECT_CHANNEL_TAB'||action==='SELECT_SECTION'))return this.#selectSection(c,value,command?.group);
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
    if (action === 'REFRESH' && c.requestContext.kind !== 'search') return this.#load(c);
    return rejected('Unknown FEED action');
  }

  #openChannel(channelId) {
    // A channel collection is cached by author ID; a route has its own return context.
    const id = 'CHANNEL:' + channelId;
    if(!this.#collections.has(id))this.#create(id,{kind:'channel',channelId},false,null,'cache');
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
    const row = value.playlist?{id:value.contentId,kind:'video',sequenceMode:'native',playbackContext:{playlistId:value.playlist.playlistId,index:value.playlist.index},collectionContext:{playlistId:value.playlist.playlistId,index:value.playlist.index}}:source.items.find(item => item.id === value.contentId);
    if(value.playlist)this.#catalog.store(row,'video');
    const queue=this.#createPlaybackCollection(source,value,row);
    this.#playIntent++;
    this.#cancelStep();
    this.#closeComments();
    const fromWatch = source.requestContext.kind === 'watch';
    const operation = {type:'selection', dispatch, fromWatch, kind: value.kind, contentId:value.contentId,sourceId:source.id,queue };
    this.#operation = operation;
    const delivery = {contentId:value.contentId,sourceId:source.id,queueId:queue.id,watchId:null};
    this.#deliveries.set(dispatch,delivery);
    const playback = {contentId: row.id, kind: value.kind, streamRequest: streamRequest(row.id, row.playbackContext),...(value.playlist?{playlist:{id:value.playlist.playlistId,index:value.playlist.index}}:{})};

    this.#collectUnused();
    if (value.kind === 'short') {
      this.#pending.shortContainer=source.id;
      this.#pending.shortId=value.contentId;
      if(!this.#isShorts(source)&&this.control.context!=='SHORT_VIEW'){
        const returnWatch=fromWatch?this.#confirmedWatch:null;
        this.#shortModalSource=queue.id;
        this.control.openModal('SHORT_VIEW',{viewKey:source.id,returnModal:returnWatch?()=>this.#confirmedWatch===returnWatch:null});
      }
      if(this.control.context==='SHORT_VIEW')this.#shortModalSource=queue.id;
      this.#pending.launch = Object.freeze({...playback, queueId: queue.id, scope: this.shortScope});
      this.#publish();
      return;
    }
    this.#pending.launch = Object.freeze({...playback, queueId: queue.id, scope: null});
    const watch = ['recommended','native'].includes(queue.sequenceMode)?queue:this.#itemLibrary({contentId:value.contentId,kind:'video',collectionContext:value.collectionContext},fromWatch?source.parent:source.id);
    const id=watch.id;
    this.#updateChannelOffers(watch);
    operation.watch = id;
    delivery.watchId = id;
    this.control.openModal('WATCH');
    this.#publish();
  };

  // Observe the confirmed MEDIA result of the independently dispatched PLAY.
  settlePlay(dispatch, result, session) {
    const pending = this.#pending;
    if (!pending || pending.dispatch !== dispatch) { this.#publish(); return; }
    this.#takePending();
    if (result.accepted) {
      const old=this.#playContext;
      if(pending.kind==='short'&&old?.kind==='video')this.#savedPlayContext=old;
      if(pending.kind==='video')this.#savedPlayContext=null;
      this.#playContext={queueId:pending.queue.id,sourceId:pending.queue.parent,sessionId:session.sessionId,
        contentId:pending.contentId,kind:pending.kind,containerId:pending.watch??pending.queue.id};
      this.#collectUnused();
      if (pending.kind === 'video') this.#confirmedWatch = pending.watch;
    } else {
      this.#collectUnused();
      if(this.control.context==='SHORT_VIEW'&&this.#playContext?.kind==='short')this.#shortModalSource=this.#playContext.queueId;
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

  onShortsClosed({closed,restored,cancelled}) {
    if(cancelled&&this.#pending?.kind==='short'){this.#takePending();this.#collectUnused();}
    if(closed){
      if(restored)this.onMediaRestored();
      else{
        this.#playContext=null;
        this.#collectUnused();
      }
    }
    this.#publish();
  }

  onVideoEnded({ended,cancelled}){
    // Only the ended ordinary session is removed. A new short PLAY may
    // already have opened its own view and must not be cancelled with it.
    const old=this.#playContext;
    if(old?.kind==='video'&&(!ended||old.queueId===ended.queueId)){
      this.#playContext=null;
      this.#collectUnused();
    }
    if(cancelled&&this.#pending?.kind==='video'){this.#takePending();this.#collectUnused();}
    this.#closeComments();
    this.#confirmedWatch=null;
    this.#publish();
  }

  onMediaStopped() {
    this.#playContext=this.#savedPlayContext=null;
    this.#cancelStep();
    this.#operation=null;
    this.#collectUnused();
    this.#closeComments();
    this.#confirmedWatch=null;
    this.control.dismissModal('WATCH');
    this.control.dismissModal('SHORT_VIEW');
    this.#shortModalSource=null;
    this.#publish();
  }

  onMediaRestored() {
    this.#playContext=this.#savedPlayContext;this.#savedPlayContext=null;
    this.#takePending();this.#collectUnused();
    this.#publish();
  }
}
