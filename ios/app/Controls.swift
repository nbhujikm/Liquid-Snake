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

extension View {
    // One system corner policy for cards, thumbnails and presentation surfaces.
    @ViewBuilder func snakeCorners(_ enabled:Bool = true) -> some View {
        if !enabled { self }
        else if #available(iOS 26.0,*) {
            self.clipShape(ConcentricRectangle())
        } else { self.clipShape(ContainerRelativeShape()) }
    }
    @ViewBuilder func controlGlass<S:Shape>(_ shape:S) -> some View {
        if #available(iOS 26.0, *) {
            self.glassEffect(.regular.interactive(),in:shape)
        } else {
            self.background(.regularMaterial,in:shape)
        }
    }
}

// Grouped controls use the glass of their single shared surface.
struct RCButton: ButtonStyle {
    enum Surface { case capsule, circle, shared }
    let surface:Surface
    init(_ surface:Surface = .capsule) { self.surface = surface }
    func makeBody(configuration:Configuration) -> some View {
        styled(configuration.label)
            .onChange(of:configuration.isPressed) { down in
                if down { InteractionWindow.current?.claimControl() }
            }
    }
    @ViewBuilder private func styled(_ label:Configuration.Label) -> some View {
        switch surface {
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
        let move = min(1,max(0,(scroll-cover+top+20)/78))
        let p:CGFloat = reduced ? (move > 0.5 ? 1 : 0) : move
        progress = p
        side = 100-64*p
        gap = max(0,cover+136-scroll-top-54)
        center = CGPoint(x:68+(width/2-68)*p,y:max(top+27,(cover+68-scroll)*(1-p)+(top+27)*p))
    }
}

enum DockMotion {
    static func smooth(_ value:CGFloat) -> CGFloat {
        let t = min(1,max(0,value))
        return t*t*(3-2*t)
    }

