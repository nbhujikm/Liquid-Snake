// Test-only boundary: the production MEDIA and IFrame adapter are used unchanged.
// Mock external YT.Player callbacks, not a second media engine.
// The IFRAME/load route is exclusively a test scenario scheduler, never a production NET contract.
// Restorations use immediate fixture replies; real iframe reload behavior is checked separately.
import {createApplication as create} from '../../src/application.mjs';
import {Media} from '../../src/media/media.mjs';
import {Net} from './demo-net.mjs';

export async function createApplication(backend,net=new Net(),options={}){
  if(globalThis.YT?.Player)return create(backend,net,options);
  let app;
  const ready=new Map();
  const api=async()=>({Player:class{
    constructor(_,options){this.options=options;this.id=options.videoId;this.position=0;this.duration=0;this.state=-1;this.abort=new AbortController();queueMicrotask(()=>options.events.onReady());}
    mute(){this.muted=true;}unMute(){this.muted=false;}isMuted(){return this.muted;}
    getVideoData(){return {video_id:this.id};}getCurrentTime(){return this.position;}getDuration(){return this.duration;}getPlayerState(){return this.state;}
    emit(data){this.state=data;this.options.events.onStateChange({data});}
    loadVideoById({videoId,startSeconds}){
      this.id=videoId;this.position=startSeconds;
      const restoring=app?.media.session?.id===videoId&&app.media.session.state==='BUFFERING'&&ready.has(videoId);
      const load=restoring?Promise.resolve(ready.get(videoId)):net.request('IFRAME','load',videoId,this.abort.signal);
      Promise.resolve(load).then(result=>{ready.set(videoId,result);this.duration=result.duration??120;this.emit(1);},()=>this.options.events.onError({data:5}));
    }
    pauseVideo(){this.emit(2);}playVideo(){this.emit(1);}seekTo(position){this.position=position;}
    destroy(){this.abort.abort();}
  }});
  globalThis.location??={origin:'http://localhost:8082'};
  app=await create(backend,net,{...options,media:new Media({playerApi:api})});
  // Browser position polling is not needed to keep a Node test process alive.
  const interval=globalThis.setInterval;
  try{globalThis.setInterval=(...args)=>{const timer=interval(...args);timer.unref();return timer;};
    app.media.attachSurface({isConnected:true,parentElement:{isConnected:false}});
  }finally{globalThis.setInterval=interval;}
  return app;
}
