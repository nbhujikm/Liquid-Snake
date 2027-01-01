import SwiftUI
import UIKit

enum NavigationMotion {
    // Motion II uses the main spring at 0.30 × 0.85 speed for the edge split.
    static let edgeSplit = Animation.spring(response:0.698,dampingFraction:0.74,blendDuration:0.08)
    static let disclosure = Animation.spring(response:0.36,dampingFraction:0.78,blendDuration:0.08)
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

    @ViewBuilder func dockGlass(_ id:String, namespace:Namespace.ID, union:String? = nil) -> some SwiftUI.View {
        if #available(iOS 26.0,*) {
            self.glassEffect(.regular.interactive(),in:Capsule())
                .glassEffectUnion(id:union,namespace:namespace)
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
    let opacity:CGFloat
    @ViewBuilder var panel: () -> Panel

    var body: some SwiftUI.View {
        panel()
            .padding(.bottom,bottom)
            .frame(width:size.width,height:size.height,alignment:.bottom)
            .opacity(Double(opacity))
    }
}

struct DockDisclosure<Layers: SwiftUI.View>: SwiftUI.View, Animatable {
    let metrics:PanelMetrics
    var presence, position:CGFloat
    @ViewBuilder var layers:(PanelMetrics.Disclosure?,PanelMetrics.EdgeSplit?) -> Layers

    var animatableData:AnimatablePair<CGFloat,CGFloat> {
        get { AnimatablePair(presence,position) }
        set { presence = newValue.first; position = newValue.second }
    }
    var body:some SwiftUI.View {
        // Exchange native controls only when their positions coincide. Clamp the
        // spring tail so it cannot briefly reinsert the transition after settling.
        let progress = min(1,max(0,presence))+max(0,position)
        let full = progress <= 0.02
        let edge = !full && progress < 0.98 ? metrics.edgeSplit(at:progress) : nil
        ZStack { layers(full ? nil : metrics.disclosure(at:max(0,progress-1)),edge) }
    }
}

// Keep the departing glass in the same container as the lower row.
struct DockFarewell<Layers: SwiftUI.View>: SwiftUI.View, Animatable {
    let metrics:PanelMetrics
    let reduced, leaving:Bool
    var remaining:CGFloat
    @ViewBuilder var layers:(PanelMetrics.Farewell?) -> Layers
    var animatableData:CGFloat {
        get { remaining }
        set { remaining = newValue }
    }
    var body:some SwiftUI.View {
        layers(leaving ? metrics.farewell(remaining:remaining,reduced:reduced) : nil)
    }
}

struct NavigationStrip: SwiftUI.View {
    let roots:[String]
    let selected:String
    let metrics:PanelMetrics
    let layout:PanelMetrics.Disclosure
    let edge:PanelMetrics.EdgeSplit?
    let namespace:Namespace.ID
    let native, locked:Bool
    let select:(String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced

    private func item(_ index:Int, center:CGFloat) -> some SwiftUI.View {
        let key = roots[index]
        let left = key == "SHORTS", right = key == "SEARCH"
        let pinned = left || right
        let pitch = (metrics.glassWidth-16*metrics.scale)/CGFloat(roots.count)
        let slot = (CGFloat(index)-CGFloat(roots.count-1)/2)*pitch
        let start = (left ? -1 : 1)*(metrics.glassWidth-metrics.compactHeight)/2
        let x = edge?.iconX(key,index:index,count:roots.count) ??
            (pinned ? start+(slot-start)*layout.iconShift : slot)
        let title = edge?.labels ?? layout.tabs
        let fade = key == "HOME" ? edge?.home ?? title : title
        let visible:CGFloat = pinned ? 1 : fade
        let compact = layout.tabs < 0.5
        let active = key == selected
        let enabled = !locked && (compact ? pinned && edge?.iconsDocked != false : true)
        let name = labels[key] ?? key
        return Button { select(key) } label: {
            VStack(spacing:title) {
                Image(systemName:symbols[key] ?? "square.grid.2x2")
                    .font(.system(size:21,weight:.medium))
                Text(name).font(.caption2).lineLimit(1).minimumScaleFactor(0.65)
                    .frame(height:14*title).clipped().opacity(Double(title))
            }
            .foregroundStyle(active ? Color.accentColor : Color.primary)
            .frame(width:metrics.compactHeight+(pitch-metrics.compactHeight)*title,
                   height:max(44,layout.height-8))
            .background {
                if active { Capsule().fill(Color.primary.opacity(0.09*Double(title))) }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .scaleEffect(key == "HOME" && edge != nil ? 0.64+0.36*fade : 1)
        .blur(radius:pinned || key == "HOME" || edge == nil ? 0 : 6.5*(1-title))
        .opacity(Double(visible))
        .allowsHitTesting(enabled).accessibilityHidden(!enabled)
        .accessibilityLabel(Text(compact && left ? "Shorts, раскрыть навигацию" : name))
        .accessibilityIdentifier(compact && pinned ? (left ? "shorts.sections" : "shorts.search") : "tab."+key)
        .accessibilityAddTraits(active ? .isSelected : [])
        .offset(x:x-center)
    }

    // The group owns one effect. Its labels are foreground content even while
    // the two ends are joined. Search keeps its own identity all the way through.
    private var buttons:some SwiftUI.View {
        let half = edge?.halfWidth ?? metrics.glassWidth/2
        let left = edge?.sideDiameter ?? layout.leadingWidth
        let right = edge?.sideDiameter ?? layout.searchWidth
        let height = edge?.sideDiameter ?? layout.height
        let joined = edge == nil && left+right >= metrics.glassWidth
        let union:String? = joined ? "tabs" : nil
        return ZStack {
            ZStack {
                ForEach(roots.indices,id:\.self) { index in
                    if roots[index] != "SEARCH" {
                        item(index,center:left/2-half)
                    }
                }
            }
            .frame(width:left,height:height)
            .dockGlass("SHORTS",namespace:namespace,union:union)
            .offset(x:left/2-half)
            if let index = roots.firstIndex(of:"SEARCH") {
                item(index,center:half-right/2)
                    .frame(width:right,height:height)
                    .dockGlass("SEARCH",namespace:namespace,union:union)
                    .offset(x:half-right/2)
            }
        }
    }

    var body:some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.navigation)
        ZStack {
            if native {
                RootTabStrip(roots:roots,selected:selected,interactive:!locked,select:select)
                    .frame(width:metrics.tabWidth,height:metrics.tabHeight)
                    .offset(y:metrics.tabOffset)
                    .animation(reduced ? nil : NavigationMotion.selection,value:selected)
                    .allowsHitTesting(!locked).accessibilityHidden(locked)
                    .transition(.identity)
            } else {
                buttons.transition(.identity)
            }
        }
        .frame(width:metrics.glassWidth,height:metrics.glassHeight)
        .background(GeometryReader { proxy in
            Color.clear.preference(key:NavigationBounds.self,value:proxy.frame(in:.named("display")))
        })
    }
}
