const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const template = readFileSync(__dirname + "/../app/Player.html","utf8").split("<script>")[1].split("</script>")[0];
function simulate(config) {
    const calls = [], frames = [];
    let opts, poll, retry, delay;
    const listeners = {};
    const iframe = {};
    const mock = {
        getIframe: () => iframe,
        getPlaylist: () => config.list ? ["a","b"] : null,
        getPlaylistIndex: () => config.index,
        getVideoUrl: () => "https://www.youtube.com/watch?v=b",
        getPlayerState: () => config.state ?? 1,
        getCurrentTime: () => config.time ?? 7.5,
        getDuration: () => 91
    };
    for (const op of ["cuePlaylist","loadPlaylist","cueVideoById","loadVideoById","playVideo","pauseVideo","seekTo","nextVideo","previousVideo"]) {
        mock[op] = (...args) => calls.push([op,...args]);
    }
    const context = vm.createContext({
        URL, setInterval: f => { poll = f; }, clearInterval: () => { poll = null; },
        document:{hidden:false}, addEventListener:(name,fn) => { listeners[name]=fn; },
        setTimeout:(fn,ms) => { retry=fn; delay=ms; return 1; }, clearTimeout:() => { retry=null; },
        webkit:{messageHandlers:{playback:{postMessage: f => frames.push(f)}}},
        YT:{Player: function (_,options) { opts = options; return mock; }}
    });
    vm.runInContext(template.replace("__CONFIG__",JSON.stringify(config)), context);
    context.onYouTubeIframeAPIReady();
    assert.equal(opts.playerVars.controls,1);
    assert.equal(opts.playerVars.fs,1);
    assert.equal(opts.videoId,config.list ? undefined : config.video);
    assert.equal(opts.playerVars.playsinline,1);
    assert.equal(opts.playerVars.disablekb,0);
    opts.events.onReady();
    assert.equal(iframe.tabIndex,0);
    assert.equal(iframe.referrerPolicy,"origin");
    if (!config.prepare) poll();
    return { calls, frames, document:context.document, control:context.control, events:opts.events, delay, listeners,
        tick:()=>poll?.(), timeout:()=>{ const f=retry; retry=null; f?.(); } };
}
test("single video, time updates, transport and errors", () => {
    const {calls,frames,control,events} = simulate({video:"b",seconds:7});
    assert.deepEqual(calls,[["seekTo",7,true],["playVideo"]]);
    assert.equal(frames[0].time,7.5);
    assert.equal(frames[0].video,"b");
    control("seek",12);
    control("pause");
    control("play");
    assert.deepEqual(calls.slice(2),[["seekTo",12,true],["pauseVideo"],["playVideo"]]);
    events.onError({data:153});
    events.onStateChange({data:1});
    assert.equal(frames.at(-1).code,-153);
});
test("only retry an unconfirmed, visible single-video launch once", () => {
    for (const seconds of [0,19.5]) {
        const session=simulate({video:"b",seconds,state:3});
        assert.equal(session.delay,seconds ? 2800 : 2000);
        session.timeout();
        session.timeout();
        assert.equal(session.calls.filter(([op])=>op==="playVideo").length,2);
        assert.equal(session.calls.some(([op])=>op==="loadVideoById"),false);
        assert.equal(session.frames.some(f=>f.code===1),false);
    }
});
test("confirmation, user pause, departure and rejection cancel the startup retry", () => {
    for (const stop of [s=>s.events.onStateChange({data:1}),s=>s.control("pause"),
            s=>s.listeners.pagehide(),s=>s.events.onAutoplayBlocked(),s=>s.events.onError({data:150})]) {
        const s=simulate({video:"b",seconds:0,state:3});
        stop(s);
        s.timeout();
        assert.equal(s.calls.filter(([op])=>op==="playVideo").length,1);
    }
});
test("hiding the page cancels pending retries without pausing active playback", () => {
    for (const state of [1,3]) {
        const s = simulate({video:"b",seconds:0,state});
        s.document.hidden = true;
        s.listeners.visibilitychange();
        s.timeout();
        s.tick();
        assert.deepEqual(s.calls,[["playVideo"]]);
        assert.equal(s.frames.at(-1).code,state);
    }
});
test("old positions after seek cannot rewind the UI, and sampling resumes", () => {
    const config={video:"b",seconds:0};
    const s=simulate(config);
    s.control("seek",42);
    s.events.onStateChange({data:3});
    s.tick();
    assert.equal(s.frames.at(-1).time,42);
    config.time=42.25;
    s.tick();
    assert.equal(s.frames.at(-1).time,42.25);
    s.control("seek",2);
    s.tick(); s.tick(); s.tick();
    assert.equal(s.frames.at(-1).time,42.25);
});
test("paused restoration is cued without starting playback", () => {
    const s=simulate({video:"b",seconds:22.5,state:5,paused:true});
    s.timeout();
    assert.equal(s.calls.length,1);
    assert.equal(s.calls[0][0],"cueVideoById");
    assert.equal(s.calls[0][1].startSeconds,22.5);
});
test("prepared Short remains silent until promoted and starts once", () => {
    const s=simulate({video:"b",seconds:0,prepare:true,state:5});
    assert.deepEqual(s.calls.map(c=>c[0]),["cueVideoById"]);
    s.events.onStateChange({data:5});
    assert.equal(s.frames[0].prepared,"b");
    s.control("play");
    assert.equal(s.calls.length,1);
    s.control("activate");
    s.control("activate");
    assert.equal(s.calls.filter(c=>c[0]==="playVideo").length,1);
    s.events.onStateChange({data:1});
    assert.equal(s.frames.at(-1).video,"b");
    s.timeout();
    assert.equal(s.calls.length,2);
});
test("a delayed cue can be promoted even if the iframe omitted the cue callback", () => {
    const state = {video:"b",seconds:0,prepare:true,state:-1};
    const s=simulate(state);
    s.tick();
    assert.equal(s.frames.length,0);
    state.state=5;
    s.tick();
    s.events.onStateChange({data:5});
    assert.equal(s.frames.length,1);
    assert.equal(s.frames[0].prepared,"b");
    assert.deepEqual(s.calls.map(c=>c[0]),["cueVideoById"]);
    s.control("activate");
    assert.equal(s.calls.filter(c=>c[0]==="playVideo").length,1);
});
test("paused playlist preserves index and uses provider navigation", () => {
    const {calls,frames,control} = simulate({list:"abc",index:1,paused:true,seconds:2});
    assert.equal(calls[0][0],"cuePlaylist");
    assert.equal(calls[0][1].index,1);
    assert.equal(frames[0].length,2);
    control("previous");
    control("next");
    assert.deepEqual(calls.slice(1),[["previousVideo"],["nextVideo"]]);
});

