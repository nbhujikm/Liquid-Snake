import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

#if canImport(UIKit)
import SwiftUI
import UIKit

final class ControlHold: ObservableObject {
    static let shared = ControlHold()
    @Published var active = false
}

// While a control is held, keep additional fingers out of that interaction. UIKit
// keeps routing that finger to its original view, including outside its bounds.
final class InteractionWindow: UIWindow {
    static weak var current: InteractionWindow?
    private var first: UITouch?
    private var pressed: Bool {
        get { ControlHold.shared.active }
        set { if ControlHold.shared.active != newValue { ControlHold.shared.active = newValue } }
    }
    private var blockedPans: [UIPanGestureRecognizer] = []
    static var holdingControl: Bool { current?.pressed == true }

    override func motionEnded(_ motion:UIEvent.EventSubtype, with event:UIEvent?) {
        if motion == .motionShake && isKeyWindow { UILayoutTelemetry.copySnapshot(in:self) }
        super.motionEnded(motion,with:event)
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        // At initial hit-testing UIKit may not yet include the new touch in allTouches.
        if pressed, event?.type == .touches, let first,
           first.phase != .ended && first.phase != .cancelled {
            return self
        }
        return super.hitTest(point,with:event)
    }

    override func sendEvent(_ event: UIEvent) {
        guard event.type == .touches, let touches = event.allTouches else {
            super.sendEvent(event)
            return
        }
        if first == nil, let touch = touches.first(where: { $0.phase == .began && $0.type == .direct && $0.window === self }) {
            first = touch
            pressed = false
            var view = touch.view
            while let item = view {
                if item is UIControl || item is UITextView {
                    claimControl(exclusive:item is UISlider || item is UISwitch)
                    break
                }
                view = item.superview
            }
        }
        super.sendEvent(event)
        if let first, first.phase == .ended || first.phase == .cancelled {
            releaseTouch()
        }
    }

    func claimControl(exclusive: Bool = false) {
        guard let touch = first else { return }
        if exclusive {
            pressed = true
            freezeScrolls(for:touch)
            return
        }
        guard !pressed else { return }
        pressed = true
        // A quick flick on a card should still scroll. Once held, prevent an
        // ancestor pan from taking over, keeping the control's own drag intact.
        let start = touch.location(in:self)
        DispatchQueue.main.asyncAfter(deadline:.now() + 0.20) { [weak self, weak touch] in
            guard let self, let touch, self.first === touch, self.pressed else { return }
            let point = touch.location(in:self)
            guard hypot(point.x-start.x,point.y-start.y) < 8 else { return }
            self.freezeScrolls(for:touch)
        }
    }

    func freezeForBackGesture() {
        guard let first else { return }
        freezeScrolls(for:first,includingActive:true)
    }

    private func freezeScrolls(for touch: UITouch,includingActive:Bool = false) {
        var view = touch.view
        while let item = view {
            if let pan = (item as? UIScrollView)?.panGestureRecognizer,
               pan.isEnabled && (includingActive || pan.state == .possible) {
                pan.isEnabled = false
                blockedPans.append(pan)
            }
            view = item.superview
        }
    }

    func releaseTouch() {
        first = nil
        // Allow the recognizers for this touch to finish before clearing the hold.
        DispatchQueue.main.async { [weak self] in
            if self?.first == nil { self?.pressed = false }
        }
        for pan in blockedPans { pan.isEnabled = true }
        blockedPans.removeAll()
    }
}

// The normalized damped response from RC.4 prototype/js/core/physics.mjs.
@available(iOS 17.0, *)
private struct ControlEase: CustomAnimation {
    let seconds: Double
    func animate<V:VectorArithmetic>(value: V, time: TimeInterval, context: inout AnimationContext<V>) -> V? {
        guard time < seconds else { return nil }
        let t = 7 * max(time,0) / seconds
        var result = value
        result.scale(by:(1-(1+t)*exp(-t))/(1-8*exp(-7.0)))
        return result
    }
}

enum RCMotion {
    static func control(_ seconds:Double) -> Animation {
        if #available(iOS 17.0, *) { return Animation(ControlEase(seconds:seconds)) }
        return .timingCurve(0.4,0,0.2,1,duration:seconds)
    }
    static func ease(_ x:CGFloat) -> CGFloat {
        let t = min(1,max(0,x))
        return t*t*(3-2*t)
    }
}

