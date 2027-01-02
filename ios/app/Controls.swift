import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

#if canImport(SwiftUI)
import SwiftUI
#endif
#if canImport(UIKit)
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

enum DockState: Equatable {
    case standard, shortsCompact, shortsExpanded, farewell

    var toggled:Self { self == .shortsExpanded ? .shortsCompact : .shortsExpanded }
}

// Local presentation only. The destination always comes from the published page.
struct DockSelection: Equatable {
    let state: DockState
    let key: String

    init(state:DockState,root:String) {
        self.state = state
        key = state == .shortsExpanded || state == .shortsCompact ? "SHORTS" :
            (root == "SUBSCRIPTIONS" ? "HOME" : root)
    }

    func step(toward target:Self) -> Self {
        // A channel opened from Shorts retains the SHORTS root.
        guard state == .shortsExpanded, target.state == .standard, target.key != "SHORTS" else {
            return target
        }
        return Self(state:.farewell,root:target.key)
    }
}

struct PanelMetrics {
    let glassWidth: CGFloat
    let glassHeight: CGFloat
    let baseline: CGFloat

    init(width: CGFloat, floating: Bool) {
        let tabWidth = min(440,width)
        glassWidth = max(1,tabWidth - (floating ? 42 : 0))
        glassHeight = floating ? 62 : 49
        baseline = floating ? 37 : glassHeight/2
    }

    var scale: CGFloat { glassWidth/380 }
    var rowHeight: CGFloat { max(44,46*scale) }
    var glassSpacing:CGFloat { 16 }
    var gap: CGFloat { glassSpacing+2 }
    var rise: CGFloat { (glassHeight+rowHeight)/2 + gap }
    var compactHeight: CGFloat { max(44,48*scale) }
    var dockHeight: CGFloat { baseline + glassHeight/2 }
    // The icon in each full tab sits above its 12 pt label and 2 pt gap.
    var compactBottom: CGFloat { (glassHeight-compactHeight)/2 + 7 }
    var compactDockHeight: CGFloat { compactHeight+compactBottom }

    // Endpoints only. The system animates the change between the two rows.
    struct Accessory {
        let width, height, centerY: CGFloat
    }

    func accessory(expanded:Bool) -> Accessory {
        Accessory(width:expanded ? glassWidth : max(0,glassWidth-2*(compactHeight+gap)),
                  height:expanded ? rowHeight : compactHeight,centerY:expanded ? -rise : 0)
    }
    func sideFrame(left:Bool,center:CGPoint) -> CGRect {
        CGRect(x:center.x+(left ? -glassWidth/2 : glassWidth/2-compactHeight),
               y:center.y-compactHeight/2,width:compactHeight,height:compactHeight)
    }
    var compactGap:CGFloat { gap }

    func tabWidth(count:Int) -> CGFloat {
        glassWidth/CGFloat(max(1,count))
    }

    var highEdge: CGFloat { baseline + rise + rowHeight/2 + gap }
    func railEdge(_ placement: ShortsPlacement, pitch:CGFloat) -> CGFloat {
        placement == .overlap ? max(baseline+compactHeight/2+gap,highEdge-gap-pitch) : highEdge
    }
}

// A drag tracks the point the user grabbed. SwiftUI handles release and cancellation.
struct PlaybackLayout {
    let mini, watch: CGRect
    let travel: CGSize

    func collapse(translation:CGFloat,grabY:CGFloat) -> Double {
        let anchor = min(1,max(0,(grabY-watch.minY)/max(1,watch.height)))
        let distance = mini.minY-watch.minY + anchor*(mini.height-watch.height)
        return Double(min(1,max(0,translation/max(1,distance))))
    }

    #if canImport(SwiftUI)
    func draggedWatch(_ fraction:Double) -> CGRect {
        if fraction <= 0 { return watch }
        if fraction >= 1 { return mini }
        return CGRect(x:watch.minX.interpolated(towards:mini.minX,amount:fraction),
                      y:watch.minY.interpolated(towards:mini.minY,amount:fraction),
                      width:watch.width.interpolated(towards:mini.width,amount:fraction),
                      height:watch.height.interpolated(towards:mini.height,amount:fraction))
    }
    #endif

    init(size:CGSize, top:CGFloat, bottom:CGFloat, dock:CGFloat, aspect:CGFloat,
         pocket:CGPoint, comments:Bool) {
        let available = max(0,size.height-top)
        let height = min(comments ? available*0.47 : available,size.width*9/16)
        watch = CGRect(x:0,y:top,width:size.width,height:height)
        let maxWidth = min(244,max(1,size.width-24))
        let maxHeight = min(284,max(1,available-bottom-dock-24))
        let width = min(maxWidth,maxHeight*aspect)
        let h = width/aspect
        travel = CGSize(width:max(0,size.width-width-24),
                        height:max(0,available-bottom-dock-h-24))
        mini = CGRect(x:12+pocket.x*travel.width,y:top+12+pocket.y*travel.height,
                      width:width,height:h)
    }
}

#if canImport(UIKit)
// One disclosure state per shell, with no frame clock or queued transitions.
@MainActor final class PanelDriver: ObservableObject {
    @Published private(set) var selection = DockSelection(state:.standard,root:"HOME")
    private var revision = 0

    func show(_ target:DockSelection,reduced:Bool) {
        guard target != selection else { return }
        revision &+= 1
        let ticket = revision
        guard #available(iOS 17.0,*), !reduced else {
            selection = target
            return
        }
        let step = selection.step(toward:target)
        withAnimation(NavigationMotion.glass,completionCriteria:.logicallyComplete) {
            selection = step
        } completion: { [weak self] in
            guard step.state == .farewell, let self, self.revision == ticket else { return }
            self.show(target,reduced:reduced)
        }
    }

    private let impact = UIImpactFeedbackGenerator(style:.soft)
    func searchFeedback() { impact.impactOccurred() }
}

struct VideoOrigin {
    let space: Namespace.ID
    let key: String
    let image: String
}
#endif
