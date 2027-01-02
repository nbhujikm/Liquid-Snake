"""Source guard for the native SABR target. Run from the repository root."""
import pathlib
import re

app = pathlib.Path("ios/app")
project = pathlib.Path("ios/LiquidSnake.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
screen = (app / "Screen.swift").read_text(encoding="utf-8")
host = (app / "AppHost.swift").read_text(encoding="utf-8")
log = (app / "Diagnostics.swift").read_text(encoding="utf-8")
bridge = pathlib.Path("ios/bridge/AppleHost.kt").read_text(encoding="utf-8")
movie = (app / "NativeMovie.swift").read_text(encoding="utf-8")

demo = (app / "InterfaceEmulator.swift").read_text(encoding="utf-8")
assert "app/InterfaceEmulator.swift;" in project
assert demo.count("AppleHost(") == 1 and "private let screen = Screen()" in demo
assert "host?.close()" in demo and "timer?.invalidate()" in demo
for forbidden in ("URLSession", "UserDefaults", "NativeMovie(", "AVPlayer(", "AppleLibraryServices",
                  "AppleWriteServices", "AppleAccountServices", "GoogleAccount(", "GuestVault.", "FileManager"):
    assert forbidden not in demo, forbidden
for name, source in (("Screen", screen), ("Diagnostics", log)):
    for forbidden in ("AVPlayer(", "URLSession(", "AppleHost(", "NativeMovie(",
                      "PlayerAdapter", "GuestVault.", "GoogleAccount(", "import AVFoundation"):
        assert forbidden not in source, (name, forbidden)
assert screen.count("ShortsPanel(") == screen.count("PanelDriver()") == 1
assert "transitionSurface" not in screen and "ShortsGlass(enabled:" not in screen
bars = (app / "NavigationBarLayer.swift").read_text(encoding="utf-8")
player = (app / "PlayerOverlayLayer.swift").read_text(encoding="utf-8")
shell = (app / "RootShellView.swift").read_text(encoding="utf-8")
controls = (app / "Controls.swift").read_text(encoding="utf-8")
assert screen.count("PlayerOverlayLayer(") == player.count("MovieSlot(movie:movie)") == 1
assert '.matchedGeometryEffect(id:"video"' in screen
assert screen.count("NavigationButtons(") == screen.count("GlassEffectContainer(") == 1
assert screen.count('.matchedGeometryEffect(id:"bottom",in:navigationSpace,anchor:.bottom)') == 2
dock = bars[bars.index("struct NavigationButtons"):]
compact = dock[dock.index("HStack(spacing:metrics.compactGap)"):dock.index("VStack(spacing:0)")]
assert ".glassEffectUnion(" not in bars and ".glassEffectUnion(" not in screen
assert "ForEach" not in compact and compact.count("compactButton(") == 2
assert 'compactButton("SHORTS",id:"shortsBtn")' in compact and 'compactButton("SEARCH",id:"searchBtn")' in compact
assert 'info(.shortsCompact)' in compact and '.glassEffectID("accessory",in:space)' in dock
row = dock[dock.index("private var tabBar:"):]
assert row.count(".glassEffect(") == 1 and '.glassEffectID("tabBar",in:space)' in row
assert row.count('.matchedGeometryEffect(id:"activeTabLens",in:space,isSource:false)') == 1
assert dock.count('.matchedGeometryEffect(id:"dockOrigin",in:space,anchor:.leading)') == 2
assert dock.count('.glassEffectID("accessory",in:space)') == 1
assert 'Text("👋")' in dock and 'selection.state == .farewell' in dock
driver = controls[controls.index("final class PanelDriver"):controls.index("struct VideoOrigin")]
assert driver.count("withAnimation(NavigationMotion.glass") == 1
assert "withAnimation(" not in dock and "value:selection" not in dock
assert "shortWindow:clip ? window.size : nil" in screen
assert ".frame(width:shortWindow?.width,height:shortWindow?.height,alignment:.center)" in screen
assert '.glassEffectTransition(.matchedGeometry)' in bars
assert 'ForEach(keys,id:' in bars and bars.count("Button { select(key) }") == 1
for forbidden in ("WatchFlight", "WatchVideoFlight", "WatchStage", "WatchPanel(", "RootTabStrip",
                  "DockDisclosure", "DockFarewell", "NavigationStrip(", "snapshotView("):
    assert forbidden not in screen + player + shell + bars + controls, forbidden
assert "LoadingGlass(side:mini" in screen and "page.commentPreview" in screen
start = movie[movie.index("private func start(_ ticket:"):]
assert start.index("languagePolicy(av)") < start.index("av.replaceCurrentItem(with:item)")
assert "audioQueue.async" in movie and "guard !manualAudio" in movie
assert screen.count("ui.attach(") == screen.count("ui.detach(") == 1
assert "model.record(" not in screen
assert host.count("NativeMovie()") == movie.count("AVPlayer(playerItem:") == 1
assert not (app / "Player.html").exists() and not (app / "Movie.swift").exists()
assert "NativePlayerAdapter(" in bridge and "WebPlayer" not in bridge
assert "app/Movie.swift;" not in project and "app/Player.html;" not in project
assert "app/Sabr.swift;" not in project and "app/LocalHLS.swift;" not in project
assert "PilotStreams.resolve(network,video)" in bridge and "network.watchPage(" not in bridge
for symbol in ("Delivery(", "LocalHLS(", "PlaybackSource(", "SabrSession("):
    assert symbol not in movie, symbol
for name in ("AppHost", "NativeMovie", "PilotPlayback", "PlaybackWire", "Screen", "GoogleAccount", "Diagnostics", "NonBlockingAlertOverlay", "SystemPlayback", "LocalHLSBridge"):
    assert f"app/{name}.swift;" in project, name
assert not re.search(r"HttpsReply\((400|503),\s*\"\"", bridge)
assert not re.search(r"host\.reply\(.*status:\s*(400|503)", host)
for name in ("AppHost", "GuestPolicy", "NativeMovie", "PilotPlayback", "PlaybackWire", "LocalHLS", "Sabr", "Screen", "Diagnostics"):
    location = pathlib.Path("ios/tests/legacy") if name in ("LocalHLS", "Sabr") else app
    assert "Bearer " not in (location / (name + ".swift")).read_text(encoding="utf-8"), name
assert "TabView(selection:" not in screen + bars
assert "UITabBar(" not in screen + bars
assert "bar.frame = bounds" not in screen
assert "routePickerViewWillBeginPresentingRoutes" in screen and "routePickerViewDidEndPresentingRoutes" in screen
assert "let canHide = !playerOptions && !choosingOutput" in screen
assert "PlayerWindow" not in screen and ".popover(isPresented:$playerOptions" not in screen
assert "button.showsMenuAsPrimaryAction = true" in screen and "button.menu = UIMenu(" in screen
assert "willDisplayMenuFor configuration" in screen and "willEndFor configuration" in screen
assert "PlayerSettings(model:model,presenting:$playerOptions)" in screen
assert "WatchDiscussion(model:model)" in screen
google = (app / "GoogleAccount.swift").read_text(encoding="utf-8")
assert "select_account consent" not in google and "existingAccess(for:channelID)" in google
assert google.index("existingAccess(for:channelID)") < google.index("try await authorize(verifier")
assert "channel == channelID" in google and "kSecAttrAccessibleWhenUnlockedThisDeviceOnly" in google
print("SABR source boundaries passed")