extension View {
    // One system corner policy for cards, thumbnails and presentation surfaces.
    @ViewBuilder func snakeCorners(_ enabled:Bool = true) -> some View {
        if !enabled { self }
        else if #available(iOS 26.0,*) {
            self.clipShape(ConcentricRectangle(uniformTopCorners:.concentric(minimum:16),
                                               uniformBottomCorners:.concentric(minimum:16)))
        } else { self.clipShape(RoundedRectangle(cornerRadius:16,style:.continuous)) }
    }
    @ViewBuilder func controlGlass<S:Shape>(_ shape:S) -> some View {
#if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            self.glassEffect(.regular.interactive(),in:shape)
        } else {
            self.background(.regularMaterial,in:shape)
        }
#else
        self.background(.regularMaterial,in:shape)
#endif
    }
}

// Grouped controls use the glass of their single shared surface.
struct RCButton: ButtonStyle {
    enum Surface { case capsule, circle, shared }
    @Environment(\.plainFeed) private var plainFeed
    let surface:Surface
    @Environment(\.accessibilityReduceMotion) private var reduced
    init(_ surface:Surface = .capsule) { self.surface = surface }
    func makeBody(configuration:Configuration) -> some View {
        styled(configuration.label)
            .onChange(of:configuration.isPressed) { down in
                if down { InteractionWindow.current?.claimControl() }
            }
            .brightness(configuration.isPressed ? -0.08 : 0)
            .animation(reduced ? nil : RCMotion.control(configuration.isPressed ? 0.10 : 0.16),value:configuration.isPressed)
    }
    @ViewBuilder private func styled(_ label:Configuration.Label) -> some View {
        switch plainFeed ? Surface.shared : surface {
        case .circle: label.controlGlass(Circle())
        case .capsule: label.controlGlass(Capsule())
        case .shared: label
        }
    }
}

#endif

// Keep the first Short's position as the anchor for a two-by-two shelf.
// Pagination can fill a partial shelf without moving the other cards.
func feedGroups(count:Int, grouped:Bool, isShort:(Int)->Bool) -> [[Int]] {
    var groups = [[Int]]()
    var shelf:Int?
    for i in 0..<count {
        guard isShort(i) else {
            groups.append([i])
            if !grouped { shelf = nil }
            continue
        }
        if let index = shelf {
            groups[index].append(i)
            if grouped && groups[index].count == 4 { shelf = nil }
        } else {
            shelf = groups.count
            groups.append([i])
        }
    }
    return groups
}

// The full and pinned headers share one avatar. Its centre tracks the row
// until the row reaches the navigation buttons, then moves to the safe area.
struct ChannelHeaderLayout {
    // Normalise the resting offset to zero. Stop invalidating the header
    // beyond its docking point, even when scrolling through a long channel.
    static func offset(y:CGFloat,inset:CGFloat,width:CGFloat,top:CGFloat) -> CGFloat {
        let value = y + inset
        guard value.isFinite else { return 0 }
        return min(max(top+68,width*0.56)+136-top-54,value)
    }

    let cover,progress,side,gap:CGFloat
    let center:CGPoint
    init(width:CGFloat,top:CGFloat,hasBanner:Bool,scroll:CGFloat,reduced:Bool) {
        cover = hasBanner ? max(top+68,width*0.56) : top+56
        let move = panelEase((scroll-cover+top+20)/78)
        let p:CGFloat = reduced ? (move > 0.5 ? 1 : 0) : move
        progress = p
        side = 100-64*p
        gap = max(0,cover+136-scroll-top-54)
        center = CGPoint(x:68+(width/2-68)*p,y:max(top+27,(cover+68-scroll)*(1-p)+(top+27)*p))
    }
}

enum DockMotion {
    // Feed scroll and mini-player release reach 95% in 0.240 s.
    static let mass = 0.9
    static let stiffness = 148.09
    static let damping = 17.09

    static func constrained(_ origin:CGPoint, to travel:CGRect) -> CGPoint {
        CGPoint(x:min(travel.maxX,max(travel.minX,origin.x)),
                y:min(travel.maxY,max(travel.minY,origin.y)))
    }
}

