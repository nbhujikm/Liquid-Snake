import SwiftUI
import UIKit
import LiquidSnakeCore

// Resolve the window insets once for all four layers. Changes to the dock
// never change the content proposal or the coordinate space of the mini player.
struct RootShellView<Layers: SwiftUI.View>: SwiftUI.View {
    let watch: Bool
    @ViewBuilder var layers: (CGSize,CGFloat,CGFloat,Bool,CGFloat) -> Layers

    var body: some SwiftUI.View {
        GeometryReader { proxy in
            let insets = proxy.safeAreaInsets
            let wide = watch && proxy.size.width > proxy.size.height
            let width = proxy.size.width + (wide ? insets.leading + insets.trailing : 0)
            let size = CGSize(width:width,height:proxy.size.height + insets.top + insets.bottom)
            let edge = wide ? max(insets.leading,insets.trailing) : 0
            let bottom = 4 + min(insets.bottom,size.height * 20 / 910)
            layers(size,insets.top,bottom,wide,edge)
                .coordinateSpace(name:"display")
                .offset(x:wide ? -insets.leading : 0,y:-insets.top)
        }
    }
}

private struct ChromeKey: EnvironmentKey {
    static let defaultValue = ShellChromeState()
}

extension EnvironmentValues {
    var shellChrome: ShellChromeState {
        get { self[ChromeKey.self] }
        set { self[ChromeKey.self] = newValue }
    }
}

// Chrome follows the visible route and local presentation, never the scroll offset.
struct ShellChrome: ViewModifier {
    let shorts, scrubbing, description, fullscreen: Bool
    func body(content:Content) -> some SwiftUI.View {
        let state = ShellChromeState(shorts:shorts,scrubbing:scrubbing,description:description,fullscreen:fullscreen)
        content.environment(\.shellChrome,state)
            .background(ChromeProbe(state:state).allowsHitTesting(false).accessibilityHidden(true))
    }
}

private struct ChromeProbe: UIViewRepresentable {
    let state: ShellChromeState
    func makeUIView(context:Context) -> UIView { UIView() }
    func updateUIView(_ view:UIView,context:Context) {
        view.accessibilityIdentifier = state.telemetryID
    }
}

extension SwiftUI.View {
    func chromeVisible(_ visible:Bool) -> some SwiftUI.View {
        modifier(ChromeVisibility(visible:visible))
    }
}

private struct ChromeVisibility: ViewModifier {
    let visible:Bool
    func body(content:Content) -> some SwiftUI.View {
        content.modifier(ChromeReveal(visible:visible))
            .allowsHitTesting(visible).accessibilityHidden(!visible)
    }
}

// Share the player and panel endpoints. SwiftUI interpolates changes between
// gestures without a display link, an animator delegate or a second backdrop.
struct WatchPanel: ViewModifier {
    let flight:WatchFlight
    let sample:WatchFlight.Sample
    @Namespace private var glass
    @Environment(\.accessibilityReduceTransparency) private var opaque

    func body(content:Content) -> some SwiftUI.View {
        let rect = sample.panel
        let end = max(0,flight.screen.height-flight.target.maxY)
        let ready = sample.phase == 1
        return content
            .frame(width:flight.screen.width,height:end,alignment:.top)
            .offset(y:(1-sample.phase)*end)
            .frame(width:rect.width,height:rect.height,alignment:.top)
            .clipped()
            .background {
                if #available(iOS 26.0,*), !opaque {
                    GlassEffectContainer(spacing:0) {
                        if sample.phase == 0 {
                            Color.clear.glassEffect(.regular,in:Capsule())
                                .glassEffectID("watch",in:glass)
                                .glassEffectTransition(.matchedGeometry)
                        } else {
                            Rectangle().fill(ready ? Color(uiColor:.systemBackground) : Color.clear)
                                .glassEffect(ready ? .identity : .regular,in:Rectangle())
                                .glassEffectID("watch",in:glass)
                                .glassEffectTransition(.matchedGeometry)
                        }
                    }
                } else {
                    Color(uiColor:.systemBackground)
                }
            }
            .offset(x:rect.minX,y:rect.minY)
            .allowsHitTesting(ready).accessibilityHidden(!ready)
    }
}
