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

struct NavigationButtons<Accessory: SwiftUI.View>: SwiftUI.View {
    let keys:[String]
    let selection:DockSelection
    let metrics:PanelMetrics
    let space:Namespace.ID
    let blocked:Bool
    let select:(String) -> Void
    @ViewBuilder let accessory:(DockState) -> Accessory
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body:some SwiftUI.View {
        Group {
            if selection.state == .shortsCompact {
                HStack(spacing:metrics.compactGap) {
                    compactButton("SHORTS",id:"shortsBtn")
                        .matchedGeometryEffect(id:"dockOrigin",in:space,anchor:.leading)
                    info(.shortsCompact)
                    compactButton("SEARCH",id:"searchBtn")
                }
                .padding(.bottom,metrics.compactBottom)
            } else {
                VStack(spacing:0) {
                    if selection.state == .shortsExpanded || selection.state == .farewell {
                        info(selection.state)
                            .padding(.bottom,metrics.gap)
                            .transition(.asymmetric(insertion:.identity,
                                removal:.move(edge:.bottom).combined(with:.opacity)))
                    }
                    tabBar
                        .matchedGeometryEffect(id:"dockOrigin",in:space,anchor:.leading)
                        .frame(width:metrics.glassWidth,alignment:.leading)
                        .zIndex(1)
                }
            }
        }
        .frame(width:metrics.glassWidth,alignment:.leading)
        .environment(\.layoutDirection,.leftToRight)
    }

    private func button<Label:SwiftUI.View>(_ key:String,@ViewBuilder label:() -> Label) -> some SwiftUI.View {
        Button { select(key) } label: { label() }
            .buttonStyle(.plain)
            .disabled(blocked)
            .accessibilityHidden(blocked)
            .accessibilityIdentifier("tab."+key)
            .accessibilityLabel(labels[key] ?? key)
            .accessibilityAddTraits(selection.key == key ? .isSelected : [])
            .accessibilityHint(key == "SHORTS" && selection.state == .shortsCompact ? "Раскрыть навигацию" :
                (key == "SHORTS" && selection.state == .shortsExpanded ? "Свернуть навигацию" : ""))
    }

    @ViewBuilder private func icon(_ key:String) -> some SwiftUI.View {
        let symbol = Image(systemName:symbols[key] ?? "square.grid.2x2")
            .font(.system(size:21,weight:.medium))
            .symbolVariant(selection.key == key ? .fill : .none)
            .dockSymbol()
            .frame(height:22)
        if key == "SEARCH" {
            symbol.matchedGeometryEffect(id:"searchSymbol",in:space,properties:.position,anchor:.trailing)
        } else { symbol }
    }

    @ViewBuilder private func compactButton(_ key:String,id:String) -> some SwiftUI.View {
        let control = button(key) {
            icon(key)
                .foregroundStyle(selection.key == key ? Color.accentColor : Color.primary)
                .frame(width:metrics.compactHeight,height:metrics.compactHeight)
                .contentShape(Circle())
        }
        if #available(iOS 26.0,*) {
            control.glassEffect(.regular.interactive(),in:Circle())
                .glassEffectID(id,in:space)
                .glassEffectTransition(.matchedGeometry)
        } else {
            control.background(.regularMaterial,in:Circle())
        }
    }

    @ViewBuilder private func info(_ state:DockState) -> some SwiftUI.View {
        let box = metrics.accessory(expanded:state == .shortsExpanded)
        let farewell = state == .farewell
        let content = ZStack {
            if farewell {
                Text("👋").font(.title2).accessibilityHidden(true)
                    .transition(.opacity)
            } else {
                accessory(state)
                    .frame(width:box.width,height:box.height)
                    .clipped()
                    .transition(.asymmetric(insertion:.opacity,removal:.opacity.animation(
                        reduced ? nil : .easeOut(duration:0.08))))
            }
        }
        .frame(width:farewell ? box.height : box.width,height:box.height)
        .clipShape(Capsule())
        .allowsHitTesting(!farewell)
        if #available(iOS 26.0,*) {
            content.glassEffect(.regular.interactive(),in:Capsule())
                .glassEffectID("accessory",in:space)
                .glassEffectTransition(.matchedGeometry)
        } else {
            content.background(.regularMaterial,in:Capsule())
        }
    }

    @ViewBuilder private var tabBar:some SwiftUI.View {
        let row = HStack(spacing:0) {
            ForEach(keys,id:\.self) { key in
                button(key) {
                    VStack(spacing:2) {
                        icon(key)
                        Text(labels[key] ?? key).font(.caption2.weight(.medium))
                            .lineLimit(1).minimumScaleFactor(0.75).frame(height:12)
                    }
                    .foregroundStyle(selection.key == key ? Color.accentColor : Color.primary)
                    .frame(width:key == "SEARCH" ? metrics.compactHeight : nil)
                    .frame(width:metrics.tabWidth(count:keys.count),height:metrics.glassHeight,
                           alignment:key == "SEARCH" ? .trailing : .center)
                    .contentShape(Rectangle())
                }
                .matchedGeometryEffect(id:selection.key == key ? "activeTabLens" : "tab."+key,in:space)
            }
        }
        .background {
            // One persistent lens follows the selected button, behind all labels.
            Capsule()
                .fill(Color(uiColor:.secondarySystemFill))
                .padding(4)
                .matchedGeometryEffect(id:"activeTabLens",in:space,isSource:false)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .frame(maxWidth:.infinity,alignment:.leading)
        if #available(iOS 26.0,*) {
            row.glassEffect(.regular.interactive(),in:Capsule())
                .glassEffectID("tabBar",in:space)
                .glassEffectTransition(.matchedGeometry)
        } else {
            row.background(.regularMaterial,in:Capsule())
        }
    }
}
