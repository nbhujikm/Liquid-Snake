import SwiftUI
import UIKit

enum NavigationMotion {
    static var selection: Animation {
        if #available(iOS 17.0,*) { return .snappy(duration:0.28,extraBounce:0.04) }
        return .spring()
    }
    static var spring: Animation {
        if #available(iOS 17.0,*) { return .smooth(duration:0.30) }
        return .spring()
    }
    static func release(_ points:CGFloat, remaining:CGFloat) -> Animation {
        if #available(iOS 17.0,*) {
            return .interpolatingSpring(.smooth(duration:0.30),
                                        initialVelocity:DockMotion.velocity(points,distance:remaining))
        }
        return spring
    }
}

extension SwiftUI.View {
    @ViewBuilder func accessoryTextTransition() -> some SwiftUI.View {
        if #available(iOS 17.0,*) { self.contentTransition(.opacity).geometryGroup() }
        else if #available(iOS 16.0,*) { self.contentTransition(.opacity) }
        else { self }
    }

    @ViewBuilder func dockSymbol() -> some SwiftUI.View {
        if #available(iOS 17.0,*) { self.contentTransition(.symbolEffect(.replace)) }
        else { self }
    }
}

struct ChromeReveal: ViewModifier {
    let visible:Bool
    @Environment(\.accessibilityReduceMotion) private var reduced
    func body(content:Content) -> some SwiftUI.View {
        content.scaleEffect(visible || reduced ? 1 : 0.94)
            .opacity(visible ? 1 : 0)
            .animation(reduced ? nil : NavigationMotion.selection,value:visible)
    }
}

extension SwiftUI.View {
    @ViewBuilder func systemTabVisibility(hidden:Bool) -> some SwiftUI.View {
        if #available(iOS 18.0,*) {
            toolbarVisibility(hidden ? .hidden : .visible,for:.tabBar)
        } else if #available(iOS 16.0,*) {
            toolbar(hidden ? .hidden : .visible,for:.tabBar)
        } else { self }
    }

    @ViewBuilder func shortsAccessory<Accessory:SwiftUI.View>(visible:Bool,minimize:Bool,
        @ViewBuilder content:@escaping () -> Accessory) -> some SwiftUI.View {
        if #available(iOS 26.1,*) {
            tabBarMinimizeBehavior(minimize ? .onScrollDown : .never)
                .tabViewBottomAccessory(isEnabled:visible) { content() }
        } else { self }
    }
}
