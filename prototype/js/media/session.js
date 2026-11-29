// Модель одной медиасессии независимо от представления; пока без реального декодера.
function createMediaSession(){
  let video=null,position=0,playing=false,revision=0;
  return Object.freeze({
    load(item){if(!item)throw Error('Missing media');video={...item};position=0;playing=true;revision++;},
    seek(seconds){if(video&&Number.isFinite(seconds))position=Math.max(0,seconds);},
    setPlaying(active){playing=!!video&&!!active;},
    stop(){video=null;position=0;playing=false;revision++;},
    snapshot(){return {video:video&&{...video},position,playing,revision};}
  });
}
const mediaSession=createMediaSession();