test("provider controls remain accessible and PiP reflects the embed's actual state", () => {
    const swift = readFileSync(__dirname + "/../app/Movie.swift","utf8");
    const html = readFileSync(__dirname + "/../app/Player.html","utf8");
    assert.doesNotMatch(html,/pointer-events:\s*none|<body inert/);
    const code = swift.split('let mediaPage = """')[1].split('"""')[0];
    const handlers = {}, frames = [];
    class HTMLVideoElement {}
    const document = { hidden:true, visibilityState:"hidden", addEventListener(name,f){handlers[name]=f;} };
    const env = {document, HTMLVideoElement, location:new URL("https://www.youtube.com/"),
        window:{webkit:{messageHandlers:{playback:{postMessage:m=>frames.push(m)}}}}};
    vm.runInNewContext(code,env);
    assert.equal(Object.keys(handlers).length,0);
    env.location = new URL("https://www.youtube.com/embed/test");
    vm.runInNewContext(code,env);
    const video = Object.assign(new HTMLVideoElement(),{videoWidth:1280,videoHeight:720});
    handlers.playing({type:"playing",target:video});
    assert.equal(document.hidden,true);
    assert.equal(document.visibilityState,"hidden");
    assert.equal(handlers.visibilitychange,undefined);
    video.webkitPresentationMode = "picture-in-picture";
    handlers.webkitpresentationmodechanged({target:video});
    handlers.resize({target:new HTMLVideoElement()});
    video.webkitPresentationMode = "inline";
    handlers.webkitpresentationmodechanged({target:video});
    assert.deepEqual(frames.map(f=>f.pip),[false,true,false]);
    assert.equal(frames[0].width,1280);
});

test("embed chrome is hidden by default and released for the settings mode", () => {
    const swift = readFileSync(__dirname + "/../app/Movie.swift","utf8");
    const code = swift.split('let presentation = """')[1].split('"""')[0];
    let css;
    const document = {createElement:()=>({}), head:{appendChild(node){css=node.textContent;}}};
    vm.runInNewContext(code,{document, location:new URL("https://www.youtube.com/embed/test")});
    assert.match(css,/html:not\(\[data-ls-controls\]\)/);
    assert.match(css,/ytp-chrome-bottom/);
    assert.match(css,/ad-showing/);
    assert.doesNotMatch(css,/caption/);
});
