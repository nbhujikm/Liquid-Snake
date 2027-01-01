import SwiftUI
import UIKit
import LiquidSnakeCore

// Transform one mounted surface. Only the endpoint or finger position changes.
struct WatchVideoFlight: ViewModifier {
    let target, video: CGRect
    func body(content:Content) -> some SwiftUI.View {
        content
            .contentShape(Rectangle())
            .scaleEffect(x:video.width/max(1,target.width),y:video.height/max(1,target.height),anchor:.topLeading)
            .offset(x:video.minX-target.minX,y:video.minY-target.minY)
    }
}

private struct MovieSlot: UIViewRepresentable {
    let movie: UIView
    func makeUIView(context: Context) -> UIView { movie }
    func updateUIView(_ view: UIView, context: Context) {}
}

// This overlay owns gestures only. It never attaches a second playback surface.
private struct WatchGestures: UIViewRepresentable {
    let page: ApplePage
    let model: Presentation
    let tap: () -> Void
    @SwiftUI.Binding var zoom: CGFloat
    @SwiftUI.Binding var boosting: Bool

    final class Coordinator: NSObject {
        var view: WatchGestures
        private var original: (String,Double)?
        private var startScale: CGFloat = 1
        private var lastSeek: (String,TimeInterval,Double)?
        init(_ view: WatchGestures) { self.view = view }
        @objc func single() { view.tap() }
        @objc func double(_ gesture:UITapGestureRecognizer) {
            guard let layer = gesture.view, let page = view.model.page, page.sessionKey == view.page.sessionKey,
                  let seek = page.action("SEEK"), page.duration > 0 else { return }
            let x = gesture.location(in:layer).x/max(1,layer.bounds.width)
            guard x < 0.4 || x > 0.6 else { view.tap(); return }
            let now = ProcessInfo.processInfo.systemUptime
            var initial = view.model.clock.seconds
            if let last = lastSeek, last.0 == page.sessionKey, now-last.1 < 0.75 { initial = last.2 }
            let target = max(0,min(page.duration,initial+(x < 0.4 ? -10 : 10)))
            lastSeek = (page.sessionKey,now,target)
            view.model.perform(seek,seconds:target)
        }
        @objc func pinch(_ gesture:UIPinchGestureRecognizer) {
            if gesture.state == .began { startScale = view.zoom }
            if gesture.state == .changed { view.zoom = min(3,max(1,startScale*gesture.scale)) }
            if gesture.state == .cancelled { view.zoom = startScale }
        }
        @objc func hold(_ gesture:UILongPressGestureRecognizer) {
            switch gesture.state {
            case .began:
                guard let page = view.model.page, page.playing, page.sessionKey == view.page.sessionKey,
                      let rate = page.action("MEDIA.RATE") else { return }
                original = (page.sessionKey,page.playerMenu.rate)
                view.model.perform(rate,text:"2")
                view.boosting = true
            case .ended,.failed,.cancelled: release()
            default: break
            }
        }
        func release() {
            guard let (key,rate) = original else { return }
            original = nil
            view.boosting = false
            if let page = view.model.page, page.sessionKey == key {
                view.model.perform(page.action("MEDIA.RATE"),text:String(rate))
            }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context:Context) -> UIView {
        let area = UIView()
        let handler = context.coordinator
        let single = UITapGestureRecognizer(target:handler,action:#selector(Coordinator.single))
        let twice = UITapGestureRecognizer(target:handler,action:#selector(Coordinator.double(_:)))
        twice.numberOfTapsRequired = 2
        single.require(toFail:twice)
        area.addGestureRecognizer(single)
        area.addGestureRecognizer(twice)
        area.addGestureRecognizer(UIPinchGestureRecognizer(target:handler,action:#selector(Coordinator.pinch(_:))))
        area.addGestureRecognizer(UILongPressGestureRecognizer(target:handler,action:#selector(Coordinator.hold(_:))))
        return area
    }
    func updateUIView(_ uiView:UIView,context:Context) { context.coordinator.view = self }
    static func dismantleUIView(_ uiView:UIView,coordinator:Coordinator) { coordinator.release() }
}

// A stable surface slot with only the current presentation and local gestures.
struct PlayerOverlayLayer<ShortDrag: Gesture, Move: Gesture, Extras: SwiftUI.View, Controls: SwiftUI.View>: SwiftUI.View {
    let page: ApplePage
    let movie, preview: UIView
    let previewKey: String
    let width, height: CGFloat
    let short, mini, shown, full: Bool
    let reservedBottom: CGFloat
    let offset: CGFloat
    let landing: Bool
    let landingImage: String?
    let next, previous: AppleCard?
    let poster: String?
    @Environment(\.accessibilityReduceMotion) private var reduced
    let shortDrag: ShortDrag
    let move: Move
    let model: Presentation
    @SwiftUI.Binding var locked: Bool
    @State private var zoom: CGFloat = 1
    @State private var boosting = false
    let tap: () -> Void
    @Environment(\.shellChrome) private var chrome
    @ViewBuilder var extras: () -> Extras
    @ViewBuilder var controls: () -> Controls

    var body: some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.playerOverlay)
        ZStack {
            MovieSlot(movie:movie)
                .scaleEffect(page.watch && !mini ? zoom : 1)
                .allowsHitTesting(false).accessibilityHidden(true)
                .frame(width:width,height:height)
                .offset(y:offset)
            if short {
                // Keep a waiting clip draggable, even before its surface has a first frame.
                let confirmed = page.playingShort && page.activeKey == page.viewedKey && page.pendingKey.isEmpty
                if !landing && !confirmed, let card = page.current {
                    Artwork(demoKey:card.key,source:card.imageURL)
                        .frame(width:width,height:height).offset(y:offset)
                        .allowsHitTesting(false)
                }
                // Mount both neighbours before the gesture. All slots move by the same offset.
                if let next {
                    ZStack {
                        Artwork(demoKey:next.key,source:next.imageURL)
                        MovieSlot(movie:preview)
                            .opacity(previewKey == next.key ? 1 : 0)
                    }.frame(width:width,height:height).offset(y:offset+height)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
                if let previous {
                    Artwork(demoKey:previous.key,source:previous.imageURL)
                        .frame(width:width,height:height).offset(y:offset-height)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
                if let image = landingImage {
                    Artwork(source:image).frame(width:width,height:height)
                        .allowsHitTesting(false).accessibilityHidden(true).transition(.opacity)
                }
            }
        }
        .frame(width:width,height:height)
        .background(Color.black).clipped().contentShape(Rectangle())
        .overlay {
            if page.watch && !full && !mini && model.frameVideo != page.viewedKey && !page.viewedKey.isEmpty {
                Artwork(demoKey:page.viewedKey,source:poster.flatMap { $0.isEmpty ? nil : $0 } ?? page.current?.imageURL ?? "")
                    .frame(width:width,height:height)
                    .transition(.opacity).allowsHitTesting(false)
            }
        }
        .animation(short || reduced ? nil : NavigationMotion.spring,value:model.frameVideo == page.viewedKey)
        .gesture(move,including:mini ? .gesture : .subviews)
        .gesture(TapGesture().onEnded { tap() },including:mini ? .gesture : .subviews)
        .overlay(alignment:.top) {
            // The video fills the screen. Its gestures end above the visible controls.
            if short && chrome.mode != .expandedDescription {
                Color.clear.frame(width:width,height:max(0,height-reservedBottom))
                    .contentShape(Rectangle())
                    .gesture(shortDrag.exclusively(before: TapGesture().onEnded { tap() }))
                    .accessibilityElement()
                    .accessibilityLabel("Пауза")
                    .accessibilityIdentifier("shorts.tapToPause")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { tap() }
                    .accessibilityHidden(!page.playing || page.action("PAUSE") == nil)
            }
        }
        .overlay {
            if page.watch && !mini && !locked {
                WatchGestures(page:page,model:model,tap:tap,zoom:$zoom,boosting:$boosting)
                    .id(page.sessionKey)
                if boosting { Text("2×").font(.headline).foregroundColor(.white).padding().controlGlass(Capsule()).allowsHitTesting(false) }
            }
        }
        .overlay(alignment:.bottomTrailing) { extras().modifier(ContextVisibility()) }
        .overlay {
            if locked && page.watch && !mini {
                Glyph(name:"lock.open",title:"Разблокировать") { locked = false }
                    .foregroundColor(.white).padding(12).controlGlass(Capsule())
            } else { controls().chromeVisible(!short || chrome.mode != .expandedDescription) }
        }
        .onChange(of:page.sessionKey) { _ in zoom = 1; boosting = false; locked = false }
    }
}