struct ShellChromeState: Equatable, Sendable {
    enum Mode: String, CaseIterable, Sendable {
        case standard, shorts, scrubbing, expandedDescription, fullscreenPlayer
    }
    let mode: Mode
    let collapseProgress: CGFloat
    var telemetryID:String { "shell."+mode.rawValue+(compact ? ".compact" : "") }
    init(shorts:Bool = false, scrubbing:Bool = false, description:Bool = false,
         fullscreen:Bool = false, collapse:CGFloat = 0) {
        mode = description ? .expandedDescription : scrubbing ? .scrubbing :
            fullscreen ? .fullscreenPlayer : shorts ? .shorts : .standard
        collapseProgress = mode == .standard ? min(1,max(0,collapse)) : 0
    }
    var showsActions:Bool { mode == .standard || mode == .shorts }
    var showsFeed:Bool { mode == .standard }
    var compact:Bool { collapseProgress >= 1 }
}

struct DockScroll {
    private var anchor: CGFloat = 0
    private var compact = false
    private(set) var progress:CGFloat = 0

    mutating func update(_ offset:CGFloat) -> Bool? {
        guard offset.isFinite else { return nil }
        let y = max(0,offset)
        if compact {
            anchor = max(anchor,y)
            progress = max(0,1-(anchor-y)/12)
            guard y == 0 || anchor-y >= 12 else { return nil }
        } else {
            anchor = min(anchor,y)
            progress = min(1,(y-anchor)/24)
            guard y-anchor >= 24 else { return nil }
        }
        compact.toggle()
        progress = compact ? 1 : 0
        anchor = y
        return compact
    }
}

private struct PanelSpring {
    var x: CGFloat = 0
    var velocity: CGFloat = 0

    mutating func step(_ goal: CGFloat, _ dt: CGFloat, speed: CGFloat = 0.30,
                       stiffness: CGFloat = 1120, damping: CGFloat = 47) {
        let h = min(dt,0.032)*speed/6
        for _ in 0..<6 {
            velocity += ((goal-x)*stiffness - velocity*damping)*h/0.9
            x += velocity*h
        }
        if abs(x-goal) < 0.00015 && abs(velocity) < 0.005 {
            self = PanelSpring(x:goal)
        }
    }
}

func panelEase(_ value: CGFloat) -> CGFloat {
    let t = min(1,max(0,value))
    return t*t*(3-2*t)
}

// UITabBar's frame includes transparent margins. Keep the visible glass
// centred at y = 0 and convert the motion model to points around that axis.
enum ShortsPlacement: Int, CaseIterable {
    case above = 1, overlap, drawer
    static let key = "shorts.placement"
    static func resolve(_ raw:Int) -> ShortsPlacement { ShortsPlacement(rawValue:raw) ?? .above }
    static var saved: ShortsPlacement { resolve(UserDefaults.standard.integer(forKey:key)) }
    func store(in defaults:UserDefaults = .standard) -> Bool {
        defaults.set(rawValue,forKey:Self.key)
        return defaults.integer(forKey:Self.key) == rawValue
    }
    var title: String {
        switch self { case .above: return "Над панелью"; case .overlap: return "С перекрытием"; case .drawer: return "Внизу" }
    }
}

func capsuleFraction(_ x:CGFloat,_ bounds:CGRect) -> Double {
    Double(min(1,max(0,(x-bounds.minX)/max(1,bounds.width))))
}

struct CapsuleTravel {
    let limit: CGFloat
    let intermediate: Bool
    var step: CGFloat { intermediate ? min(52,0.55*limit) : 0 }
    func description(_ y:CGFloat) -> CGFloat { min(1,max(0,(y-step)/max(1,limit-step))) }
    func target(_ y:CGFloat, velocity:CGFloat) -> CGFloat {
        let predicted = y+velocity*0.36
        return [0,step,limit].min { abs($0-predicted) < abs($1-predicted) } ?? 0
    }
}

struct PanelMetrics {
    let tabWidth: CGFloat
    let glassWidth: CGFloat
    let tabHeight: CGFloat
    let glassHeight: CGFloat
    let tabOffset: CGFloat
    let baseline: CGFloat

    init(width: CGFloat, floating: Bool) {
        tabWidth = min(440,width)
        // Measured on the standalone iOS 26 tab strip, including its
        // transparent bottom margin. Earlier versions use an edge-to-edge bar.
        glassWidth = max(1,tabWidth - (floating ? 42 : 0))
        tabHeight = floating ? 68 : 49
        glassHeight = floating ? 62 : 49
        tabOffset = floating ? 11 : 0
        baseline = floating ? 37 : glassHeight/2
    }

