import SwiftUI
import UIKit

enum NavigationMotion {
    static var spring: Animation {
        .interpolatingSpring(mass:DockMotion.mass,stiffness:DockMotion.stiffness,damping:DockMotion.damping)
    }
}

// The shell keeps the reference stable. Only the navigation layer observes changes.
final class NavigationVisibility: ObservableObject {
    @Published private(set) var compact = false
    private(set) var scope = ""
    private var scroll = DockScroll()

    func bind(to key:String) {
        guard scope != key else { return }
        scope = key
        scroll = DockScroll()
        if compact { compact = false }
    }

    func observe(_ offset:CGFloat, in key:String) {
        guard key == scope else { return }
        if let next = scroll.update(offset) { compact = next }
    }
}

struct NavigationBarLayer<Panel: SwiftUI.View>: SwiftUI.View {
    @ObservedObject var visibility: NavigationVisibility
    let scope: String
    let collapsible: Bool
    let size: CGSize
    let bottom, phase: CGFloat
    @ViewBuilder var panel: (Bool) -> Panel
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some SwiftUI.View {
        let compact = collapsible && visibility.scope == scope && visibility.compact
        panel(compact)
            .padding(.bottom,bottom)
            .frame(width:size.width,height:size.height,alignment:.bottom)
            .modifier(FlightVisibility(start:0,end:0.32,phase:phase))
            .animation(reduced ? nil : NavigationMotion.spring,value:compact)
            .transaction { $0.animation = nil }
            .onAppear { visibility.bind(to:scope) }
            .onChange(of:scope) { visibility.bind(to:$0) }
    }
}

// Only visual inputs and the existing tab selection callback cross this boundary.
struct NavigationStrip: SwiftUI.View {
    let roots: [String]
    let selected: String
    let width: CGFloat
    let metrics: PanelMetrics
    let layout: PanelLayout
    let systemTabs, compact, locked, opaque: Bool
    let select: (String) -> Void

    @ViewBuilder func tab(_ index: Int, glass:Bool) -> some SwiftUI.View {
        let g = layout
        let scale = metrics.scale
        let key = roots[index]
        let left = key == "SHORTS", right = key == "SEARCH"
        let position = g.tabPosition(index,count:roots.count,key:key)
        let inset = (metrics.compactHeight-48*scale)*g.shift*(1-g.alignment)/2
        let x = position*scale + (left ? inset : right ? -inset : 0)
        let compact = g.shift > 0.45
        let active = key == selected
        let opacity = g.visibility(key,index:index)
        let ready = !systemTabs && (left || right)
        let shoulder = metrics.shoulder(g)
        let height = shoulder.height
        let span = shoulder.span
        let side:CGFloat = left ? -1 : 1
        let hit = shoulder.hitFrame(left:left,midX:width/2,midY:metrics.glassHeight/2)
        let center = (left || right) ? side*shoulder.glassCenter : x
        let title = labels[key] ?? key
        let glyph = VStack(spacing:1+g.alignment) {
            Image(systemName:symbols[key] ?? "square.grid.2x2")
                .font(.system(size:20+2*g.alignment,weight:.medium))
            Text(title).font(.caption2).lineLimit(1).minimumScaleFactor(0.65)
                .frame(height:14*g.labels).opacity(Double(g.labels)).clipped()
        }
        .frame(width:max(44,(72.8-24.8*g.shift)*scale),height:max(44,48*scale))
        .foregroundColor(active ? .blue : .primary)
        .offset(x:x-center)
        .frame(width:span,height:height)
        .contentShape(Capsule())
        if glass && (left || right) {
            Color.clear.frame(width:span,height:height)
                .modifier(ShortsGlass(opaque:opaque))
                .position(x:width/2+center,y:metrics.glassHeight/2)
                .allowsHitTesting(false).accessibilityHidden(true)
            Button { select(key) } label: {
                Color.clear.frame(width:hit.width,height:hit.height).contentShape(Circle())
            }
                .buttonStyle(RCButton(.shared))
                .accessibilityLabel(Text(compact && left ? "Shorts, раскрыть навигацию" : title))
                .accessibilityAddTraits(active ? .isSelected : [])
                .accessibilityIdentifier(left ? "shorts.sections" : "shorts.search")
                .allowsHitTesting(ready && !locked && opacity > 0.9)
                .accessibilityHidden(!ready || opacity <= 0.9)
                .position(x:hit.midX,y:hit.midY)
        } else if !glass && opacity > 0 {
            // All glyphs have a single drawing pass above the entire glass container.
            glyph
                .scaleEffect(key == "HOME" ? 1-0.36*(1-g.home) : 1)
                .opacity(Double(opacity))
                .position(x:width/2+center,y:metrics.glassHeight/2)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    var body: some SwiftUI.View {
        UIRenderTracker.active?.record(.navigation)
        let interactive = systemTabs && !locked
        let stripWidth = metrics.stripWidth(compact:compact,count:roots.count)
        return ZStack {
            // Keep UIKit and its selection lens mounted through the swipe.
            // Only the visible, settled controls may receive touches.
            RootTabStrip(roots:roots,selected:selected,compact:compact,visible:systemTabs,interactive:interactive,select:select)
                .frame(width:stripWidth,height:metrics.tabHeight)
                .offset(y:metrics.tabOffset)
                .opacity(systemTabs ? 1 : 0)
                .animation(nil,value:systemTabs)
                .allowsHitTesting(interactive)
                .accessibilityHidden(!interactive)
        }
        .frame(width:width,height:metrics.glassHeight)
        .background(GeometryReader { proxy in
            let glassWidth = metrics.glassWidth - (metrics.tabWidth-stripWidth)
            Color.clear.preference(key:NavigationBounds.self,value:proxy.frame(in:.named("display")).insetBy(dx:(width-glassWidth)/2,dy:0))
        })
    }
}