    // SwiftUI's spring takes velocity in remaining distances per second.
    static func velocity(_ points:CGFloat, distance:CGFloat) -> Double {
        guard points.isFinite, distance.isFinite, abs(distance) >= 1 else { return 0 }
        return Double(min(16,max(-16,points/distance)))
    }

}

struct ShellChromeState: Equatable, Sendable {
    enum Mode: String, CaseIterable, Sendable {
        case standard, shorts, scrubbing, expandedDescription, fullscreenPlayer
    }
    let mode: Mode
    var telemetryID:String { "shell."+mode.rawValue }
    init(shorts:Bool = false, scrubbing:Bool = false, description:Bool = false,
         fullscreen:Bool = false) {
        mode = description ? .expandedDescription : scrubbing ? .scrubbing :
            fullscreen ? .fullscreenPlayer : shorts ? .shorts : .standard
    }
    var showsActions:Bool { mode == .standard || mode == .shorts }
    var showsFeed:Bool { mode == .standard }
}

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
    func target(_ predicted:CGFloat) -> CGFloat {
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
    struct Accessory {
        let width, height, centerY: CGFloat
    }

    func accessory(expanded:Bool) -> Accessory {
        Accessory(width:expanded ? glassWidth : min(248*scale,glassWidth-2*(compactHeight+mergeDistance)),
                  height:expanded ? rowHeight : compactHeight,centerY:expanded ? -rise : 0)
    }

    struct Disclosure {
        let player:Accessory
        let height, leadingWidth, searchWidth, iconShift, tabs:CGFloat
    }

    // Motion II, "От краёв". Distances are in points from the centre of the
    // measured tab strip. The three pieces stay on one horizontal axis.
    struct EdgeSplit {
        let phase, halfWidth, sideX, sideDiameter:CGFloat
        let player:Accessory
        var iconsDocked:Bool { phase >= 0.55 }
        var labels:CGFloat { 1-DockMotion.smooth(phase/0.43) }
        var home:CGFloat { 1-DockMotion.smooth((phase-0.11)/0.24) }
        var content:CGFloat { DockMotion.smooth((phase-0.71)/0.29) }

        func iconX(_ key:String,index:Int,count:Int) -> CGFloat {
            let scale = halfWidth/190
            let pitch = 364/CGFloat(max(1,count))
            let first = (pitch-364)/2
            let x = first+CGFloat(index)*pitch
            switch key {
            case "SHORTS", "SEARCH":
                let edge = key == "SHORTS" ? first : -first
                let tab = (x+(edge-x)*DockMotion.smooth(phase/0.42))*scale
                let side = key == "SHORTS" ? -sideX : sideX
                return tab+(side-tab)*DockMotion.smooth((phase-0.29)/0.26)
            case "HOME": return (x-12*(1-home))*scale
            default: return (x-18*(1-labels))*scale
            }
        }
    }

    func edgeSplit(at position:CGFloat) -> EdgeSplit {
        let p = min(1,max(0,position))
        let stretch = DockMotion.smooth(p/0.48)
        let settle = DockMotion.smooth((p-0.49)/0.51)
        let separation = DockMotion.smooth((p-0.29)/0.48)
        let margin = min(9*scale,(tabWidth-glassWidth)/2)
        let half = glassWidth/2 + margin*stretch*(1-settle)
        let compact = accessory(expanded:false)
        let height = compact.height + (glassHeight-compact.height)*(1-stretch)/(1+0.25*stretch)
        let side = height-4*scale*sin(.pi*settle)
        let x = half-side/2
        let end = (compact.width-compact.height)/2
        let line = x+(end-x)*separation
        return EdgeSplit(phase:p,halfWidth:half,sideX:x,sideDiameter:side,
                         player:Accessory(width:2*line+height,height:height,centerY:0))
    }

    // One reversible spring. The accessory clears the buttons before it widens.
    // The leading edge travels most of the distance while Search stays docked.
    func disclosure(at position:CGFloat) -> Disclosure {
        let p = min(1,max(0,position))
        let overshoot = max(0,position-1)
        let lift = p + 0.48*p*(1-p)
        let widen = max(0,(p-0.2)/0.8)
        let compact = accessory(expanded:false)
        let player = Accessory(
            width:compact.width + (glassWidth-compact.width)*(widen*widen + 0.6*overshoot),
            height:compactHeight + (rowHeight-compactHeight)*lift,
            centerY: -rise*(lift+overshoot))
        let height = compactHeight + (glassHeight-compactHeight)*p
        let span = glassWidth-height
        return Disclosure(player:player,height:height,
                          leadingWidth:glassWidth-span*(1-p)*(1-p),
                          searchWidth:height+span*0.08*DockMotion.smooth(p/0.62),
                          iconShift:DockMotion.smooth(p/0.86),
                          tabs:DockMotion.smooth((p-0.52)/0.37))
    }

    struct Farewell {
        static let duration:TimeInterval = 0.60
        let width, height, centerY, handOpacity, angle, opacity:CGFloat
    }

    // The decoration has no resting state. Its lifetime is the outgoing glass.
    func farewell(remaining:CGFloat,reduced:Bool) -> Farewell? {
        guard remaining > 0, remaining < 1 else { return nil }
        let t = 1-remaining
        let close = DockMotion.smooth(t/0.55)
        let sink = DockMotion.smooth((t-0.55)/0.45)
        let u = 1-0.48*close-0.52*sink
        let hand = DockMotion.smooth((0.69-u)/0.12)*DockMotion.smooth((u-0.29)/0.19)
        let diameter = 44.2*scale
        let width = glassWidth+(diameter-glassWidth)*close
        let height = rowHeight+(diameter-rowHeight)*close
        let y = reduced ? -rise : -(rise+5.1*scale*close)*(1-sink)
        let clearance = DockMotion.smooth((-y-glassHeight/2-15*scale)/(10*scale))
        let seconds = t*CGFloat(Farewell.duration)
        let angle = reduced ? 0 : 0.47*sin(2*CGFloat.pi*4.4*seconds-0.7)
        return Farewell(width:reduced ? diameter : width,height:height,centerY:y,
                        handOpacity:hand*clearance,angle:angle,
                        opacity:reduced ? hand : 1-DockMotion.smooth((sink-0.32)/0.6))
    }
    func sideFrame(left:Bool,center:CGPoint) -> CGRect {
        CGRect(x:center.x+(left ? -glassWidth/2 : glassWidth/2-compactHeight),
               y:center.y-compactHeight/2,width:compactHeight,height:compactHeight)
    }
    var highEdge: CGFloat { baseline + rise + rowHeight/2 + gap }
    func railEdge(_ placement: ShortsPlacement, pitch:CGFloat) -> CGFloat {
        placement == .overlap ? max(baseline+compactHeight/2+gap,highEdge-gap-pitch) : highEdge
    }
}

// The two sheets meet at the actual moving player edge. At the dock the
// source thumbnail and bar are separate, so the first part closes that gap.
struct WatchFlight {
    static let miniRadius:CGFloat = 14
    static let watchRadius:CGFloat = 20
    let source, target, mini, bar: CGRect
    let screen: CGSize