    var scale: CGFloat { glassWidth/380 }
    var rowHeight: CGFloat { max(44,46*scale) }
    var gap: CGFloat { 7 }
    var rise: CGFloat { (glassHeight+rowHeight)/2 + gap }
    var compactHeight: CGFloat { max(44,48*scale) }
    var dockHeight: CGFloat { baseline + glassHeight/2 }
    var mergeDistance: CGFloat {
        // At narrow widths a 44 pt target uses some of the nominal 18 unit gap.
        min(6*scale,max(0,66*scale-compactHeight-1))
    }
    func stripWidth(compact:Bool,count:Int) -> CGFloat {
        guard compact else { return tabWidth }
        return min(tabWidth,max(tabWidth-48,tabWidth-glassWidth+CGFloat(count)*44))
    }

    // Both shoulders travel the same distance. Only the glass stretches.
    // Hit targets stay at the outside ends instead of spanning other controls.
    struct Shoulder {
        let edge, height, span: CGFloat
        var glassCenter: CGFloat { edge-span/2 }
        func hitFrame(left:Bool,midX:CGFloat,midY:CGFloat) -> CGRect {
            // Derive the leading edge directly, so a flush target starts at exactly zero.
            CGRect(x:left ? midX-edge : midX+edge-height,y:midY-height/2,width:height,height:height)
        }
    }
    func shoulder(_ g:PanelLayout) -> Shoulder {
        let expansion = panelEase((2*g.radius-48)/12)
        let handoff = panelEase(g.nativeBlend/PanelLayout.handoff)
        let height = g.edgePhase == nil
            ? compactHeight+(glassHeight-compactHeight)*(expansion+(1-expansion)*handoff)
            : max(44,2*g.radius*scale)
        let outer = min(tabWidth/2,(g.right+g.radius)*scale)
        let edge = outer + (glassWidth/2-outer)*handoff
        return Shoulder(edge:edge,height:height,span:height)
    }
    func accessoryClear(_ g:PanelLayout, systemTabs:Bool) -> Bool {
        let player = playerFrame(g,overSystemBar:systemTabs)
        let side = shoulder(g)
        let rim = systemTabs ? glassHeight : side.height
        return player.centerY + player.height/2 <= -rim/2 ||
            (!systemTabs && player.width/2 <= side.edge-side.height)
    }
    var highEdge: CGFloat { baseline + rise + rowHeight/2 + gap }
    func railEdge(_ placement: ShortsPlacement, pitch:CGFloat) -> CGFloat {
        placement == .overlap ? max(baseline+compactHeight/2+gap,highEdge-gap-pitch) : highEdge
    }
    func overlap(_ placement: ShortsPlacement, pitch:CGFloat, layout:PanelLayout) -> CGFloat {
        guard placement == .overlap else { return 0 }
        let top = baseline-playerY(layout)+playerHeight(layout)/2
        return min(1,max(0,(top-railEdge(placement,pitch:pitch))/pitch))
    }

    func playerY(_ g: PanelLayout) -> CGFloat { (g.y-138)*rise/60 }
    func playerHeight(_ g: PanelLayout) -> CGFloat {
        if g.edgePhase != nil { return max(44,g.height*scale) }
        let moving = max(g.height*scale, min(44,g.height))
        let rest = rowHeight+(compactHeight-rowHeight)*g.compactness
        return moving+(rest-moving)*g.content
    }

    // UITabBar owns a separate material. As the droplet reaches its rim,
    // keep the foot there and lower only the exposed part of the dome.
    func playerFrame(_ g: PanelLayout, overSystemBar: Bool) -> PlayerGlass {
        let h = playerHeight(g)
        let y = playerY(g)
        let w = min(tabWidth,max(h,g.width*scale))
        let top = y-h/2
        let rim = -glassHeight/2
        let gap = rim-(y+h/2)
        guard overSystemBar, g.droplet, g.width > 0, gap < 5 else {
            return PlayerGlass(width:w,height:h,centerY:y)
        }
        // Roll the sides into the rim progressively, even after first contact.
        let contact = panelEase((5-gap)/(5+h*0.4))
        let exposed = max(0,rim-top)
        let height = min(exposed,h)+contact*(max(0,gap)+1)
        // Keep the crown round and let the footprint recede with the dome.
        return PlayerGlass(width:min(w,height*2),height:height,centerY:top+height/2,
                           contact:contact,opacity:exposed > 0 ? 1 : 0)
    }

