// Private MEDIA adapter. Only this component knows YT.Player.
let apiPromise;
function iframeApi() {
  if (globalThis.YT?.Player) return Promise.resolve(globalThis.YT);
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      const previous = globalThis.onYouTubeIframeAPIReady;
      const script = document.createElement('script');
      let timer;
      const finish = (error) => {
        clearTimeout(timer);
        if (globalThis.onYouTubeIframeAPIReady === ready) globalThis.onYouTubeIframeAPIReady = previous;
        if (error) { script.remove(); reject(error); }
        else resolve(globalThis.YT);
      };
      const ready = () => {
        try { previous?.(); } finally { finish(); }
      };
      globalThis.onYouTubeIframeAPIReady = ready;
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => finish(Error('YouTube IFrame API unavailable'));
      timer = setTimeout(() => finish(Error('YouTube IFrame API timed out')), 15000);
      document.head.append(script);
    }).catch(error => { apiPromise = undefined; throw error; });
  }
  return apiPromise;
}

const errorMessage = {
  2: 'Некорректный идентификатор видео',
  5: 'Ошибка воспроизведения YouTube',
  100: 'Видео недоступно',
  101: 'Встраивание видео запрещено владельцем',
  150: 'Встраивание видео запрещено владельцем',
  153: 'Не указан обязательный источник воспроизведения',
};
const states = {[-1]: 'LOADING', 0: 'ENDED', 1: 'PLAYING', 2: 'PAUSED', 3: 'BUFFERING', 5: 'CUED'};

export class YouTubeIframeEngine {
  #flight;
  #muted = true;
  constructor(onEvent) { this.onEvent = onEvent; }
  mount(surface) { this.surface = surface; this.host = surface.parentElement; }
  #snapshot(state) {
    const player = this.player;
    const list=this.#flight?.playlist&&player?.getPlaylist?.();
    const index=this.#flight?.playlist&&player?.getPlaylistIndex?.();
    return {id: player?.getVideoData?.()?.video_id ?? null, state,
      ...(Array.isArray(list)&&Number.isInteger(index)&&index>=0&&index<list.length?{playlist:{id:this.#flight.playlist.id,index,length:list.length},playlistItem:list[index]}:{}),
      position: Number(player?.getCurrentTime?.()) || 0,
      duration: Number(player?.getDuration?.()) || 0};
  }
  #settle(flight, error, event) {
    if (flight.done) return;
    flight.done = true;
    clearTimeout(flight.timer);
    flight.signal?.removeEventListener('abort', flight.abort);
    if (error) flight.reject(error); else flight.resolve(event);
  }
  #state(flight, code) {
    if (this.#flight !== flight || !flight.ready) return;
    const event = this.#snapshot(states[code] ?? 'LOADING');
    if(flight.playlist){
      if(!event.playlist||event.playlistItem!==event.id)return;
      if(!flight.done&&event.id!==flight.id)return;
    }else if(event.id!==flight.id)return;
    if (!flight.done && [1, 2, 5].includes(code)) this.#settle(flight, null, event);
    this.onEvent(event);
  }
  #error(flight, code) {
    if (this.#flight !== flight) return;
    const error = Error(errorMessage[code] ?? ('YouTube player error ' + code));
    this.#settle(flight, error);
    this.onEvent({...this.#snapshot('ERROR'), id:this.#snapshot(null).id??flight.id, error});
  }
  load(id, position = 0, signal, playlist = null) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? Error('Playback cancelled'));
    // A new launch owns a new player generation. Late callbacks (even for
    // the same video ID) cannot affect a subsequent launch. Navigation
    // changes never call load and retain the current iframe.
    this.destroy();
    if (!this.surface?.isConnected) return Promise.reject(Error('Поверхность воспроизведения недоступна'));
    return new Promise((resolve, reject) => {
      const flight = {id, signal, playlist, resolve, reject, done:false, ready:false};
      this.#flight = flight;
      flight.abort = () => { if (this.#flight === flight) this.destroy(signal?.reason ?? Error('Playback cancelled')); };
      flight.timer = setTimeout(() => {
        if (this.#flight === flight) this.destroy(Error('YouTube playback timed out'));
      }, 30000);
      signal?.addEventListener('abort', flight.abort, {once:true});
      void iframeApi().then(YT => {
        if (this.#flight !== flight) return;
        this.player = new YT.Player(this.surface, {
          width:'100%', height:'100%', videoId:id,
          playerVars:{controls:1, playsinline:1, origin:location.origin, rel:0},
          events:{
            onReady: () => {
              if (this.#flight !== flight) return;
              flight.ready = true;
              try {
                if (this.#muted) this.player.mute(); else this.player.unMute?.();
                if (this.#muted) this.player.mute();
                if(playlist)this.player.loadPlaylist({listType:'playlist',list:playlist.id,index:playlist.index,startSeconds:position});
                else this.player.loadVideoById({videoId:id,startSeconds:position});
              } catch(error) { this.destroy(error); }
            },
            onStateChange: event => this.#state(flight,event.data),
            onError: event => this.#error(flight,event.data),
            onAutoplayBlocked: () => {
              if (this.#flight !== flight || flight.done) return;
              // The visible built-in controls allow a subsequent user gesture.
              if(!playlist)this.#settle(flight,null,{...this.#snapshot('PAUSED'),id});
            },
          },
        });
      }).catch(error => { if (this.#flight === flight) this.destroy(error); });
    });
  }
  cancel() { if (this.#flight && !this.#flight.done) this.destroy(Error('Playback superseded')); }
  pause() { this.player?.pauseVideo(); }
  resume() { this.player?.playVideo(); }
  seek(position) { this.player?.seekTo(position, true); }
  stop() { this.destroy(); }
  snapshot() { return this.#snapshot(states[this.player?.getPlayerState?.()]??null); }
  next() { this.player?.nextVideo(); }
  previous() { this.player?.previousVideo(); }
  destroy(error = Error('Playback superseded')) {
    const flight = this.#flight;
    this.#flight = undefined;
    if (flight) this.#settle(flight,error);
    const player = this.player;
    this.player = null;
    if (!player) return;
    // Retain a user's explicit sound choice for subsequent videos.
    if (flight?.ready && typeof player.isMuted === 'function') this.#muted = player.isMuted();
    player.destroy();
    if (this.host?.isConnected) {
      const slot = document.createElement('div');
      slot.className = 'ls-player-engine-slot';
      this.host.replaceChildren(slot);
      this.surface = slot;
    }
  }
}