    struct Sample {
        let video, panel: CGRect
        let phase: CGFloat
        var playerBottomY:CGFloat { video.maxY }
        // The same curves run backwards under a drag, including a cancelled one.
        var dockOpacity:CGFloat { 1-DockMotion.smooth(phase/0.22) }
        var fillOpacity:CGFloat { DockMotion.smooth((phase-0.08)/0.78) }
        var contentOpacity:CGFloat { DockMotion.smooth((phase-0.23)/0.72) }
        var backdropOpacity:CGFloat { 1-DockMotion.smooth((phase-0.72)/0.28) }
    }

    func sample(time:CGFloat, shrink:CGFloat) -> Sample {
        let t = min(1,max(0,time)), drag = min(1,max(0,shrink))
        let phase = t*(1-drag)
        func interpolate(_ a:CGRect,_ b:CGRect,_ p:CGFloat) -> CGRect {
            if p <= 0 { return a }
            if p >= 1 { return b }
            return CGRect(x:a.minX+(b.minX-a.minX)*p,y:a.minY+(b.minY-a.minY)*p,
                          width:a.width+(b.width-a.width)*p,height:a.height+(b.height-a.height)*p)
        }
        let bounds = CGRect(origin:.zero,size:screen)
        let visible = source.intersection(CGRect(x:0,y:0,width:screen.width,height:bar.minY))
        let start = visible.isEmpty ? target : visible
        let video = interpolate(interpolate(start,target,t),mini,drag)
        if phase <= 0 { return Sample(video:video,panel:bar,phase:0) }
        let edge = DockMotion.smooth(phase*4)
        let y = edge == 1 ? video.maxY : bar.minY+(video.maxY-bar.minY)*edge
        let x = bar.minX*(1-edge)
        let right = bounds.maxX-(bounds.maxX-bar.maxX)*(1-edge)
        let bottom = bounds.maxY-(bounds.maxY-bar.maxY)*(1-phase)
        let panel = CGRect(x:x,y:y,width:right-x,height:max(0,bottom-y))
        return Sample(video:video,panel:panel,phase:phase)
    }

    func cornerRadius(at phase:CGFloat) -> CGFloat {
        let start = bar.height/2
        return start + (min(Self.watchRadius,start)-start)*DockMotion.smooth(phase)
    }

    // The mask precedes the transform. Compensate for its scale so a collapsed
    // WATCH meets the mini player with the same on-screen radius.
    func videoRadius(_ sample:Sample) -> CGFloat {
        let scale = sample.video.width/max(1,target.width)
        let radius = Self.miniRadius + (Self.watchRadius-Self.miniRadius)*sample.phase
        return radius/max(0.01,scale)
    }
}

#if canImport(UIKit)
// One disclosure state per shell, with no frame clock or queued transitions.
@MainActor final class PanelDriver: ObservableObject {
    @Published var expanded = false
    private let impact = UIImpactFeedbackGenerator(style:.soft)
    func searchFeedback() { impact.impactOccurred() }
}

struct VideoOrigin {
    let key: String
    let image: String
    let rect: CGRect
}

struct NavigationBounds: PreferenceKey {
    static var defaultValue: CGRect { .zero }
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if !next.isEmpty { value = next }
    }
}
#endif
