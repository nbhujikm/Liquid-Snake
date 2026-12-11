import test from 'node:test';
import assert from 'node:assert/strict';
import {Net as DemoNet} from './support/demo-net.mjs';
import {normalizeCollection} from '../src/net/normalize.mjs';

test('playlist card retains the exact native launch endpoint',()=>{
  const playlistId='PLtest123',videoId='abcdefghijk';
  const lockupViewModel={contentId:playlistId,contentType:'LOCKUP_CONTENT_TYPE_PLAYLIST',metadata:{lockupMetadataViewModel:{title:{content:'Playlist'}}},rendererContext:{commandContext:{onTap:{innertubeCommand:{watchEndpoint:{videoId,playlistId,index:2}}}}}};
  const result=normalizeCollection({contents:{richGridRenderer:{contents:[{lockupViewModel}]}}},{kind:'channel_tab',channelId:'UCtest',section:'playlists'},{endpoint:'browse',continuation:false});
  assert.deepEqual(result.rows[0].playlistLaunch,{videoId,playlistId,index:2});
});

test('native playlist stays in one iframe and one FEED collection; engine owns progression and restoration',async()=>{
  const old={document:globalThis.document,location:globalThis.location,YT:globalThis.YT};
  const ids=['VID1','VID2','VID3'];const calls=[];let player,app;
  globalThis.document={};globalThis.location={origin:'http://localhost:8082'};
  globalThis.YT={Player:class{
    constructor(_,options){this.options=options;this.id=options.videoId;this.position=0;this.state=-1;player=this;calls.push('create');queueMicrotask(()=>options.events.onReady());}
    mute(){}isMuted(){return true;}
    loadVideoById({videoId,startSeconds}){this.id=videoId;this.position=startSeconds;queueMicrotask(()=>this.emit(1));}
    loadPlaylist({listType,list,index,startSeconds}){assert.equal(listType,'playlist');assert.equal(list,'PLnative');calls.push(['loadPlaylist',index,startSeconds]);this.list=ids;this.index=index;this.id=ids[index];this.position=startSeconds;queueMicrotask(()=>this.emit(1));}
    getPlaylist(){return this.list;}getPlaylistIndex(){return this.index;}
    getPlayerState(){return this.state;}getVideoData(){return {video_id:this.id};}getDuration(){return 120;}getCurrentTime(){return this.position;}
    emit(data){this.state=data;this.options.events.onStateChange({data});}
    at(index){this.index=index;this.id=this.list[index];this.position=0;queueMicrotask(()=>this.emit(1));}
    nextVideo(){calls.push('next');this.at(this.index+1);}previousVideo(){calls.push('previous');this.at(this.index-1);}
    pauseVideo(){this.emit(2);}playVideo(){this.emit(1);}seekTo(p){this.position=p;}
    destroy(){calls.push('destroy');}
  }};
  class NativeNet extends DemoNet{
    requests=[];
    async request(source,op,v,signal){
      this.requests.push({source,op,v});
      if(v?.context?.kind==='home')return {rows:[{id:'PLnative',kind:'playlist',title:'Playlist',playlistLaunch:{playlistId:'PLnative',videoId:'VID1',index:0}}],continuation:null};
      return super.request(source,op,v,signal);
    }
  }
  const flush=()=>new Promise(r=>setImmediate(r));
  try{
    const {createApplication}=await import('../src/application.mjs');
    const net=new NativeNet();app=await createApplication({getItem:()=>null,setItem:()=>{}},net);
    app.media.attachSurface({isConnected:true,parentElement:{isConnected:false}});
    const command=(action)=>app.control.snapshot().commands.find(c=>c.action===action);
    const run=async action=>{const c=command(action);assert.ok(c,'Missing '+action);return app.control.activate(c);};
    assert.equal((await run('PLAY_PLAYLIST')).accepted,true);await flush();
    const container=app.feed.activeContainer,firstPlayer=player;
    assert.equal(app.media.session.id,'VID1');assert.equal(app.media.session.playlist.index,0);
    assert.throws(()=>{app.media.session.playlist.index=99;},TypeError);
    assert.equal(app.feed.playContext.containerId,container);
    assert.equal(command('PREVIOUS'),undefined);
    await run('NEXT');await flush();assert.equal(player,firstPlayer);assert.equal(app.media.session.id,'VID2');assert.equal(app.feed.activeContainer,container);
    assert.equal(app.feed.collection(container).requestContext.contentId,'VID2');
    assert.ok(calls.includes('next'));assert.ok(command('PREVIOUS'));
    await run('PREVIOUS');await flush();assert.equal(app.media.session.id,'VID1');assert.equal(player,firstPlayer);
    // Native player may advance on its own. FEED only follows confirmed events.
    const manualNextCount=calls.filter(c=>c==='next').length;
    player.emit(0);await flush();
    player.at(2);await flush();
    assert.equal(calls.filter(c=>c==='next').length,manualNextCount);assert.equal(app.media.session.id,'VID3');assert.equal(app.feed.playContext.contentId,'VID3');assert.equal(app.feed.activeContainer,container);
    assert.equal(command('NEXT'),undefined);
    app.media.execute('SEEK',42);await run('PAUSE');
    let suspended;const off=app.media.subscribeSession(event=>{if(event.suspended)suspended=event.suspended;});
    await run('BACK');await run('SHORTS');await flush();assert.equal(app.media.session.kind,'short');
    assert.equal(suspended.playlist.index,2);assert.throws(()=>{suspended.playlist.index=99;},TypeError);off();
    await run('HOME');await flush();assert.equal(app.media.session.id,'VID3');assert.equal(app.media.session.playlist.index,2);assert.equal(app.media.session.position,42);assert.equal(app.media.session.state,'PAUSED');
    assert.ok(calls.some(c=>Array.isArray(c)&&c[0]==='loadPlaylist'&&c[1]===2&&c[2]===42));
    assert.equal(net.requests.filter(c=>c.source==='MEDIA').length,0);
    assert.deepEqual(app.feed.snapshot().containers.filter(c=>['watch','short_library'].includes(c.requestContext.kind)).map(c=>c.id),[container]);
    await run('STOP');assert.equal(app.feed.collection(container),null);
  }finally{app?.media.detachSurface();app?.media.dispose();Object.assign(globalThis,old);}
});