    func handOpacity(_ g: PanelLayout) -> CGFloat {
        // Fade out while the rotated fingertips still clear the tab strip.
        let clearance = -playerY(g) - glassHeight/2
        return g.hand * panelEase((clearance-17*scale)/(10*scale))
    }
}

struct PlayerGlass {
    let width, height, centerY: CGFloat
    var contact: CGFloat = 0
    var opacity: CGFloat = 1
}

// Motion II, В. A single field has one connected component before separation
// and three afterwards. All distances are in the reference 400 pt viewport.
struct EdgeContour {
    let radius, end, side, bead, neck: CGFloat
    let rowEnd:CGFloat?
    init(_ layout:PanelLayout) {
        rowEnd = layout.edgePhase == nil ? layout.left+layout.reach : nil
        let phase = layout.edgePhase ?? 1
        radius = layout.height/2
        end = layout.width/2-radius
        side = layout.right
        bead = layout.radius
        neck = 420*panelEase((phase-0.29)/0.48)*(1-0.66*panelEase((phase-0.49)/0.51))
    }
    func halfHeight(at x:CGFloat) -> CGFloat {
        if let rowEnd {
            // Disclosure grows from the left while the search lens stays put.
            let left = max(0,-side-x,x-rowEnd)
            let right = abs(x-side)
            let join = max(0,26-abs(left-right))
            let distance = max(0,min(left,right)-min(1,(side-rowEnd)/50)*join*join/104)
            return sqrt(max(0,bead*bead-distance*distance))
        }
        let a = max(0,abs(x)-end), b = abs(x)-side
        let core = radius*radius-a*a, rim = bead*bead-b*b
        let weight = neck > 0 ? max(0,1-abs(core-rim)/neck) : 0
        return sqrt(max(0,max(core,rim)+neck*weight*weight/4))
    }
}

struct PanelLayout: Equatable {
    var edgePhase: CGFloat?
    var joiningEdges: Bool { edgePhase.map { $0 < 0.99 } ?? false }
    var sharedContour: Bool { joiningEdges || (opening != nil && reach > 0) }
    var droplet = false
    var nativeBlend: CGFloat = 0
    var compactness: CGFloat = 0
    // A translucent UIKit strip over a second glass refracts the same pixels twice.
    // Exchange the aligned surfaces in a single display update, in either direction.
    static let handoff: CGFloat = 0.78
    var nativeStrip: Bool { nativeBlend >= Self.handoff }
    var lowerGlassOpacity: CGFloat { nativeStrip ? 0 : 1 }
    var stripOpacity: CGFloat { nativeStrip ? 1 : 0 }
    var alignment: CGFloat = 0
    var left: CGFloat = -160
    var right: CGFloat = 160
    var radius: CGFloat = 30
    var reach: CGFloat = 320
    var width: CGFloat = 0
    var height: CGFloat = 0
    var y: CGFloat = 138
    var content: CGFloat = 0
    var labels: CGFloat = 1
    var shift: CGFloat = 0
    var hand: CGFloat = 0
    var angle: CGFloat = 0
    var bump: CGFloat = 0
    var bridge: CGFloat = 0
    func visibility(_ key:String, index:Int) -> CGFloat {
        if key == "SHORTS" || key == "SEARCH" { return 1 }
        if edgePhase != nil { return key == "HOME" ? home : labels }
        let base = key == "HOME" ? home : labels
        let separation = opening.map { panelEase(($0-0.065*CGFloat(index))/0.63) } ?? 1
        let coverage = opening != nil || reach == 0 ? 1 : panelEase((reach-70*CGFloat(index))/60)
        return opening != nil ? separation : min(base,labels+blur)*coverage
    }
    var blur: CGFloat = 0
    var home: CGFloat = 1
    var opening: CGFloat?
    var edgeScale: CGFloat = 1
    var edgeTravel: CGFloat = 0

    func tabPosition(_ index: Int, count: Int, key: String) -> CGFloat {
        let pitch = 364 / CGFloat(max(count,1))
        let x = (CGFloat(index)-CGFloat(count-1)/2)*pitch
        let travel = edgeTravel*(1-alignment)
        let move = edgePhase.map { panelEase($0/0.42) } ?? (shift*(1-alignment))
        if key == "SHORTS" { return (x-(145.6+x)*move-travel)*edgeScale }
        if key == "SEARCH" { return (x+(145.6-x)*move+travel)*edgeScale }
        if key == "HOME" { return (x-12*(1-home))*edgeScale }
        return (x-18*blur)*edgeScale
    }
}

