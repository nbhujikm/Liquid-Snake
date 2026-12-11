import { CommandOffers, accepted, offer, rejected } from '../infrastructure/runtime.mjs';
import { YouTubeIframeEngine } from './youtube-iframe-engine.mjs';

const commands = Object.fromEntries(['PAUSE', 'RESUME', 'SEEK', 'STOP', 'RESTORE', 'NEXT', 'PREVIOUS']
  .map(action => [action, offer('PLAYER', action, 'MEDIA')]));

export class Media {
  #engine = typeof document === 'undefined' ? null : new YouTubeIframeEngine(event => this.#engineEvent(event));
  #ticker = null;
  #engineError = null;
  #previousState = null;
  #request;
  #requestKind=null;
  #requestScope=null;
  #serial=0;
  #savedStream=null;
  #offerSession=null;
  #sessionOffers={};
  #availability = null;
  #retry = null;
  #autoplayTimer = null;
  #autoplayAttempt = null;
  #session = null;
  #saved = null;
  #cache = new Map();
  #visible = true;
  #config;
  get config(){return this.#config;}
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
    const defaults = {background: !this.#engine, pip: true, autoplay:true};
    let config = defaults;
    try {
      const saved = this.storage.load('MEDIA');
      if (saved !== null && saved !== undefined) {
        const merged = {...defaults, ...saved};
        if (this.#engine && merged.background === true) merged.background = false;
        if (typeof saved !== 'object' || Array.isArray(saved) || !this.#validateConfig(merged))
          throw new Error('Некорректные сохранённые настройки MEDIA');
        config = merged;
      }
    } catch (error) {
      this.supervisor.record('MEDIA', error, {operation: 'load-config'});
    }
    this.#applyConfig(config);
  }

  get capabilities() { return Object.freeze({background: !this.#engine, pip: true}); }
  attachSurface(surface) {
    if (!this.#engine) return;
    this.#engine.mount(surface);
    if (!this.#ticker) this.#ticker = setInterval(() => this.#syncEngine(), 500);
  }
  detachSurface() {
    if (!this.#engine) return;
    clearInterval(this.#ticker); this.#ticker = null;
    this.#engine.destroy();
  }
  get settingActions(){return Object.freeze([...(this.capabilities.background?['BACKGROUND']:[]),...(this.capabilities.pip?['PIP_ENABLED']:[]),'AUTOPLAY']);}
  updateSetting(action,value){
    const key={BACKGROUND:'background',PIP_ENABLED:'pip',AUTOPLAY:'autoplay'}[action];
    if(!key||!this.settingActions.includes(action))return rejected('Настройка недоступна');
    const old=this.config,draft={...old,[key]:value};
    if(!this.#validateConfig(draft))return rejected('Некорректная настройка');
    this.storage.save('MEDIA',draft);
    try{this.#applyConfig(draft);}catch(error){this.storage.save('MEDIA',old);throw error;}
    return accepted;
  }
  #validateConfig(config) {return typeof config?.background==='boolean'&&typeof config?.pip==='boolean'&&typeof config?.autoplay==='boolean'&&(!this.#engine||!config.background);}
  #applyConfig(config) {
    if (!this.#validateConfig(config)) throw new Error('Некорректная настройка MEDIA');
    this.#config = Object.freeze({background:config.background,pip:config.pip,autoplay:config.autoplay});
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
    if(!this.config||this.config.pip||!this.#nav)return;
    const inScope=scope=>scope!=null&&scope===this.#nav.scope;
    const endVideo=this.#session?.kind==='video'&&!inScope(this.#session.viewScope);
    const cancelVideo=this.#requestKind==='video'&&!inScope(this.#requestScope);
    if(endVideo||cancelVideo){
      this.control.batch(()=>{
        const ended=endVideo?this.session:null;
        const cancelled=cancelVideo;
        if(cancelled){this.#request?.abort();this.#request=undefined;this.#requestKind=this.#requestScope=null;}
        if(ended){this.#session=null;this.#cache.clear();this.#engine?.destroy();}
        this.#emit('video-ended',{ended,cancelled});
        this.#update();
      });
    } else if(this.#saved&&!inScope(this.#saved.viewScope)){
      this.#saved=this.#savedStream=null;
      this.#emit('suspended-ended');
      this.#update();
    }
  }

  get session() { return this.#session && { ...this.#session, ...(this.#session.playlist?{playlist:{...this.#session.playlist}}:{}) }; }

  #syncEngine() {
    const session = this.#session;
    if (!session || !this.#engine || this.#requestKind) return;
    const current = this.#engine.snapshot();
    if(session.playlist&&current.playlist&&(current.id!==session.id||current.playlist.index!==session.playlist.index)&&['PLAYING','PAUSED','CUED'].includes(current.state)){this.#engineEvent(current);return;}
    if (current.id !== session.id) return;
    if(session.playlist&&current.playlist?.id===session.playlist.id&&current.playlistItem===current.id&&current.playlist.index===session.playlist.index&&current.playlist.length!==session.playlist.length){session.playlist={...current.playlist};this.#update();}
    const position = Math.max(0, current.position);
    const duration = current.duration || session.duration;
    if (Math.abs(position - session.position) > 0.2 || duration !== session.duration) {
      session.position = position;
      session.duration = duration;
      this.#emit('position');
    }
  }

  #engineEvent(event) {
    const session = this.#session;
    if (!session || this.#requestKind) return;
    if(session.playlist&&event.playlist?.id===session.playlist.id&&event.playlistItem===event.id&&['PLAYING','PAUSED','CUED'].includes(event.state)){
      const changed=event.id!==session.id||event.playlist.index!==session.playlist.index;
      session.playlist={...event.playlist};
      if(changed){
        session.id=event.id;session.sessionId='MEDIA:'+ ++this.#serial;session.position=event.position;session.duration=event.duration;session.state=event.state==='CUED'?'PAUSED':event.state;this.#engineError=null;
        this.#emit('playlist-item');
      }
    }
    if(event.id!==session.id)return;
    if (event.state === 'ERROR') {
      this.#engineError = {contentId: session.id, message: event.error.message};
      session.state = 'ERROR';
      this.supervisor.record('MEDIA', event.error, {operation:'playback', contentId:session.id});
    } else if (['PLAYING','PAUSED','BUFFERING','ENDED','CUED'].includes(event.state)) {
      if (event.state === 'PLAYING' && !this.#canPlay(session.kind)) {
        this.#engine.pause(); return;
      }
      session.state = event.state === 'CUED' ? 'PAUSED' : event.state;
      if (event.state === 'ENDED') session.position = event.duration || session.position;
      if (event.state === 'PLAYING') this.#engineError = null;
    } else return;
    if (event.duration) session.duration = event.duration;
    if (Number.isFinite(event.position)) session.position = event.position;
    this.#emit('playback-state');
    this.#update();
  }

  async #start(launch, onCommit, {isCurrent} = {}) {
    const {contentId: id, kind, streamRequest, containerId,playlist} = launch;
    const scope=launch.scope??(kind==='video'&&containerId===this.#session?.containerId?this.#session.viewScope:null);
    if(playlist&&!this.#engine)return rejected('Нативный плейлист требует IFrame Player');
    if(kind==='short' && !scope)return rejected('Shorts requires a viewing context');
    if(kind==='video'&&!this.config.pip&&(!scope||scope!==this.#nav?.scope))return rejected('Video requires its playback scope when PiP is disabled');
    this.#request?.abort();
    this.#engine?.cancel();
    const request = new AbortController();
    this.#request = request;
    this.#requestKind=kind;this.#requestScope=scope;
    clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;
    try {
      let stream = this.#cache.get(id);
      if (this.#engine) {
        const previous = this.#session;
        const previousState = this.#previousState?.session === previous ? this.#previousState.state : previous?.state;
        this.#previousState = previous ? {session:previous,state:previousState} : null;
        if (previous) {
          const snapshot = this.#engine.snapshot();
          if (snapshot.id === previous.id) {
            previous.position = snapshot.position;
            previous.duration = snapshot.duration || previous.duration;
          }
          previous.state = 'BUFFERING';
          this.#emit('playback-state');
          this.#update();
        }
        try {
          const started = await this.#engine.load(id, 0, request.signal,playlist);
          stream = {duration: started.duration, state: started.state === 'PLAYING' ? 'PLAYING' : 'PAUSED', position: started.position,playlist:started.playlist};
        } catch (error) {
          if (request.signal.aborted || (isCurrent && !isCurrent())) return rejected('Запуск заменён');
          this.#engineError = {contentId:id, message:error.message};
          this.supervisor.record('MEDIA', error, {operation:'playback', contentId:id});
          if (previous && this.#session === previous) this.#restoreEngine(previous, previousState, request);
          else this.#engine.destroy();
          this.#emit('playback-state');
          this.#update();
          return {...rejected(error.message), retryable:true};
        }
      } else if (!stream) {
        try {
          stream = await this.net.request('MEDIA', 'stream', streamRequest, request.signal);
        } catch (error) {
          if (request.signal.aborted || (isCurrent && !isCurrent())) return rejected('Запуск заменён');
          this.supervisor.record('MEDIA', error, {operation: 'stream', contentId: id});
          return {...rejected(error.message), retryable: true};
        }
      }
      if (request !== this.#request || (isCurrent && !isCurrent())) {
        if (this.#engine && request === this.#request) {
          if (this.#session) this.#restoreEngine(this.#session, this.#previousState?.state, request);
          else this.#engine.destroy();
        }
        return rejected('Запуск заменён');
      }
      if (kind === 'short' && this.#session?.kind === 'video') {
        this.#saved = this.session;this.#savedStream=this.#cache.get(this.#session.id);
        if (this.#engine && this.#previousState?.session === this.#session) this.#saved.state = this.#previousState.state;
      }
      if (kind === 'video') {this.#saved = null;this.#savedStream=null;}
      this.#cache.clear();
      this.#cache.set(id, stream);
      this.#session = { id, kind, sessionId:'MEDIA:'+ ++this.#serial,containerId,scope:kind==='short'?scope:null,...(kind==='video'?{viewScope:scope}:{}), duration: stream.duration, position: stream.position ?? 0,
        state: stream.state ?? 'PLAYING',...(playlist?{playlist:stream.playlist??playlist}:{}) };
      this.#engineError = null;
      if (!this.#canPlay(kind)) { this.#engine?.pause(); this.#session.state = 'PAUSED'; }
      this.#previousState = null;
      this.#requestKind=this.#requestScope=null;
      this.control.batch(() => { onCommit(); this.#update(); });
      return accepted;
    } catch (error) {
      if (request.signal.aborted) return rejected('Запуск заменён');
      throw error;
    } finally {
      if(this.#request===request){this.#requestKind=this.#requestScope=null;}
    }
  }

  #restoreEngine(session, state, owner = null) {
    // Restoration belongs to MEDIA and is cancelled by the next launch/STOP.
    const request = owner ?? new AbortController();
    this.#request = request;
    session.state = 'BUFFERING';
    const paused = state === 'PAUSED' || state === 'ENDED' || !this.#canPlay(session.kind);
    void this.#engine.load(session.id, session.position, request.signal,session.playlist).then(started => {
      if (this.#session !== session || request !== this.#request || request.signal.aborted) return;
      if(session.playlist&&started.playlist)session.playlist={...started.playlist};
      session.duration = started.duration || session.duration;
      session.position = started.position;
      session.state = started.state === 'PLAYING' ? 'PLAYING' : 'PAUSED';
      if (paused || !this.#canPlay(session.kind)) { this.#engine.pause(); session.state = 'PAUSED'; }
      this.#previousState = null;
      this.#emit('playback-state'); this.#update();
    }).catch(error => {
      if (this.#session !== session || request !== this.#request || request.signal.aborted) return;
      this.#engineError = {contentId:session.id,message:error.message};
      session.state = 'ERROR';
      this.supervisor.record('MEDIA',error,{operation:'restore-playback',contentId:session.id});
      this.#emit('playback-state'); this.#update();
    });
  }

  observeQueueAvailability(availability) {
    this.#availability = availability;
    this.#update();
  }

  #scheduleAutoplay(){
    const session=this.#session,available=this.#availability;
    const eligible=!!(this.config?.autoplay&&this.#visible&&session?.kind==='video'&&!session.playlist&&session.state==='ENDED'&&!this.#requestKind&&!this.#retry&&available?.sessionId===session.sessionId&&available.autoplay&&available.next&&this.#autoplayAttempt!==session.sessionId);
    if(!eligible){clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;return;}
    if(this.#autoplayTimer!==null)return;
    const delay=Number.isFinite(available.delaySeconds)?Math.min(30,Math.max(0,available.delaySeconds)):5;
    this.#autoplayTimer=setTimeout(()=>{
      this.#autoplayTimer=null;
      if(this.#session!==session||session.state!=='ENDED'||!this.config.autoplay||!this.#visible||this.#requestKind||this.#retry||this.#availability?.sessionId!==session.sessionId||!this.#availability.autoplay||!this.#availability.next)return;
      this.#autoplayAttempt=session.sessionId;
      void this.#advance('NEXT',session.sessionId).catch(error=>this.supervisor.report('MEDIA',error));
    },delay*1000);
  }

  #update() {
    this.#scheduleAutoplay();
    const session = this.#session;
    const actions = [];
    if (session) {
      if (session.state === 'PLAYING') actions.push('PAUSE');
      else if (['PAUSED','ENDED','ERROR'].includes(session.state) && this.#canPlay(session.kind)) actions.push('RESUME');
      if (!this.#engine || !this.#requestKind && session.state !== 'BUFFERING') actions.push('SEEK');
      actions.push('STOP');
      if(session.playlist&&!this.#requestKind){
        if(session.playlist.index+1<session.playlist.length)actions.push('NEXT');
        if(session.playlist.index>0)actions.push('PREVIOUS');
      }else if (this.#availability?.sessionId === session.sessionId) {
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
      if (this.#engine && saved) this.#restoreEngine(saved, saved.state);
      else this.#engine?.destroy();
    } else if (this.#engine && pending) {
      if (this.#session) this.#restoreEngine(this.#session, this.#previousState?.state);
      else this.#engine.destroy();
    }
    const result={closed:active,restored:active&&!!this.#session,cancelled:pending,reason};
    this.control.batch(()=>{this.#emit('shorts-closed',result);this.#update();});
    return result;
  }

  get playbackError() {
    return this.#engineError ?? (this.#retry && {contentId: this.#retry.launch.contentId, message: this.#retry.reason});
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
    if(action==='PLAY'||action==='PLAY_PLAYLIST')return this.#executePlay(dispatch);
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
        if(session.playlist){
          if(this.#requestKind||!(action==='NEXT'?session.playlist.index+1<session.playlist.length:session.playlist.index>0))return rejected('Переход по плейлисту недоступен');
          if(action==='NEXT')this.#engine.next();else this.#engine.previous();
          return accepted;
        }
        const available = this.#availability;
        if (available?.sessionId !== session.sessionId || !(action === 'NEXT' ? available.next : available.previous))
          return rejected('Переход по очереди недоступен');
        return this.#advance(action, session.sessionId);
      }
      case 'PAUSE':
        if (session.state !== 'PLAYING') return rejected('Уже на паузе');
        if (this.#engine) this.#engine.pause(); else session.state = 'PAUSED';
        break;
      case 'RESUME':
        if (!this.#canPlay(session.kind)) return rejected('Фоновое воспроизведение недоступно');
        if (!['PAUSED','ENDED','ERROR'].includes(session.state)) return rejected('Уже воспроизводится');
        if (this.#engine) {
          if (session.state === 'ENDED') {clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;this.#autoplayAttempt=null;this.#engine.seek(0);}
          this.#engine.resume();
        } else session.state = 'PLAYING';
        break;
      case 'SEEK':
        if (this.#engine && (this.#requestKind || session.state === 'BUFFERING')) return rejected('Видео загружается');
        if (!Number.isFinite(value) || value < 0 || value > session.duration) return rejected('Некорректная позиция');
        if (this.#engine) this.#engine.seek(value); else session.position = value;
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
    if (this.#session && !this.#canPlay(this.#session.kind)) {
      if (this.#engine) this.#engine.pause(); else this.#session.state = 'PAUSED';
    }
    this.#update();
  }

  lifecycle(visible) {
    if (visible === this.#visible) return;
    this.#visible = visible;
    this.#applyVisibility();
  }

  dispose() {
    clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;this.#autoplayAttempt=null;
    this.#request?.abort();
    this.#request = undefined;
    this.#requestKind=this.#requestScope=null;this.#savedStream=null;
    this.#session = null;
    this.#saved = null;
    this.#cache.clear();
    this.#engine?.destroy();
    this.#engineError = null;this.#previousState = null;
    this.control.batch(()=>{this.#emit('stopped');this.#update();});
  }
}
