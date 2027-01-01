import SwiftUI
import UIKit

enum NavigationMotion {
    static var glass: Animation {
        if #available(iOS 17.0,*) { return .spring(duration:0.4,bounce:0.25) }
        return .spring()
    }
    static var openWatch: Animation {
        if #available(iOS 17.0,*) { return .smooth(duration:0.34) }
        return .easeInOut(duration:0.34)
    }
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
    @MainActor @ViewBuilder func navigationGlass(_ id:String, group:String, in space:Namespace.ID) -> some SwiftUI.View {
        if #available(iOS 26.0,*) {
            self.glassEffect(.regular.interactive(),in:Capsule())
                .glassEffectID(id,in:space)
                .glassEffectUnion(id:group,namespace:space)
                .glassEffectTransition(.matchedGeometry)
        } else {
            self.background(.regularMaterial,in:Capsule())
        }
    }
}

struct NavigationButtons: SwiftUI.View {
    let keys:[String]
    let selected:String
    let compact:Bool
    let metrics:PanelMetrics
    let space:Namespace.ID
    let select:(String) -> Void

    var body:some SwiftUI.View {
        HStack(spacing:0) {
            ForEach(keys,id:\.self) { key in
                Button { select(key) } label: {
                    VStack(spacing:2) {
                        Image(systemName:symbols[key] ?? "square.grid.2x2")
                            .font(.system(size:21,weight:.medium))
                            .symbolVariant(selected == key ? .fill : .none)
                            .dockSymbol()
                        if !compact {
                            Text(labels[key] ?? key).font(.caption2.weight(.medium))
                                .lineLimit(1).minimumScaleFactor(0.75)
                        }
                    }
                    .foregroundStyle(selected == key ? Color.accentColor : Color.primary)
                    .frame(minWidth:compact ? metrics.compactHeight : 44,
                           maxWidth:compact ? metrics.compactHeight : .infinity)
                    .frame(height:compact ? metrics.compactHeight : metrics.glassHeight)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .navigationGlass(key,group:compact ? "button."+key : "tabs",in:space)
                .accessibilityIdentifier("tab."+key)
                .accessibilityLabel(labels[key] ?? key)
                .accessibilityAddTraits(selected == key ? .isSelected : [])
                .accessibilityHint(key == "SHORTS" && selected == key ?
                    (compact ? "Раскрыть навигацию" : "Свернуть навигацию") : "")
                if compact && key == "SHORTS" { Spacer(minLength:0) }
            }
        }
        .frame(width:metrics.glassWidth)
    }
}
