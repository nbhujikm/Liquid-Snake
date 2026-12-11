import test from 'node:test';
import assert from 'node:assert/strict';
import { YouTubeIframeEngine } from '../src/media/youtube-iframe-engine.mjs';

test('IFrame adapter mutes before loading and reports actual player events', async () => {
  const previousYT = globalThis.YT;
  const previousLocation = globalThis.location;
  const events = [];
  let player;
  globalThis.location = {origin:'http://localhost:8080'};
  globalThis.YT = {Player:class {
    constructor(_surface, options) {
      this.options = options;
      this.id = options.videoId;
      this.position = 0;
      this.duration = 120;
      this.actions = [];
      player = this;
      queueMicrotask(() => options.events.onReady());
    }
    mute() { this.actions.push('mute'); }
    loadVideoById({videoId, startSeconds}) {
      this.actions.push('load');
      this.id = videoId; this.position = startSeconds;
      queueMicrotask(() => this.options.events.onStateChange({data:1}));
    }
    getVideoData() { return {video_id:this.id}; }
    getCurrentTime() { return this.position; }
    getDuration() { return this.duration; }
    pauseVideo() { this.actions.push('pause'); this.options.events.onStateChange({data:2}); }
    playVideo() { this.actions.push('resume'); this.options.events.onStateChange({data:1}); }
    seekTo(value) { this.position=value; }
    stopVideo() { this.actions.push('stop'); }
    destroy() { this.actions.push('destroy'); }
  }};
  try {
    const engine = new YouTubeIframeEngine(event => events.push(event));
    engine.mount({isConnected:true,parentElement:{isConnected:false}});
    const started = await engine.load('dQw4w9WgXcQ', 12);
    assert.equal(started.state, 'PLAYING');
    assert.equal(started.position, 12);
    assert.deepEqual(player.actions.slice(0,3), ['mute','mute','load']);
    engine.pause(); engine.seek(30); engine.resume();
    assert.deepEqual(events.map(event=>event.state), ['PLAYING','PAUSED','PLAYING']);
    assert.equal(engine.snapshot().position, 30);
    engine.destroy();
    assert.ok(player.actions.includes('destroy'));
  } finally {
    globalThis.YT = previousYT;
    globalThis.location = previousLocation;
  }
});

test('cancelled generations cannot resolve a new load or deliver stale events for the same video', async () => {
  const oldYT=globalThis.YT, oldLocation=globalThis.location;
  const players=[], events=[];
  globalThis.location={origin:'http://localhost:8080'};
  globalThis.YT={Player:class {
    constructor(_, options) {this.options=options;this.id=options.videoId;players.push(this);}
    mute() {}
    loadVideoById({videoId}) {this.id=videoId;}
    getVideoData() {return {video_id:this.id};}
    getDuration() {return 19;}
    getCurrentTime() {return 0;}
    destroy() {this.destroyed=true;}
    emit(code) {this.options.events.onStateChange({data:code});}
  }};
  const engine=new YouTubeIframeEngine(e=>events.push(e));
  engine.mount({isConnected:true,parentElement:{isConnected:false}});
  try {
    const first=engine.load('jNQXAC9IVRw');
    const firstRejected=assert.rejects(first,/superseded/);
    await Promise.resolve();
    const old=players[0];
    const second=engine.load('jNQXAC9IVRw');
    await firstRejected;await Promise.resolve();
    const current=players[1];
    old.options.events.onReady();old.emit(1);old.options.events.onError({data:100});
    assert.deepEqual(events,[]);assert.equal(old.destroyed,true);
    current.options.events.onReady();current.emit(1);
    assert.equal((await second).state,'PLAYING');
    old.emit(2);assert.deepEqual(events.map(e=>e.state),['PLAYING']);
    const controller=new AbortController();
    const third=engine.load('dQw4w9WgXcQ',0,controller.signal);
    const aborted=assert.rejects(third,/abort/i);
    controller.abort();await aborted;await Promise.resolve();
    assert.equal(players.length,2);assert.equal(engine.player,null);
  } finally {engine.destroy();globalThis.YT=oldYT;globalThis.location=oldLocation;}
});
