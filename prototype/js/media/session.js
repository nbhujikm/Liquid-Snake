// Медиасессия не принадлежит ни окну, ни разделу. Запрошенное состояние
// воспроизведения и временная приостановка по приоритету независимы.
function createMediaSession(){
  let video=null,position=0,requestedPlaying=false,suspended=false,revision=0;
  return Object.freeze({
    load(item){if(!item)throw Error('Missing media');video={...item};position=0;requestedPlaying=true;revision++;},
    seek(seconds){if(video&&Number.isFinite(seconds))position=Math.max(0,seconds);},
    setPlaying(active){requestedPlaying=!!video&&!!active;},
    setSuspended(active){suspended=!!active;},
    stop(){video=null;position=0;requestedPlaying=false;revision++;},
    snapshot(){return {video:video&&{...video},position,playing:!!video&&requestedPlaying&&!suspended,requestedPlaying,suspended,revision};}
  });
}
// Единственный приоритет воспроизведения, независимо от CSS.
// Модальный просмотр имеет приоритет, пока открыт; корневой Shorts
// резервирует воспроизведение, даже если над ним открыт временный поиск.
function createPlaybackCoordinator(session){
  let pipRequested=false;
  return Object.freeze({
    requestPip(active){pipRequested=!!active;},
    resolve(route,{keyboardVisible=false,covered=false}={}){
      const modalShorts=route.modal?.id==='shorts';
      const shortsPriority=modalShorts||(route.root==='shorts'&&!route.modal);
      session.setSuspended(shortsPriority);
      const watch=session.snapshot();
      const pipVisible=pipRequested&&!!watch.video&&!route.modal&&!shortsPriority&&!keyboardVisible;
      const owner=shortsPriority?((route.temporary||covered||modalShorts&&route.modal.phase==='closing')?'none':'shorts'):
        watch.video?'watch':'none';
      return {owner,pipVisible,pipRequested,shortsPriority,watchPlaying:watch.playing};
    }
  });
}
const mediaSession=createMediaSession();
const playbackCoordinator=createPlaybackCoordinator(mediaSession);
