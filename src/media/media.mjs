import { CommandOffers, accepted, offer, rejected } from '../infrastructure/runtime.mjs';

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
  #availability = null;
  #retry = null;
  #session = null;
  #saved = null;
  #cache = new Map();
  #visible = true;
  #nav=null;
  #sessionListeners=new Map();

  commandOffers = new CommandOffers();
  #unsubscribeNavigation;
  #unsubscribeQueue;

  connect(registry) {
    this.net = registry.get('NET');
    this.storage = registry.get('PERSISTENT_STORAGE');
    this.control = registry.get('CONTROL');
    const feed = registry.get('FEED');
    this.readLaunch = feed.readLaunch.bind(feed);
    this.requestAdjacent = feed.requestAdjacent.bind(feed);
    this.supervisor = registry.get('SUPERVISOR');
    this.#unsubscribeNavigation = this.control.subscribeNavigation(this.observeNavigation.bind(this), 'MEDIA');
    this.#unsubscribeQueue = feed.subscribeQueueAvailability(this.observeQueueAvailability.bind(this),
      error => this.supervisor.report('MEDIA', error));
    this.observeNavigation(this.control.navigationSnapshot());
  }

  disconnect() {
    this.#unsubscribeNavigation?.();
    this.#unsubscribeQueue?.();
  }

  init() {
    this.#saved = null;
    const defaults = {background: true, pip: true};
    let config = defaults;
    try {
      const saved = this.storage.load('MEDIA');
      if (saved !== null && saved !== undefined) {
        const merged = {...defaults, ...saved};
        if (typeof saved !== 'object' || Array.isArray(saved) || !this.validateConfig(merged))
          throw new Error('Некорректные сохранённые настройки MEDIA');
        config = merged;
      }
    } catch (error) {
      this.supervisor.record('MEDIA', error, {operation: 'load-config'});
    }
    this.applyConfig(config);
  }

  validateConfig(config) {return typeof config?.background==='boolean'&&typeof config?.pip==='boolean';}
  applyConfig(config) {
    if (!this.validateConfig(config)) throw new Error('Некорректная настройка MEDIA');
    this.config = Object.freeze({background:config.background,pip:config.pip});
    this.#enforceNavigation();
    this.#applyVisibility();
  }

  subscribeSession(listener, reportError = error => this.supervisor.report('MEDIA', error)) {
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
    this.control.batch(()=>{
      this.leaveShorts(next.scope,false,'navigation');
      this.#enforceNavigation();
    });
  }

  #enforceNavigation(){
    if(!this.config||this.config.pip||!this.#nav||this.#nav.context==='WATCH')return;
    if(this.#session?.kind==='video'||this.#requestKind==='video'){
      this.control.batch(()=>{
        const ended=this.#session?.kind==='video'?this.session:null;
        const cancelled=this.#requestKind==='video';
        if(cancelled){this.#request?.abort();this.#request=undefined;this.#requestKind=this.#requestScope=null;}
        if(ended){this.#session=null;this.#cache.clear();}
        this.#emit('video-ended',{ended,cancelled});
        this.#update();
      });
    } else if(this.#saved){
      this.#saved=this.#savedStream=null;
      this.#emit('suspended-ended');
      this.#update();
    }
  }

  get session() { return this.#session && { ...this.#session }; }

  async play(id, kind = 'video', restore = null, playbackContext = null, source = null, _step = null, scope = null) {
    const dispatch = Object.freeze({});
    try {
      const launch = {contentId: id, kind, streamRequest: playbackContext ? {id, context: playbackContext} : id, queueId: source?.id ?? null, scope};
      const result = await this.#start(launch, () => this.#emit('direct-play', {dispatch}), {
        restore, onStarting: () => this.#emit('direct-starting', {dispatch})
      });
      if (!result.accepted) this.#emit('play-settled', {dispatch, result});
      return result;
    } catch (error) {
      this.#emit('play-settled', {dispatch, result: rejected(error.message)});
      throw error;
    }
  }

  async #start(launch, onCommit, {restore, onStarting, isCurrent} = {}) {
    const {contentId: id, kind, streamRequest, queueId, scope} = launch;
    if(kind==='short' && !scope)return rejected('Shorts requires a viewing context');
    if(kind==='video'&&!this.config.pip&&this.#nav?.context!=='WATCH')return rejected('Video requires WATCH when PiP is disabled');
    onStarting?.();
    this.#request?.abort();
    const request = new AbortController();
    this.#request = request;
    this.#requestKind=kind;this.#requestScope=scope;
    try {
      let stream = this.#cache.get(id);
      if (!stream) {
        try {
          stream = await this.net.request('MEDIA', 'stream', streamRequest, request.signal);
        } catch (error) {
          if (request.signal.aborted || (isCurrent && !isCurrent())) return rejected('Запуск заменён');
          this.supervisor.record('MEDIA', error, {operation: 'stream', contentId: id});
          return {...rejected(error.message), retryable: true};
        }
      }
      if (request !== this.#request || (isCurrent && !isCurrent())) return rejected('Запуск заменён');
      if (kind === 'short' && this.#session?.kind === 'video') {
        this.#saved = this.session;this.#savedStream=this.#cache.get(this.#session.id);
      }
      if (restore || kind === 'video') {this.#saved = null;this.#savedStream=null;}
      this.#cache.clear();
      this.#cache.set(id, stream);
      this.#session = restore ?? { id, kind, sessionId:'MEDIA:'+ ++this.#serial,queueId,scope:kind==='short'?scope:null, duration: stream.duration, position: 0,
        state: 'PLAYING' };
      if (!this.#canPlay(kind)) this.#session.state = 'PAUSED';
      this.control.batch(() => { onCommit(); this.#update(); });
      return accepted;
    } catch (error) {
      if (request.signal.aborted) return rejected('Запуск заменён');
      throw error;
    } finally {
      if(this.#request===request){this.#requestKind=this.#requestScope=null;}
    }
  }

  observeQueueAvailability(availability) {
    this.#availability = availability;
    this.#update();
  }

  #update() {
    const session = this.#session;
    const actions = [];
    if (session) {
      if (session.state === 'PLAYING') actions.push('PAUSE');
      else if (this.#canPlay(session.kind)) actions.push('RESUME');
      actions.push('SEEK', 'STOP');
      if (this.#availability?.sessionId === session.sessionId) {
        if (this.#availability.next) actions.push('NEXT');
        if (this.#availability.previous) actions.push('PREVIOUS');
      }
    }
    if (this.#saved) actions.push('RESTORE');
    const identity=session?.sessionId??null;
    if(identity!==this.#offerSession){this.#offerSession=identity;this.#sessionOffers={};}
    const offers = actions.map(action => this.#sessionOffers[action] ??= Object.freeze({...commands[action], binding: identity}));
    if (this.#retry) offers.push(this.#retry.offer);
    this.commandOffers.publish(offers);
  }

  // A Shorts session is bound to its viewing scope. Ordinary video is not.
  // Closing a scope cancels pending stream/continuation work, and restores
  // a suspended video without a new network request.
  leaveShorts(scope=null,force=false,reason='explicit') {
    const pending=this.#requestKind==='short' && (force||this.#requestScope!==scope);
    const active=this.#session?.kind==='short' && (force||this.#session.scope!==scope);
    if(!pending&&!active)return {closed:false,restored:false,cancelled:false};
    this.#request?.abort();this.#request=undefined;
    this.#requestKind=this.#requestScope=null;
    if(active){
      const saved=this.#saved;
      this.#session=saved;
      this.#cache.clear();
      if(saved&&this.#savedStream)this.#cache.set(saved.id,this.#savedStream);
      this.#saved=this.#savedStream=null;
      if(this.#session&&!this.#visible&&!this.config.background)this.#session.state='PAUSED';
    }
    const result={closed:active,restored:active&&!!this.#session,cancelled:pending,reason};
    this.control.batch(()=>{this.#emit('shorts-closed',result);this.#update();});
    return result;
  }

  get playbackError() {
    return this.#retry && {contentId: this.#retry.launch.contentId, message: this.#retry.reason};
  }

  #clearRetry = () => {
    if (!this.#retry) return;
    this.#retry.launch.signal.removeEventListener('abort', this.#clearRetry);
    this.#retry = null;
    this.#update();
  };

  async #advance(action, sessionId) {
    const dispatch = Object.freeze({});
    let launch;
    try { launch = await this.requestAdjacent(action, sessionId, dispatch); }
    catch (error) { return rejected(error.message); }
    return this.#executePlay(dispatch, launch);
  }

  async #executePlay(dispatch, candidate) {
    let result;
    try {
      const launch = candidate ?? this.readLaunch(dispatch);
      const isCurrent = candidate
        ? () => !candidate.signal.aborted && candidate.sessionId === this.#session?.sessionId
        : () => this.readLaunch(dispatch) === launch;
      if (!launch || !isCurrent()) {
        result = rejected('Obsolete PLAY context');
      } else {
        result = await this.#start(launch, () => this.#emit('play-settled', {dispatch, result: accepted}),
          {isCurrent});
      }
    } catch (error) {
      this.supervisor.report('MEDIA', error);
      result = rejected(error.message);
    }
    if (!result.accepted) {
      if (result.retryable && candidate && !candidate.signal.aborted && candidate.sessionId === this.#session?.sessionId) {
        this.#retry = {dispatch, launch: candidate, reason: result.reason,
          offer: Object.freeze({...offer('PLAYER', 'RETRY_STREAM', 'MEDIA'), binding: Object.freeze({sessionId: candidate.sessionId})})};
        candidate.signal.addEventListener('abort', this.#clearRetry, {once: true});
        this.#update();
      }
      this.#emit('play-settled', {dispatch, result});
    }
    return result;
  }

  execute(action,value,command,dispatch) {
    if(action==='PLAY')return this.#executePlay(dispatch);
    const session = this.#session;
    if (command && action !== 'RETRY_STREAM' && (!session || command.binding !== session.sessionId)) return rejected('Obsolete media session');
    if (action === 'RESTORE' && this.#saved) {this.leaveShorts(null,true,'explicit');return accepted;}
    if(action==='STOP'&&session?.kind==='short'){this.leaveShorts(null,true,'explicit');return accepted;}
    if (!session) return rejected('Нет активной сессии');
    switch (action) {
      case 'RETRY_STREAM': {
        const retry = this.#retry;
        if (!retry || (command && command.binding !== retry.offer.binding) || retry.launch.signal.aborted || retry.launch.sessionId !== session.sessionId)
          return rejected('Запрос потока уже заменён');
        this.#clearRetry();
        return this.#executePlay(retry.dispatch, retry.launch);
      }
      case 'NEXT':
      case 'PREVIOUS': {
        const available = this.#availability;
        if (available?.sessionId !== session.sessionId || !(action === 'NEXT' ? available.next : available.previous))
          return rejected('Переход по очереди недоступен');
        return this.#advance(action, session.sessionId);
      }
      case 'PAUSE':
        if (session.state !== 'PLAYING') return rejected('Уже на паузе');
        session.state = 'PAUSED';
        break;
      case 'RESUME':
        if (!this.#canPlay(session.kind)) return rejected('Фоновое воспроизведение недоступно');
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

  #canPlay(kind) {
    return this.#visible || (kind === 'video' && this.config.background);
  }

  #applyVisibility() {
    if (this.#session && !this.#canPlay(this.#session.kind)) this.#session.state = 'PAUSED';
    this.#update();
  }

  lifecycle(visible) {
    if (visible === this.#visible) return;
    this.#visible = visible;
    this.#applyVisibility();
  }

  dispose() {
    this.#request?.abort();
    this.#request = undefined;
    this.#requestKind=this.#requestScope=null;this.#savedStream=null;
    this.#session = null;
    this.#saved = null;
    this.#cache.clear();
    this.control.batch(()=>{this.#emit('stopped');this.#update();});
  }
}
