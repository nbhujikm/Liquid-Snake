const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync, existsSync} = require("node:fs");
const {join} = require("node:path");
const read = file => readFileSync(join(__dirname,"..",file),"utf8");

test("the native player is the sole device engine", () => {
    const movie = read("app/NativeMovie.swift");
    const adapter = read("bridge/NativePlayerAdapter.kt");
    const host = read("bridge/AppleHost.kt");
    assert.equal(existsSync(join(__dirname,"../bridge/WebPlayer.kt")), false);
    assert.doesNotMatch(movie + adapter, /WKWebView|iframe_api|WebSurface|evaluateJavaScript/);
    assert.match(host, /NativePlayerAdapter\(surface/);
    assert.match(movie, /host\?\.requestSession\(/);
    assert.match(movie, /index:playlistIndex/);
    assert.doesNotMatch(adapter, /surface\.send\("(next|previous)"/);
});

test("diagnostic card uses no system presentation or full-screen hit target", () => {
    const card = read("app/NonBlockingAlertOverlay.swift");
    assert.doesNotMatch(card, /UIAlertController|\.alert\(|ignoresSafeArea|Color\.clear/);
    assert.match(card, /width:270/);
    assert.match(card, /cornerRadius:14,style:\.continuous/);
    assert.match(card, /\.regularMaterial/);
    assert.match(card, /event\.summary/);
    assert.match(read("app/Screen.swift"), /NonBlockingAlertOverlay\(request:logNotice/);
});
