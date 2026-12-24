import Foundation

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

    private func freezeScrolls(for touch: UITouch) {
        var view = touch.view
        while let item = view {
            if let pan = (item as? UIScrollView)?.panGestureRecognizer,
               pan.isEnabled && pan.state == .possible {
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
    enum Surface { case capsule, circle, card, shared }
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
        switch surface {
        case .circle: label.controlGlass(Circle())
        case .capsule: label.controlGlass(Capsule())
        case .card: label.controlGlass(RoundedRectangle(cornerRadius:19,style:.continuous))
        case .shared: label
        }
    }
}

#endif

enum ShortsVariant: String, CaseIterable {
    case dropletFirst, edgeSplit

    var label: String {
        switch self {
        case .dropletFirst: return "Б · Сначала капля"
        case .edgeSplit: return "В · От краёв"
        }
    }
    var detail: String {
        switch self {
        case .dropletFirst: return "Сначала отделяется капля, затем разделяется панель."
        case .edgeSplit: return "Панель вытягивается, и от её краёв отделяются две кнопки."
        }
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
struct PanelMetrics {
    let tabWidth: CGFloat
    let glassWidth: CGFloat
    let tabHeight: CGFloat
    let glassHeight: CGFloat
    let tabOffset: CGFloat
    let baseline: CGFloat

    init(width: CGFloat, floating: Bool) {
        tabWidth = min(412,width)
        // Measured on the standalone iOS 26 tab strip, including its
        // transparent bottom margin. Earlier versions use an edge-to-edge bar.
        glassWidth = max(1,tabWidth - (floating ? 44 : 0))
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

    func playerY(_ g: PanelLayout) -> CGFloat { (g.y-138)*rise/60 }
    func playerHeight(_ g: PanelLayout) -> CGFloat {
        max(g.height*scale, min(44,g.height))
    }

    func handOpacity(_ g: PanelLayout) -> CGFloat {
        // Fade out while the rotated fingertips still clear the tab strip.
        let clearance = -playerY(g) - glassHeight/2
        return g.hand * panelEase((clearance-17*scale)/(10*scale))
    }
}

struct PanelLayout: Equatable {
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
    var blur: CGFloat = 0
    var home: CGFloat = 1
    var opening: CGFloat?
    var edgeScale: CGFloat = 1
    var edgeTravel: CGFloat = 0
    var symmetric = false

    func tabPosition(_ index: Int, count: Int, key: String) -> CGFloat {
        let x = (CGFloat(index)-CGFloat(count-1)/2)*72.8
        if key == "SHORTS" { return (x-72.8*shift-edgeTravel)*edgeScale }
        if key == "SEARCH" { return (x+edgeTravel)*edgeScale }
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
    private var variant = ShortsVariant.dropletFirst
    private var split = PanelSpring()
    private var lift = PanelSpring()
    private var roundness = PanelSpring()
    private var deformation = PanelSpring()
    private var preparation = PanelSpring()
    private var elapsed: CGFloat = 0
    private var collapsing = false
    private var reduced = false
    private var previewing = false
    private var cancellingBack = false
    private var fadingHand = false
    private(set) var running = false
    var tabsReady: Bool { !previewing && form != .compact && split.x <= 0.03 }
    var compactReady: Bool { form == .compact && split.x >= 0.95 }
    private var leaving: Bool { form == .channel || form == .normal }

    mutating func move(to next: Form, choice: ShortsVariant, reduce: Bool) {
        guard next != form || reduced != reduce || previewing else { return }
        cancellingBack = previewing && next == .channel
        previewing = false
        let old = form
        form = next
        reduced = reduce
        elapsed = 0
        running = true
        if old == .normal && next == .compact {
            variant = choice
            if path == .shrink || (path == .drop && lift.x > 0.52) {
                path = .drop
                split = PanelSpring()
                running = true
            }
        }
        fadingHand = reduce && leaving && (old == .expanded || (old == .compact && variant == .dropletFirst))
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
                collapsing = true
            } else if path == .drop && lift.x > 0.52 {
                path = .rows
                collapsing = true
                split = PanelSpring(x:1-panelEase((lift.x-0.52)/0.48))
            } else if variant == .dropletFirst && split.x == 0 {
                path = .drop
            } else { path = .split }
        case .expanded:
            if old == .compact {
                path = .rows
                collapsing = false
                lift = PanelSpring(x:1)
            } else { path = .drop }
        case .normal, .channel:
            if old == .expanded {
                path = next == .normal ? .shrink : .drop
                split = PanelSpring()
            } else if old == .compact && path != .drop {
                path = .split
                lift = PanelSpring(x:variant == .dropletFirst ? 0.52 : 0)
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
            let edge = path == .split && variant == .edgeSplit
            split.step(goal,dt,speed:edge ? 0.255 : 0.30)
            if path == .split && variant == .dropletFirst && leaving && split.x <= 0.008 && lift.x > 0 {
                split = PanelSpring()
                lift = PanelSpring(x:0.52)
                roundness = PanelSpring(x:1)
                path = .drop
            } else { running = split.x != goal || split.velocity != 0 }
        case .shrink:
            lift.step(0.52,dt)
            roundness.step(1,dt)
            if lift.x <= 0.52384 {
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
            if form == .compact && lift.x >= 0.52 {
                lift = PanelSpring(x:0.52)
                roundness = PanelSpring(x:1)
                path = .split
            } else { running = lift.x != goal || lift.velocity != 0 || roundness.velocity != 0 }
        }
        deformation.step(target,dt,stiffness:1450,damping:51)
        running = running || deformation.x != 0 || deformation.velocity != 0
    }

    mutating func previewBack(_ fraction: CGFloat, expanded: Bool) {
        guard !reduced, form == .channel else { return }
        previewing = true
        let t = min(1,max(0,fraction))
        running = false
        if expanded || (variant == .dropletFirst && t < 0.33) {
            path = .drop
            lift = PanelSpring(x:expanded ? t : 0.52*t/0.33)
            roundness = PanelSpring(x:min(1,lift.x/0.52))
            split = PanelSpring()
        } else {
            path = .split
            split = PanelSpring(x:variant == .dropletFirst ? (t-0.33)/0.67 : t)
            lift = PanelSpring(x:variant == .dropletFirst ? 0.52 : 0)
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
            let l = panelEase((u+0.08*roundness.x)/0.60)
            let o = panelEase((u-0.52)/0.48)
            let r = 5.1*l*(1-o)
            let line = 167*o+78*max(0,u-1)+2*sin(.pi*o)
            g.width = 2*(line+17+r+6*o-4*sin(.pi*l))
            g.height = 2*(17+r+6*o+10*sin(.pi*l))
            g.y = 138-60*l-6*sin(.pi*o)-r
            g.content = panelEase((u-0.78)/0.22)
            if leaving && !previewing && !cancellingBack { g.hand = panelEase((0.69-u)/0.12)*panelEase((u-0.29)/0.19) }
            if u == 0 { g.width = 0 }
        case .rows:
            let z = collapsing ? panelEase(p/0.76) : p
            let w = collapsing ? panelEase(p/0.70) : p
            let d = collapsing ? panelEase((p-0.42)/0.58) : panelEase((p-0.36)/0.64)
            let j = collapsing ? 1-z : 1-panelEase((p-0.035)/0.81)
            let over = max(0,split.x-1), under = max(0,-split.x)
            g.radius = 30-6*z+34*under
            g.right = 190-g.radius
            g.left = -g.right
            g.reach = 2*g.right*j
            g.width = 380-132*w-28*over+105*under
            g.height = 46+2*d
            g.y = 78+60*d+30*over-60*under
            g.labels = 1-panelEase(p/(collapsing ? 0.34 : 0.54))
            g.shift = z
            g.content = 1
            if !collapsing { g.opening = 1-p }
        case .split:
            g.labels = 1-panelEase(p/0.34)
            g.content = panelEase((p-0.52)/0.43)
            g.shift = panelEase(p/0.76)
            switch variant {
            case .dropletFirst:
                g.radius = 30-6*g.shift
                g.right = 190-g.radius
                g.left = -g.right
                g.symmetric = true
                g.reach = g.right*(1-g.shift)
                g.width = 44.2+203.8*panelEase(p)
                g.height = 44.2+3.8*p
                g.y = 72.9+65.1*panelEase((p-0.27)/0.73)
                if leaving && !previewing && !cancellingBack && lift.x > 0 { g.hand = panelEase((0.35-p)/0.23) }
            case .edgeSplit:
                let e = panelEase(p/0.48), b = panelEase((p-0.49)/0.51)
                let radius = 30/(1+0.25*e)
                g.radius = radius-2*sin(.pi*b)
                g.right = 190+9*e*(1-b)-g.radius
                g.left = -g.right
                g.reach = 0
                let line = g.right-(g.right-100)*panelEase((p-0.29)/0.48)
                g.width = 2*(line+radius)
                g.height = 2*radius
                g.shift = panelEase(p/0.42)
                g.edgeScale = (g.right+g.radius)/190
                g.edgeTravel = (g.right/g.edgeScale-145.6)*panelEase((p-0.29)/0.26)
                g.labels = 1-panelEase(p/0.43)
                g.home = 1-panelEase((p-0.11)/0.24)
                g.blur = panelEase(p/0.43)
                g.content = panelEase((p-0.71)/0.29)
            }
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

    func move(_ form: PanelMotion.Form, choice: ShortsVariant, reduce: Bool) {
        motion.move(to:form,choice:choice,reduce:reduce)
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
        motion.tick(CGFloat(interval > 0 ? interval : display.duration))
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
                    Color(uiColor:.secondarySystemGroupedBackground)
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

// The field grows towards the leading edge from the notification button.
struct SearchReveal: AnimatableModifier {
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }
    func body(content: Content) -> some View {
        let t = min(1,max(0,progress))
        content.mask(alignment:.trailing) {
            GeometryReader { proxy in
                let width = min(proxy.size.width,44+(proxy.size.width-44)*t)
                Capsule().frame(width:width).frame(maxWidth:.infinity,alignment:.trailing)
            }
        }
        .offset(x:56*(1-progress))
        .opacity(Double(RCMotion.ease(t/0.20)))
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
