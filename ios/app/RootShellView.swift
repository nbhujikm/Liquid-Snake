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

// Observe scroll thresholds here, outside the feed and playback clock.
struct ShellChrome: ViewModifier {
    @ObservedObject var visibility: NavigationVisibility
    let scope: String
    let shorts, scrubbing, description, fullscreen, collapsible: Bool
    func body(content:Content) -> some SwiftUI.View {
        let collapse = collapsible && visibility.scope == scope ? visibility.progress : 0
        let state = ShellChromeState(shorts:shorts,scrubbing:scrubbing,description:description,
                                     fullscreen:fullscreen,collapse:collapse)
        content.environment(\.shellChrome,state)
            .background(ChromeProbe(state:state).allowsHitTesting(false).accessibilityHidden(true))
            .onAppear { visibility.bind(to:scope) }
            .onChange(of:scope) { visibility.bind(to:$0) }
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
    @Environment(\.accessibilityReduceMotion) private var reduced
    func body(content:Content) -> some SwiftUI.View {
        content.opacity(visible ? 1 : 0).allowsHitTesting(visible).accessibilityHidden(!visible)
            .animation(reduced ? nil : NavigationMotion.spring,value:visible)
    }
}
