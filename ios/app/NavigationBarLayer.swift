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
    @ViewBuilder func dockGroup() -> some SwiftUI.View {
        if #available(iOS 17.0,*) { self.geometryGroup() }
        else { self }
    }

    @ViewBuilder func dockSymbol() -> some SwiftUI.View {
        if #available(iOS 17.0,*) { self.contentTransition(.symbolEffect(.replace)) }
        else { self }
    }

    @ViewBuilder func dockGlass(_ id:String, namespace:Namespace.ID) -> some SwiftUI.View {
        if #available(iOS 26.0,*) {
            self.glassEffect(.regular.interactive(),in:Capsule())
                .glassEffectID(id,in:namespace)
                .glassEffectTransition(.matchedGeometry)
        } else { self.controlGlass(Capsule()) }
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

struct NavigationBarLayer<Panel: SwiftUI.View>: SwiftUI.View {
    let size: CGSize
    let bottom:CGFloat
    let hidden:Bool
    @ViewBuilder var panel: () -> Panel

    var body: some SwiftUI.View {
        panel()
            .padding(.bottom,bottom)
            .frame(width:size.width,height:size.height,alignment:.bottom)
            .opacity(hidden ? 0 : 1)
            .animation(nil,value:hidden)
    }
}

// UIKit owns selection, reselection, VoiceOver and the interactive lens.
// SwiftUI only switches between the full strip and the two Shorts controls.
struct NavigationStrip: SwiftUI.View {
    let roots: [String]
    let selected: String
    let metrics: PanelMetrics
    let compact, locked: Bool
    let namespace: Namespace.ID
    let select: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced

    private func side(_ key:String) -> some SwiftUI.View {
        let left = key == "SHORTS"
        return Button { select(key) } label: {
            Image(systemName:symbols[key] ?? "square.grid.2x2")
                .font(.system(size:21,weight:.medium)).dockSymbol()
                .frame(width:metrics.compactHeight,height:metrics.compactHeight)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(left ? Color.accentColor : Color.primary)
        .dockGroup().dockGlass(key,namespace:namespace)
        .accessibilityLabel(Text(left ? "Shorts, раскрыть навигацию" : "Поиск"))
        .accessibilityIdentifier(left ? "shorts.sections" : "shorts.search")
        .accessibilityAddTraits(left ? .isSelected : [])
    }

    var body: some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.navigation)
        ZStack {
            if compact {
                HStack(spacing:0) {
                    if roots.contains("SHORTS") { side("SHORTS") }
                    Spacer(minLength:0)
                    if roots.contains("SEARCH") { side("SEARCH") }
                }
                .frame(width:metrics.glassWidth,height:metrics.glassHeight)
                .transition(reduced ? .identity : .scale(scale:0.94).combined(with:.opacity))
            } else {
                RootTabStrip(roots:roots,selected:selected,interactive:!locked,select:select)
                    .frame(width:metrics.tabWidth,height:metrics.tabHeight)
                    .offset(y:metrics.tabOffset)
                    .dockGroup()
                    .animation(reduced ? nil : NavigationMotion.selection,value:selected)
                    .transition(reduced ? .identity : .scale(scale:0.94,anchor:.leading).combined(with:.opacity))
            }
        }
        .frame(width:metrics.glassWidth,height:metrics.glassHeight)
        .background(GeometryReader { proxy in
            Color.clear.preference(key:NavigationBounds.self,value:proxy.frame(in:.named("display")))
        })
        .allowsHitTesting(!locked)
        .accessibilityHidden(locked)
    }
}
