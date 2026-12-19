const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const template = readFileSync(__dirname + "/../app/Player.html","utf8").split("<script>")[1].split("</script>")[0];
function simulate(config) {
    const calls = [], frames = [];
    let opts, poll;
    const iframe = {};
    const mock = {
        getIframe: () => iframe,
        getPlaylist: () => config.list ? ["a","b"] : null,
        getPlaylistIndex: () => config.index,
        getVideoUrl: () => "https://www.youtube.com/watch?v=b",
        getPlayerState: () => 1,
        getCurrentTime: () => 7.5,
        getDuration: () => 91
    };
    for (const op of ["cuePlaylist","loadVideoById","playVideo","pauseVideo","seekTo","nextVideo","previousVideo"]) {
        mock[op] = (...args) => calls.push([op,...args]);
    }
    const context = vm.createContext({
        URL, setInterval: f => { poll = f; }, clearInterval: () => { poll = null; },
        webkit:{messageHandlers:{playback:{postMessage: f => frames.push(f)}}},
        YT:{Player: function (_,options) { opts = options; return mock; }}
    });
    vm.runInContext(template.replace("__CONFIG__",JSON.stringify(config)), context);
    context.onYouTubeIframeAPIReady();
    assert.equal(opts.playerVars.controls,0);
    assert.equal(opts.playerVars.fs,0);
    assert.equal(opts.videoId,config.list ? undefined : config.video);
    assert.equal(opts.playerVars.playsinline,1);
    assert.equal(opts.playerVars.disablekb,1);
    opts.events.onReady();
    assert.equal(iframe.tabIndex,-1);
    assert.equal(iframe.referrerPolicy,"origin");
    poll();
    return { calls, frames, control:context.control, events:opts.events };
}
test("single video, time updates, transport and errors", () => {
    const {calls,frames,control,events} = simulate({video:"b",seconds:7});
    assert.equal(calls[0][0],"loadVideoById");
    assert.equal(calls[0][1].videoId,"b");
    assert.equal(frames[0].time,7.5);
    assert.equal(frames[0].video,"b");
    control("seek",12);
    control("pause");
    control("play");
    assert.deepEqual(calls.slice(1),[["seekTo",12,true],["pauseVideo"],["playVideo"]]);
    events.onError({data:153});
    events.onStateChange({data:1});
    assert.equal(frames.at(-1).code,-153);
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

test("inline script prepares only videos in an embed, including replacements", () => {
    const file = readFileSync(__dirname + "/../app/Movie.swift","utf8");
    const script = file.split('let inlineVideo = """')[1].split('"""')[0];
    const element = () => ({
        nodeType:1, localName:"video", controls:true, attrs:new Set(),
        hasAttribute(k) { return this.attrs.has(k); },
        setAttribute(k) { this.attrs.add(k); }
    });
    const first = element(), second = element();
    let notify;
    const env = {location:new URL("https://www.youtube.com/watch?v=x"),
        document:{head:{appendChild() {}},createElement:()=>({}),documentElement:{nodeType:1,querySelectorAll:() => [first]}},
        MutationObserver:class { constructor(f) { notify = f; } observe() {} }};
    vm.runInNewContext(script,env);
    assert.equal(first.controls,true);
    env.location = new URL("https://www.youtube.com/embed/x");
    vm.runInNewContext(script,env);
    notify([{type:"childList",addedNodes:[second]}]);
    for (const v of [first,second]) {
        assert.ok(v.attrs.has("playsinline") && v.attrs.has("webkit-playsinline"));
        assert.equal(v.controls,false);
    }
    second.controls = true;
    notify([{type:"attributes",target:second}]);
    assert.equal(second.controls,false);
});
