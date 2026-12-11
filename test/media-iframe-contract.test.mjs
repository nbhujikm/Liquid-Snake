import test from 'node:test';
import assert from 'node:assert/strict';
import { Net } from './support/demo-net.mjs';

test('browser MEDIA confirms playback only from engine events and does not request a direct stream', async () => {
  const oldDocument=globalThis.document, oldLocation=globalThis.location, oldYT=globalThis.YT;
  let player;
  const loads=[];
  globalThis.document={};
  globalThis.location={origin:'http://localhost:8080'};
  globalThis.YT={Player:class {
    constructor(_slot, options) {
      this.options=options; this.id=options.videoId; this.position=0;
      player=this;
      queueMicrotask(()=>options.events.onReady());
    }
    mute() { this.muted=true; }
    loadVideoById({videoId,startSeconds}) {
      assert.equal(this.muted,true);
      loads.push({videoId,startSeconds});
      this.id=videoId;this.position=startSeconds;
      queueMicrotask(()=>this.emit(5));
    }
    emit(data) { this.options.events.onStateChange({data}); }
    getVideoData() { return {video_id:this.id}; }
    getCurrentTime() { return this.position; }
    getDuration() { return 120; }
    pauseVideo() { this.emit(2); }
    playVideo() { this.emit(1); }
    seekTo(position) { this.position=position; }
    stopVideo() {}
    destroy() {}
  }};
  class CountingNet extends Net {
    sources=[];
    request(source,...args) {this.sources.push(source);assert.ok(['FEED','SEARCH'].includes(source),'MEDIA must not call NET');return super.request(source,...args);}
  }
  let app;
  try {
    const {createApplication}=await import('../src/application.mjs');
    const net=new CountingNet();
    app=await createApplication({getItem:()=>null,setItem:()=>{}},net);
    app.media.attachSurface({isConnected:true,parentElement:{isConnected:false}});
    const launched=await app.control.activate(app.control.snapshot().commands.find(c=>c.action==='PLAY'&&c.contentId==='VID1'));
    assert.equal(launched.accepted,true);
    assert.equal(app.media.session.state,'PAUSED');
    assert.ok(net.sources.every(source=>['FEED','SEARCH'].includes(source)));
    assert.ok(app.control.snapshot().commands.some(c=>c.action==='SEEK'));
    player.emit(1);
    assert.equal(app.media.session.state,'PLAYING');
    player.position=3;
    await new Promise(resolve=>setTimeout(resolve,550));
    assert.equal(app.media.session.position,3);
    assert.equal(app.media.execute('PAUSE').accepted,true);
    assert.equal(app.media.session.state,'PAUSED');
    assert.equal(app.media.execute('SEEK',42).accepted,true);
    assert.equal(player.position,42);
    const command=(action,id)=>app.control.snapshot().commands.find(c=>c.action===action&&(!id||c.contentId===id));
    const run=(action,id,value)=>app.control.activate(command(action,id),value);
    const oldSession=app.media.session.sessionId;
    if(command('BACK')) await run('BACK');
    await run('SHORTS');
    assert.equal(app.media.session.kind,'short');
    assert.equal(app.media.session.id,'SHORT1');
    await run('NEXT');
    assert.equal(app.media.session.id,'SHORT2');
    await run('HOME');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(app.media.session.id,'VID1');
    assert.equal(app.media.session.sessionId,oldSession);
    assert.equal(app.media.session.state,'PAUSED');
    assert.equal(app.media.session.position,42);
    assert.deepEqual(loads.map(x=>x.videoId),['VID1','SHORT1','SHORT2','VID1']);
    assert.equal(loads.at(-1).startSeconds,42);
    await run('STOP');
    assert.equal(app.media.session,null);
    assert.equal((await run('PLAY','VID1')).accepted,true);
    assert.equal(loads.length,5);
    assert.ok(net.sources.every(source=>['FEED','SEARCH'].includes(source)));
  } finally {
    app?.media.detachSurface();
    app?.media.dispose();
    globalThis.document=oldDocument;
    globalThis.location=oldLocation;
    globalThis.YT=oldYT;
  }
});
