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

struct DockFarewell: SwiftUI.View, Animatable {
    let metrics:PanelMetrics
    let namespace:Namespace.ID
    let reduced:Bool
    var remaining:CGFloat
    var animatableData:CGFloat {
        get { remaining }
        set { remaining = newValue }
    }

    var body:some SwiftUI.View {
        if let drop = metrics.farewell(remaining:remaining,reduced:reduced), drop.opacity > 0 {
            Color.clear.frame(width:drop.width,height:drop.height)
                .overlay {
                    if drop.handOpacity > 0 {
                        Text("✋").font(.system(size:24.5*metrics.scale))
                            .rotationEffect(.radians(Double(drop.angle)),anchor:UnitPoint(x:0.5,y:0.8))
                            .scaleEffect(reduced ? 1 : 0.64+0.36*drop.handOpacity)
                            .opacity(Double(drop.handOpacity))
                    }
                }
                .dockGlass("accessory",namespace:namespace)
                .offset(y:drop.centerY).opacity(Double(drop.opacity))
                .allowsHitTesting(false).accessibilityHidden(true)
                .transition(.identity)
        }
    }
}

// Only the system strip owns the full set of tabs, labels and selection lens.
struct NavigationStrip: SwiftUI.View {
    let roots: [String]
    let selected: String
    let metrics: PanelMetrics
    let layout: PanelMetrics.Disclosure
    let edge: PanelMetrics.EdgeSplit?
    let locked: Bool
    let namespace: Namespace.ID
    let select: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced

    private func side(_ key:String, index:Int) -> some SwiftUI.View {
        let left = key == "SHORTS"
        let inset = 8*metrics.scale
        let pitch = (metrics.glassWidth-2*inset)/CGFloat(roots.count)
        let slot = left ? index : roots.count-1-index
        let shift = inset+(CGFloat(slot)+0.5)*pitch-metrics.compactHeight/2
        let width = edge?.sideDiameter ?? (left ? layout.leadingWidth : layout.searchWidth)
        let outset = (edge?.halfWidth ?? metrics.glassWidth/2)-metrics.glassWidth/2
        return Button { select(key) } label: {
            Image(systemName:symbols[key] ?? "square.grid.2x2")
                .font(.system(size:21,weight:.medium)).dockSymbol()
                .opacity(edge?.iconsDocked == false ? 0 : 1)
                .frame(width:metrics.compactHeight,height:metrics.compactHeight)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(left ? Color.accentColor : Color.primary)
        .offset(x:(left ? 1 : -1)*shift*layout.iconShift,y: -6*layout.iconShift)
        .frame(width:width,height:edge?.sideDiameter ?? layout.height,
               alignment:edge != nil ? .center : left ? .leading : .trailing)
        .dockGroup().dockGlass(key,namespace:namespace)
        .offset(x:left ? -outset : outset)
        .accessibilityLabel(Text(left ? "Shorts, раскрыть навигацию" : "Поиск"))
        .accessibilityIdentifier(left ? "shorts.sections" : "shorts.search")
        .accessibilityAddTraits(left ? .isSelected : [])
    }

    // A single non-interactive row carries the glyphs across the moving glass.
    // At the ends UIKit and the two compact buttons take over at the same centres.
    private func movingIcons(_ split:PanelMetrics.EdgeSplit) -> some SwiftUI.View {
        ForEach(roots.indices,id:\.self) { index in
            let key = roots[index]
            let pinned = key == "SHORTS" || key == "SEARCH"
            let home = key == "HOME"
            let visible:CGFloat = pinned ? 1 : home ? split.home : split.labels
            let active = key == (split.phase < 0.2 ? selected : "SHORTS")
            VStack(spacing:1) {
                Image(systemName:symbols[key] ?? "square.grid.2x2")
                    .font(.system(size:21,weight:.medium))
                Text(labels[key] ?? key).font(.caption2).lineLimit(1).minimumScaleFactor(0.65)
                    .frame(height:14*split.labels).clipped().opacity(Double(split.labels))
            }
            .foregroundStyle(active ? Color.accentColor : Color.primary)
            .frame(width:metrics.glassWidth/CGFloat(roots.count),height:split.player.height-8)
            .background {
                if active { Capsule().fill(Color.primary.opacity(0.09*Double(split.labels))) }
            }
            .scaleEffect(home ? 0.64+0.36*split.home : 1)
            .blur(radius:pinned || home ? 0 : 6.5*(1-split.labels))
            .opacity(Double(visible))
            .offset(x:split.iconX(key,index:index,count:roots.count))
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }

    var body: some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.navigation)
        let compact = layout.tabs < 0.5 && edge?.iconsDocked != false
        ZStack {
            if layout.tabs < 1 {
                ZStack {
                    if let index = roots.firstIndex(of:"SHORTS") {
                        side("SHORTS",index:index).frame(width:metrics.glassWidth,alignment:.leading)
                    }
                    if let index = roots.firstIndex(of:"SEARCH") {
                        side("SEARCH",index:index).frame(width:metrics.glassWidth,alignment:.trailing)
                    }
                }
                .opacity(Double(1-layout.tabs))
                .allowsHitTesting(compact).accessibilityHidden(!compact)
                .transition(.identity)
            }
            if let edge, !edge.iconsDocked { movingIcons(edge).transition(.identity) }
            if layout.tabs > 0 {
                RootTabStrip(roots:roots,selected:selected,interactive:!locked && !compact,select:select)
                    .frame(width:metrics.tabWidth,height:metrics.tabHeight)
                    .offset(y:metrics.tabOffset)
                    .dockGroup()
                    .animation(reduced ? nil : NavigationMotion.selection,value:selected)
                    .opacity(Double(layout.tabs))
                    .allowsHitTesting(!compact).accessibilityHidden(compact)
                    .transition(.identity)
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