// The route is supplied by the screen. Only the visual trajectory lives here.
struct PanelMotion {
    enum Form { case normal, compact, expanded, channel }
    private enum Path { case split, rows, drop, shrink }
    private var path = Path.split
    private(set) var form = Form.normal
    private var split = PanelSpring()
    private var lift = PanelSpring()
    private var roundness = PanelSpring()
    private var deformation = PanelSpring()
    private var preparation = PanelSpring()
    private var elapsed: CGFloat = 0
    private var reduced = false
    private var previewing = false
    private var cancellingBack = false
    private var fadingHand = false
    private(set) var running = false
    var tabsReady: Bool { !previewing && form != .compact && split.x <= 0.03 }
    var compactReady: Bool { form == .compact && split.x >= 0.95 }
    private var leaving: Bool { form == .channel || form == .normal }

    mutating func move(to next: Form, reduce: Bool) {
        guard next != form || reduced != reduce || previewing else { return }
        cancellingBack = previewing && next == .channel
        previewing = false
        let old = form
        form = next
        reduced = reduce
        elapsed = 0
        running = true
        fadingHand = reduce && leaving && old == .expanded
        if reduce {
            split = PanelSpring(x:next == .compact ? 1 : 0)
            lift = PanelSpring(x:next == .expanded ? 1 : 0)
            deformation = PanelSpring()
            path = next == .expanded ? .rows : .split
            running = fadingHand
            return
        }
        switch next {
        case .compact:
            if old == .expanded {
                path = .rows
            } else {
                if path != .split { split = PanelSpring() }
                path = .split
            }
        case .expanded:
            if old == .compact {
                path = .rows
                lift = PanelSpring(x:1)
            } else { path = .drop }
        case .normal, .channel:
            if old == .expanded {
                // The same spring junction for every exit from two rows.
                path = .shrink
                split = PanelSpring()
            } else if old == .compact && path != .drop {
                path = .split
                lift = PanelSpring()
            }
        }
    }

    mutating func tick(_ dt: CGFloat) {
        elapsed += dt
        if fadingHand {
            running = elapsed < 0.25
            fadingHand = running
            return
        }
        var target: CGFloat = 0
        switch path {
        case .split, .rows:
            let goal: CGFloat = form == .compact ? 1 : 0
            split.step(goal,dt,speed:path == .split ? 0.30*0.85 : 0.30)
            running = split.x != goal || split.velocity != 0
        case .shrink:
            lift.step(0.52,dt)
            roundness.step(1,dt)
            if lift.x <= 0.52384 {
                // Render the circle once. Absorption starts from rest on
                // the next display tick, without a separate hold timer.
                lift = PanelSpring(x:0.52)
                roundness = PanelSpring(x:1)
                path = .drop
            }
        case .drop:
            let goal: CGFloat = leaving ? 0 : 1
            lift.step(goal,dt)
            roundness.step(!leaving && lift.x < 0.52 ? 1 : 0,dt)
            preparation.step(goal,dt,stiffness:1350,damping:63)
            let f = 1-lift.x
            target = leaving ? -panelEase((f-0.16)/0.40)*(1-panelEase((f-0.62)/0.33))
                : panelEase(preparation.x*f/0.19)*(1-panelEase((lift.x-0.15)/0.55))
            running = lift.x != goal || lift.velocity != 0 || roundness.velocity != 0
        }
        deformation.step(target,dt,stiffness:1450,damping:51)
        running = running || deformation.x != 0 || deformation.velocity != 0
    }

    mutating func previewBack(_ fraction: CGFloat, expanded: Bool) {
        guard !reduced, form == .channel else { return }
        previewing = true
        let t = min(1,max(0,fraction))
        running = false
        if expanded {
            path = .drop
            lift = PanelSpring(x:t)
            roundness = PanelSpring(x:min(1,lift.x/0.52))
            split = PanelSpring()
        } else {
            path = .split
            split = PanelSpring(x:t)
            lift = PanelSpring()
        }
    }

