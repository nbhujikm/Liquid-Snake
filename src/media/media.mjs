import { CommandOffers, accepted, offer, rejected, immutableData } from '../infrastructure/runtime.mjs';
import { YouTubeIframeEngine } from './youtube-iframe-engine.mjs';

const commands = Object.fromEntries(['PAUSE', 'RESUME', 'SEEK', 'STOP', 'RESTORE', 'NEXT', 'PREVIOUS']
  .map(action => [action, offer('PLAYER', action, 'MEDIA')]));

export class Media {
  #engine;
  constructor({playerApi,engineFactory=onEvent=>new YouTubeIframeEngine(onEvent,playerApi)}={}) {this.#engine=engineFactory(event=>this.#engineEvent(event));}
  #ticker = null;
  #engineError = null;
  #previousState = null;
  #request;
  #requestKind=null;
  #requestScope=null;
  #serial=0;
  #offerSession=null;
  #sessionOffers={};
  #availability = null;
  #retry = null;
  #autoplayTimer = null;
  #autoplayAttempt = null;
  #session = null;
  #saved = null;
  #visible = true;
  #config;
  get config(){return this.#config;}
  #nav=null;
  #sessionListeners=new Map();

  commandOffers = new CommandOffers();
  #unsubscribeNavigation;
  #unsubscribeQueue;

  connect(registry) {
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
    const defaults = {pip:true,autoplay:true};
    let config = defaults;
    try {
      const saved = this.storage.load('MEDIA');
      if (saved !== null && saved !== undefined) {
        const merged = {...defaults, ...saved};
        if (typeof saved !== 'object' || Array.isArray(saved) || !this.#validateConfig(merged))
          throw new Error('Некорректные сохранённые настройки MEDIA');
        config = merged;
      }
    } catch (error) {
      this.supervisor.record('MEDIA', error, {operation: 'load-config'});
    }
    this.#applyConfig(config);
  }

  get capabilities() { return Object.freeze({background:false, pip: true}); }
  attachSurface(surface) {
    this.#engine.mount(surface);
    if (!this.#ticker) this.#ticker = setInterval(() => this.#syncEngine(), 500);
  }
  detachSurface() {
    clearInterval(this.#ticker); this.#ticker = null;
    this.#engine.destroy();
  }
  get settingActions(){return Object.freeze(['PIP_ENABLED','AUTOPLAY']);}
  updateSetting(action,value){
    const key={PIP_ENABLED:'pip',AUTOPLAY:'autoplay'}[action];
    if(!key||!this.settingActions.includes(action))return rejected('Настройка недоступна');
    const old=this.config,draft={...old,[key]:value};
    if(!this.#validateConfig(draft))return rejected('Некорректная настройка');
    try {this.storage.save('MEDIA',draft);}catch(error){this.supervisor.record('MEDIA',error,{operation:'save-config'});return rejected(error.message);}
    try {this.#applyConfig(draft);}catch(error){
      this.#config=old;
      try{this.storage.save('MEDIA',old);}catch(rollback){this.supervisor.record('MEDIA',rollback,{operation:'rollback-config'});}
      this.supervisor.report('MEDIA',error);return rejected(error.message);
    }
    return accepted;
  }
  #validateConfig(config) {return typeof config?.pip==='boolean'&&typeof config?.autoplay==='boolean';}
  #applyConfig(config) {
    if (!this.#validateConfig(config)) throw new Error('Некорректная настройка MEDIA');
    this.#config = Object.freeze({pip:config.pip,autoplay:config.autoplay});
    this.#enforceNavigation();
    this.#applyVisibility();
  }

  subscribeSession(listener, reportError = error => this.supervisor.report('MEDIA', error)) {
    this.#sessionListeners.set(listener, reportError);
    return ()=>this.#sessionListeners.delete(listener);
  }

  #emit(type,data={}){
    const event=Object.freeze({type,...data,...(data.result?{result:immutableData(data.result)}:{}),active:this.session,suspended:immutableData(this.#saved)});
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
                const cancelled=cancelVideo;
        if(cancelled){this.#request?.abort();this.#request=undefined;this.#requestKind=this.#requestScope=null;}
        if(endVideo){this.#session=null;this.#engine.destroy();}
        this.#emit('sessions-changed',{cause:'video-ended',cancelledKind:cancelled?'video':null});
        this.#update();
      });
    } else if(this.#saved&&!inScope(this.#saved.viewScope)){
      this.#saved=null;
      this.#emit('sessions-changed',{cause:'suspended-ended'});
      this.#update();
    }
  }

  get session() { return immutableData(this.#session); }

  #syncEngine() {
    const session = this.#session;
    if (!session || this.#requestKind) return;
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
      if (event.state === 'PLAYING' && !this.#canPlay()) {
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
    const {contentId: id, kind, containerId,playlist} = launch;
    const scope=launch.scope??(kind==='video'&&containerId===this.#session?.containerId?this.#session.viewScope:null);
    if(kind==='short' && !scope)return rejected('Shorts requires a viewing context');
    if(kind==='video'&&!this.config.pip&&(!scope||scope!==this.#nav?.scope))return rejected('Video requires its playback scope when PiP is disabled');
    this.#request?.abort();
    this.#engine.cancel();
    const request = new AbortController();
    this.#request = request;
    this.#requestKind=kind;this.#requestScope=scope;
    clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;
    try {
      let started;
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
        started = await this.#engine.load(id, 0, request.signal,playlist);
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
      if (request !== this.#request || (isCurrent && !isCurrent())) {
        if (request === this.#request) {
          if (this.#session) this.#restoreEngine(this.#session, this.#previousState?.state, request);
          else this.#engine.destroy();
        }
        return rejected('Запуск заменён');
      }
      if (kind === 'short' && this.#session?.kind === 'video') {
        this.#saved = structuredClone(this.#session);
        if (this.#previousState?.session === this.#session) this.#saved.state = this.#previousState.state;
      }
      if (kind === 'video') {this.#saved = null;}

      this.#session = { id, kind, sessionId:'MEDIA:'+ ++this.#serial,containerId,scope:kind==='short'?scope:null,...(kind==='video'?{viewScope:scope}:{}), duration:started.duration,position:started.position??0,
        state:started.state==='PLAYING'?'PLAYING':'PAUSED',...(playlist?{playlist:started.playlist??playlist}:{}) };
      this.#engineError = null;
      if (!this.#canPlay()) { this.#engine.pause(); this.#session.state = 'PAUSED'; }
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
    const paused = state === 'PAUSED' || state === 'ENDED' || !this.#canPlay();
    void this.#engine.load(session.id, session.position, request.signal,session.playlist).then(started => {
      if (this.#session !== session || request !== this.#request || request.signal.aborted) return;
      if(session.playlist&&started.playlist)session.playlist={...started.playlist};
      session.duration = started.duration || session.duration;
      session.position = started.position;
      session.state = started.state === 'PLAYING' ? 'PLAYING' : 'PAUSED';
      if (paused || !this.#canPlay()) { this.#engine.pause(); session.state = 'PAUSED'; }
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
      else if (['PAUSED','ENDED','ERROR'].includes(session.state) && this.#canPlay()) actions.push('RESUME');
      if (!this.#requestKind && session.state !== 'BUFFERING') actions.push('SEEK');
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

      this.#saved=null;
      if(this.#session&&!this.#visible)this.#session.state='PAUSED';
      if (saved) this.#restoreEngine(saved, saved.state);
      else this.#engine.destroy();
    } else if (pending) {
      if (this.#session) this.#restoreEngine(this.#session, this.#previousState?.state);
      else this.#engine.destroy();
    }
    const result={closed:active,restored:active&&!!this.#session,cancelled:pending,reason};
    this.control.batch(()=>{this.#emit('sessions-changed',{cause:'shorts-closed',closed:active,cancelledKind:pending?'short':null,reason});this.#update();});
    return result;
  }

  get playbackError() {
    return immutableData(this.#engineError ?? (this.#retry && {contentId:this.#retry.launch.contentId,message:this.#retry.reason}));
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
          offer: Object.freeze({...offer('PLAYER', 'RETRY_PLAYBACK', 'MEDIA'), binding: Object.freeze({sessionId: candidate.sessionId,attempt:++this.#serial})})};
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
    if (command && action !== 'RETRY_PLAYBACK' && (!session || command.binding !== session.sessionId)) return rejected('Obsolete media session');
    if (action === 'RESTORE' && this.#saved) {this.leaveShorts(null,true,'explicit');return accepted;}
    if(action==='STOP'&&session?.kind==='short'){this.leaveShorts(null,true,'explicit');return accepted;}
    if (!session) return rejected('Нет активной сессии');
    switch (action) {
      case 'RETRY_PLAYBACK': {
        const retry = this.#retry;
        if (!retry || (command && (command.binding?.sessionId !== retry.offer.binding.sessionId||command.binding?.attempt !== retry.offer.binding.attempt)) || retry.launch.signal.aborted || retry.launch.sessionId !== session.sessionId)
          return rejected('Запрос воспроизведения уже заменён');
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
        this.#engine.pause();
        break;
      case 'RESUME':
        if (!this.#canPlay()) return rejected('Фоновое воспроизведение недоступно');
        if (!['PAUSED','ENDED','ERROR'].includes(session.state)) return rejected('Уже воспроизводится');
        if(session.state==='ENDED'){clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;this.#autoplayAttempt=null;this.#engine.seek(0);}
        this.#engine.resume();
        break;
      case 'SEEK':
        if (this.#requestKind || session.state === 'BUFFERING') return rejected('Видео загружается');
        if (!Number.isFinite(value) || value < 0 || value > session.duration) return rejected('Некорректная позиция');
        this.#engine.seek(value);
        this.#syncEngine();
        break;
      case 'STOP':
        this.stop();
        break;
      default: return rejected('Неизвестная команда');
    }
    this.#update();
    return accepted;
  }

  #canPlay() { return this.#visible; }

  #applyVisibility() {
    if (this.#session && !this.#canPlay()) {
      this.#engine.pause();
    }
    this.#update();
  }

  lifecycle(visible) {
    if (visible === this.#visible) return;
    this.#visible = visible;
    this.#applyVisibility();
  }

  recover() { this.stop(); this.init(); }

  dispose() { this.stop(); this.detachSurface(); }

  stop() {
    clearTimeout(this.#autoplayTimer);this.#autoplayTimer=null;this.#autoplayAttempt=null;
    this.#request?.abort();
    this.#request = undefined;
    this.#requestKind=this.#requestScope=null;
    this.#session = null;
    this.#saved = null;

    this.#engine.destroy();
    this.#clearRetry();
    this.#engineError = null;this.#previousState = null;
    this.control.batch(()=>{this.#emit('sessions-changed',{cause:'stopped'});this.#update();});
  }
}
