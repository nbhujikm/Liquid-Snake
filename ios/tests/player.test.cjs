const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const template = readFileSync(__dirname + "/../app/Player.html","utf8").split("<script>")[1].split("</script>")[0];
function simulate(config) {
    const calls = [], frames = [];
    let opts, poll;
    const mock = {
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
    assert.equal(opts.playerVars.playsinline,1);
    opts.events.onReady();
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