    var layout: PanelLayout {
        var g = PanelLayout()
        // A finished exit has no player surface, regardless of which path
        // brought it here. The interactive pop still owns its preview.
        if leaving && !running && !previewing { return g }
        if fadingHand {
            g.width = 44.2
            g.height = 44.2
            g.y = 72.9
            g.hand = panelEase(elapsed/0.1)*panelEase((0.25-elapsed)/0.15)
            return g
        }
        let p = min(1,max(0,split.x))
        let u = lift.x
        g.angle = 0.47*sin(2*CGFloat.pi*4.4*elapsed-0.7)
        switch path {
        case .drop, .shrink:
            g.droplet = u > 0 && u <= 0.52
            g.bridge = panelEase(u/0.16)*(1-panelEase((u-0.22)/0.24))
            g.nativeBlend = 1
            let l = panelEase((u+0.08*roundness.x)/0.60)
            let o = panelEase((u-0.52)/0.48)
            let r = 5.1*l*(1-o)
            let line = 167*o+78*max(0,u-1)+2*sin(.pi*o)
            g.width = 2*(line+17+r+6*o-4*sin(.pi*l))
            g.height = 2*(17+r+6*o+10*sin(.pi*l))
            g.y = 138-60*l-6*sin(.pi*o)-r
            g.content = panelEase((u-0.78)/0.22)
            if leaving && !previewing && !cancellingBack { g.hand = panelEase((0.69-u)/0.12)*panelEase((u-0.29)/0.19) }
            if u <= 0 { g.width = 0 }
        case .rows:
            // Align the moving glyphs before UIKit takes over. Drive the
            // handoff from the same spring in both directions.
            g.alignment = panelEase((0.48-p)/0.26)
            g.nativeBlend = panelEase((0.30-p)/0.27)
            let z = p
            let w = p
            let d = panelEase((p-0.36)/0.64)
            let j = 1-panelEase((p-0.035)/0.81)
            let over = max(0,split.x-1), under = max(0,-split.x)
            g.radius = 30-6*z+34*under
            g.right = 190-g.radius
            g.left = -g.right
            g.reach = 2*g.right*j
            g.width = 380-132*w-28*over+105*under
            g.height = 46+2*d
            g.y = 78+60*d+30*over-60*under
            g.labels = 1-panelEase(p/0.54)
            g.shift = z
            g.compactness = z
            g.content = 1
            g.opening = 1-p
        case .split:
            // Edge split is also the reverse path back to the full bar.
            if tabsReady { return PanelLayout() }
            g.edgePhase = p
            g.nativeBlend = 0
            let e = panelEase(p/0.48), b = panelEase((p-0.49)/0.51)
            g.compactness = b
            let radius = 30/(1+0.25*e)
            g.radius = radius-2*sin(.pi*b)
            g.right = 190+9*e*(1-b)-g.radius
            g.left = -g.right
            g.reach = 0
            let line = g.right-(g.right-100)*panelEase((p-0.29)/0.48)
            g.width = 2*(line+radius)
            g.height = 2*radius
            g.shift = panelEase(p/0.48)
            g.edgeScale = (g.right+g.radius)/190
            g.edgeTravel = (g.right/g.edgeScale-145.6)*panelEase((p-0.29)/0.26)
            g.labels = 1-panelEase(p/0.43)
            g.home = 1-panelEase((p-0.11)/0.24)
            g.blur = panelEase(p/0.43)
            g.content = panelEase((p-0.71)/0.29)
        }
        if g.edgeTravel == 0 && g.blur == 0 { g.edgeTravel = 20.4*g.shift }
        g.bump = deformation.x
        return g
    }
}

#if canImport(UIKit)
@MainActor final class PanelDriver: NSObject, ObservableObject {
    @Published private(set) var motion = PanelMotion()
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var active = false

    func move(_ form: PanelMotion.Form, reduce: Bool) {
        motion.move(to:form,reduce:reduce)
        synchronize()
    }
    func resume(_ value: Bool) {
        active = value
        synchronize()
    }
    func previewBack(_ fraction: CGFloat, expanded: Bool) {
        motion.previewBack(fraction,expanded:expanded)
        synchronize()
    }
    private func synchronize() {
        guard active && motion.running else {
            link?.invalidate()
            link = nil
            return
        }
        guard link == nil else { return }
        let display = CADisplayLink(target:self,selector:#selector(frame(_:)))
        last = 0
        display.add(to:.main,forMode:.common)
        link = display
    }
    @objc private func frame(_ display: CADisplayLink) {
        guard display === link else { return }
        let now = display.targetTimestamp
        let interval = now - (last == 0 ? display.timestamp : last)
        // Catch up after a delayed display callback without publishing the
        // intermediate frames to SwiftUI or stretching a tab change in time.
        var remaining = min(0.25,interval > 0 ? interval : display.duration)
        var next = motion
        while remaining > 0 && next.running {
            let part = min(remaining,1.0/60)
            next.tick(CGFloat(part))
            remaining -= part
        }
        motion = next
        last = now
        synchronize()
    }
}


struct VideoOrigin {
    let key: String
    let image: String
    let rect: CGRect
}

// Move directly from the tapped thumbnail. Only minimization uses the dock bounds.
struct WatchFlight {
    static let corner: CGFloat = 20
    let source: CGRect
    let target: CGRect
    let bar: CGRect
    let screen: CGSize

