import { accepted, offer, rejected } from '../infrastructure/runtime.mjs';

const commands = Object.fromEntries(['PAUSE', 'RESUME', 'SEEK', 'STOP', 'RESTORE', 'NEXT', 'PREVIOUS']
  .map(action => [action, offer('PLAYER', action, 'MEDIA')]));

export class Media {
  #request;
  #requestKind=null;
  #requestScope=null;
  #serial=0;
  #savedStream=null;
  #offerSession=null;
  #sessionOffers={};
  #session = null;
  #saved = null;
  #queue = null;
  #savedQueue = null;
  #stepping = null;
  #loading=false;
  #cache = new Map();
  #visible = true;
  #nav=null;
  #sessionListeners=new Map();

  constructor(net,storage,publish,{prepareQueue=()=>null,continueQueue=async()=>null,report=()=>{},batch=fn=>fn()}={}) {
    this.net = net;
    this.storage = storage;
    this.publish = publish;
    this.prepareQueue=prepareQueue;this.continueQueue=continueQueue;this.report=report;this.batch=batch;
  }

  init() {
    this.#saved = null;
    this.#savedQueue=null;
    const config = {background:true,pip:true,...(this.storage.load('MEDIA')??{})};
    this.applyConfig(config);
    this.#update();
  }

  validateConfig(config) {return typeof config?.background==='boolean'&&typeof config?.pip==='boolean';}
  applyConfig(config) {
    if (!this.validateConfig(config)) throw new Error('Некорректная настройка MEDIA');
    this.config = Object.freeze({background:config.background,pip:config.pip});
    this.#enforceNavigation();
  }

  subscribeSession(listener, reportError = error => this.report('MEDIA', error)) {
    this.#sessionListeners.set(listener, reportError);
    return ()=>this.#sessionListeners.delete(listener);
  }

