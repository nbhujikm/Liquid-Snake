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