    func frame(at progress: CGFloat) -> CGRect {
        let t = min(1,max(0,progress))
        return CGRect(x:source.minX+(target.minX-source.minX)*t,
                      y:source.minY+(target.minY-source.minY)*t,
                      width:source.width+(target.width-source.width)*t,
                      height:source.height+(target.height-source.height)*t)
    }
}

struct DetachVideo: ViewModifier, Animatable {
    let flight: WatchFlight
    var time:CGFloat
    var animatableData:CGFloat {
        get { time }
        set { time = newValue }
    }
    func body(content:Content) -> some View {
        let r = flight.frame(at:time)
        let dest = flight.target
        return content.scaleEffect(x:r.width/max(1,dest.width),y:r.height/max(1,dest.height),anchor:.topLeading)
            .offset(x:r.minX-dest.minX,y:r.minY-dest.minY)
    }
}

struct FlightVisibility: ViewModifier, Animatable {
    let start, end: CGFloat
    var phase: CGFloat
    var animatableData: CGFloat {
        get { phase }
        set { phase = newValue }
    }
    func body(content: Content) -> some View {
        content.opacity(Double(1-RCMotion.ease((phase-start)/(end-start))))
    }
}

struct WatchPanel: ViewModifier, Animatable {
    let flight:WatchFlight
    var time:CGFloat
    var shrink:CGFloat
    var animatableData:AnimatablePair<CGFloat,CGFloat> {
        get { AnimatablePair(time,shrink) }
        set { time = newValue.first; shrink = newValue.second }
    }
    func body(content:Content) -> some View {
        let bar = flight.bar
        let screen = flight.screen
        let p = min(1,max(0,time*(1-shrink)))
        let panelTop = flight.target.maxY
        // Match the measured tab bar at zero. The bottom edge travels only the safe-area inset.
        let y = bar.minY + (panelTop-bar.minY)*p
        let bottom = bar.maxY+(screen.height-bar.maxY)*p
        let w = bar.width+(screen.width-bar.width)*p
        let h = max(0,bottom-y)
        let radius = WatchFlight.corner*p+bar.height/2*(1-p)
        return content
            .frame(width:screen.width,height:max(0,screen.height-panelTop),alignment:.top)
            .opacity(Double(RCMotion.ease((p-0.55)/0.45)))
            .background {
                ZStack {
                    Rectangle().fill(.ultraThinMaterial).opacity(Double(RCMotion.ease(p/0.45)))
                    Color(uiColor:.systemBackground)
                        .opacity(Double(RCMotion.ease((p-0.14)/0.86)))
                }
            }
            .mask(alignment:.top) {
                RoundedRectangle(cornerRadius:radius,style:.continuous).frame(width:w,height:h)
            }
            .offset(x:(bar.midX-screen.width/2)*(1-p),y:y)
            .allowsHitTesting(time >= 0.999 && shrink <= 0.001)
    }
}

struct NavigationBounds: PreferenceKey {
    static var defaultValue: CGRect { .zero }
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if !next.isEmpty { value = next }
    }
}

struct FeedPlaceholder: View {
    let width: CGFloat
    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            ForEach(0..<3,id:\.self) { _ in
                RoundedRectangle(cornerRadius:16).frame(height:max(1,width*9/16))
                HStack {
                    Circle().frame(width:40,height:40)
                    VStack(alignment:.leading,spacing:8) {
                        Capsule().frame(width:width*0.62,height:12)
                        Capsule().frame(width:width*0.35,height:10)
                    }
                }.padding(.horizontal,16).padding(.bottom,10)
            }
        }.foregroundColor(Color(uiColor:.tertiarySystemFill))
            .allowsHitTesting(false).accessibilityElement(children:.ignore)
            .accessibilityLabel("Загрузка ленты")
    }
}
#endif