  #emit(type,data={}){
    const event=Object.freeze({type,...data,active:this.session,suspended:this.#saved&&{...this.#saved}});
    for (const [listener, reportError] of this.#sessionListeners) {
      try { Promise.resolve(listener(event)).catch(reportError); }
      catch (error) { reportError(error); }
    }
  }

  observeNavigation(next){
    this.#nav=next;
    this.batch(()=>{
      this.leaveShorts(next.scope,false,'navigation');
      this.#enforceNavigation();
    });
  }

  #enforceNavigation(){
    if(!this.config||this.config.pip||!this.#nav||this.#nav.context==='WATCH')return;
    if(this.#session?.kind==='video'||this.#requestKind==='video'){
      this.batch(()=>{
        const ended=this.#session?.kind==='video'?this.session:null;
        const cancelled=this.#requestKind==='video';
        if(cancelled){this.#request?.abort();this.#request=undefined;this.#requestKind=this.#requestScope=null;this.#loading=false;}
        if(ended){this.#session=null;this.#queue=null;this.#cache.clear();}
        this.#stepping=null;
        this.#emit('video-ended',{ended,cancelled});
        this.#update();
      });
    } else if(this.#saved){
      this.#saved=this.#savedQueue=this.#savedStream=null;
      this.#emit('suspended-ended');
      this.#update();
    }
  }

  get session() { return this.#session && { ...this.#session }; }

  get queue() {
    return this.#queue && {...this.#queue,items:this.#queue.items.map(item=>({...item}))};
  }

  async play(id, kind = 'video', restore = null, playbackContext = null, queue = null, step = null, scope = null) {
    const dispatch = Object.freeze({});
    try {
      const result = await this.#start(id, kind, restore, playbackContext, queue, step, scope,
        () => this.#emit('direct-play', {dispatch, queue}),
        () => this.#emit('direct-starting', {dispatch}));
      if (!result.accepted) this.#emit('play-settled', {dispatch, result});
      return result;
    } catch (error) {
      this.#emit('play-settled', {dispatch, result: rejected(error.message)});
      throw error;
    }
  }

  async #start(id, kind, restore, playbackContext, queue, step, scope, onCommit, onStarting) {
    if(kind==='short' && !scope)return rejected('Shorts requires a viewing context');
    if(kind==='video'&&!this.config.pip&&this.#nav?.context!=='WATCH')return rejected('Video requires WATCH when PiP is disabled');
    onStarting?.();
    if(step===null)this.#stepping=null;
    this.#request?.abort();
    const request = new AbortController();
    this.#request = request;
    this.#requestKind=kind;this.#requestScope=scope;
    this.#loading=true;this.#update();
    try {
      const stream = this.#cache.get(id) ?? await this.net.request('MEDIA', 'stream', playbackContext ? { id, context: playbackContext } : id, request.signal);
      if (request !== this.#request) return rejected('Запуск заменён');
      if (kind === 'short' && this.#session?.kind === 'video') {
        this.#saved = this.session;this.#savedQueue=this.#queue;this.#savedStream=this.#cache.get(this.#session.id);
      }
      if (restore || kind === 'video') {this.#saved = null;this.#savedQueue=null;this.#savedStream=null;}
      this.#queue=queue;
      this.#cache.clear();
      this.#cache.set(id, stream);
      this.#session = restore ?? { id, kind, sessionId:'MEDIA:'+ ++this.#serial,queueId:queue?.id??null,scope:kind==='short'?scope:null, duration: stream.duration, position: 0,
        state: 'PLAYING' };
      if (!this.#visible && (!this.config.background||kind==='short')) this.#session.state = 'PAUSED';
      this.batch(() => { onCommit(); this.#update(); });
      return accepted;
    } catch (error) {
      if (request.signal.aborted) return rejected('Запуск заменён');
      throw error;
    } finally {
      if(this.#request===request){this.#loading=false;this.#requestKind=this.#requestScope=null;this.#update();}
    }
  }

  #update() {
    const session = this.#session;
    const actions = [];
    if (session) {
      actions.push(session.state === 'PLAYING' ? 'PAUSE' : 'RESUME', 'SEEK', 'STOP');
    }
    if (this.#saved) actions.push('RESTORE');
    if(session&&this.#queue&&!this.#stepping&&!this.#loading){
      const index=this.#queue.items.findIndex(item=>item.contentId===session.id);
      if(index>0)actions.push('PREVIOUS');
      if(index>=0&&(index+1<this.#queue.items.length||this.#queue.hasContinuation))actions.push('NEXT');
    }
    const identity=session?.sessionId??null;
    if(identity!==this.#offerSession){this.#offerSession=identity;this.#sessionOffers={};}
    this.publish('MEDIA',actions.map(action=>this.#sessionOffers[action]??=Object.freeze({...commands[action], binding: identity})));
  }

  async #step(direction) {
    if(!this.#session||!this.#queue||this.#stepping||this.#loading)return rejected('Очередь недоступна');
    const original=this.#queue,token={};
    const index=original.items.findIndex(item=>item.contentId===this.#session.id);
    const target=index+direction;
    if(index<0||target<0)return rejected('Начало очереди');
    this.#stepping=token;this.#update();
    try {
      let queue=original;
      // Each continuation is bounded and must make progress.
      if(target>=queue.items.length&&direction===1&&queue.hasContinuation){
        const extended=await this.continueQueue(queue.id);
        if(this.#stepping!==token||this.#queue!==original)return rejected('Очередь заменена');
        if(!extended)return rejected('Не удалось продолжить очередь');
        queue=extended;this.#queue=queue;
      }
      const item=queue.items[target];
      if(!item)return rejected('Конец очереди');
      return await this.#start(item.contentId, item.kind, null, item.playbackContext, queue, token,
        this.#session.scope, () => this.#emit('queue-item', {queue, item}));
    } finally {
      if(this.#stepping===token){this.#stepping=null;this.#update();}
    }
  }

  // A Shorts session is bound to its viewing scope. Ordinary video is not.
  // Closing a scope cancels pending stream/continuation work, and restores
  // a suspended video without a new network request.
  leaveShorts(scope=null,force=false,reason='explicit') {
    const pending=this.#requestKind==='short' && (force||this.#requestScope!==scope);
    const active=this.#session?.kind==='short' && (force||this.#session.scope!==scope);
    if(!pending&&!active)return {closed:false,restored:false,cancelled:false};
    this.#request?.abort();this.#request=undefined;
    this.#requestKind=this.#requestScope=null;this.#loading=false;this.#stepping=null;
    if(active){
      const saved=this.#saved;
      this.#session=saved;this.#queue=this.#savedQueue;
      this.#cache.clear();
      if(saved&&this.#savedStream)this.#cache.set(saved.id,this.#savedStream);
      this.#saved=this.#savedQueue=this.#savedStream=null;
      if(this.#session&&!this.#visible&&!this.config.background)this.#session.state='PAUSED';
    }
    const result={closed:active,restored:active&&!!this.#session,cancelled:pending,reason};
    this.batch(()=>{this.#emit('shorts-closed',result);this.#update();});
    return result;
  }

  async #executePlay(value,command,dispatch){
    let queue=null,result;
    try{
      queue=this.prepareQueue(command.group,value,dispatch);
      result = queue
        ? await this.#start(value.contentId, value.kind, null, value.playbackContext, queue, null,
            value.kind === 'short' ? this.#nav?.scope : null,
            () => this.#emit('play-settled', {dispatch, result: accepted, queue}))
        : rejected('Obsolete PLAY context');
    }catch(error){this.report('MEDIA',error);result=rejected(error.message);}
    if (!result.accepted) this.#emit('play-settled', {dispatch, result, queue});
    return result;
  }

  execute(action,value,command,dispatch) {
    if(action==='PLAY')return this.#executePlay(value,command,dispatch);
    const session = this.#session;
    if (command && (!session || command.binding !== session.sessionId)) return rejected('Obsolete media session');
    if (action === 'RESTORE' && this.#saved) {this.leaveShorts(null,true,'explicit');return accepted;}
    if(action==='STOP'&&session?.kind==='short'){this.leaveShorts(null,true,'explicit');return accepted;}
    if(action==='NEXT'||action==='PREVIOUS')return this.#step(action==='NEXT'?1:-1);
    if (!session) return rejected('Нет активной сессии');
    switch (action) {
      case 'PAUSE':
        if (session.state !== 'PLAYING') return rejected('Уже на паузе');
        session.state = 'PAUSED';
        break;
      case 'RESUME':
        if (session.state !== 'PAUSED') return rejected('Уже воспроизводится');
        session.state = 'PLAYING';
        break;
      case 'SEEK':
        if (!Number.isFinite(value) || value < 0 || value > session.duration) return rejected('Некорректная позиция');
        session.position = value;
        break;
      case 'STOP':
        this.dispose();
        break;
      default: return rejected('Неизвестная команда');
    }
    this.#update();
    return accepted;
  }

  lifecycle(visible) {
    this.#visible = visible;
    if (!visible && (!this.config.background||this.#session?.kind==='short') && this.#session?.state === 'PLAYING') this.execute('PAUSE');
  }

  dispose() {
    this.#request?.abort();
    this.#request = undefined;
    this.#requestKind=this.#requestScope=null;this.#savedStream=null;
    this.#session = null;
    this.#saved = null;
    this.#queue=this.#savedQueue=this.#stepping=null;this.#loading=false;
    this.#cache.clear();
    this.batch(()=>{this.#emit('stopped');this.#update();});
  }
}
