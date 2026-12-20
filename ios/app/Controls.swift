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

// One continuous contour until the two necks separate. The return journey
// samples exactly the same geometry in the opposite direction.
struct DockOutline: Shape {
    var phase: CGFloat
    let pair: Bool
    var animatableData: CGFloat {
        get { phase }
        set { phase = newValue }
    }
    func path(in rect: CGRect) -> Path {
        let p = min(1,max(0,phase))
        let w = rect.width, h = rect.height, r = h/2
        let cut = RCMotion.ease((p-0.06)/0.53)
        let gap = 8*RCMotion.ease((p-0.59)/0.21)
        let join = RCMotion.ease((0.93-p)/0.34)
        let side = pair ? h+((w-gap)/2-h)*join : h
        let centres = pair ? [w/2] : [side,w-side]
        var path = Path()
        if p >= 0.59 {
            let left = CGRect(x:0,y:0,width:side,height:h)
            path.addPath(Capsule().path(in:left))
            path.addPath(Capsule().path(in:left.offsetBy(dx:w-side,dy:0)))
            if !pair {
                let body = CGRect(x:side+gap,y:0,width:max(1,w-2*(side+gap)),height:h)
                path.addPath(Capsule().path(in:body))
            }
        } else {
            // Reverse the same two cubic segments for the lower edge.
            func edge(_ points:[CGFloat], _ bottom:Bool) {
                let y:CGFloat = bottom ? h : 0
                let neck = bottom ? h-r*cut : r*cut
                let dir:CGFloat = bottom ? -1 : 1
                for x in points {
                    path.addLine(to:CGPoint(x:x-dir*r,y:y))
                    path.addCurve(to:CGPoint(x:x,y:neck),
                        control1:CGPoint(x:x-dir*r*0.45,y:y),
                        control2:CGPoint(x:x,y:y+(neck-y)*0.45))
                    path.addCurve(to:CGPoint(x:x+dir*r,y:y),
                        control1:CGPoint(x:x,y:y+(neck-y)*0.45),
                        control2:CGPoint(x:x+dir*r*0.45,y:y))
                }
            }
            path.move(to:CGPoint(x:r,y:0))
            edge(centres,false)
            path.addLine(to:CGPoint(x:w-r,y:0))
            path.addArc(center:CGPoint(x:w-r,y:r),radius:r,startAngle:.degrees(-90),endAngle:.degrees(90),clockwise:false)
            edge(Array(centres.reversed()),true)
            path.addLine(to:CGPoint(x:r,y:h))
            path.addArc(center:CGPoint(x:r,y:r),radius:r,startAngle:.degrees(90),endAngle:.degrees(270),clockwise:false)
            path.closeSubpath()
        }
        return path.applying(CGAffineTransform(translationX:rect.minX,y:rect.minY))
    }
}

struct DockMotion<BodyContent: View>: View, Animatable {
    var spread, lift: CGFloat
    let render: (CGFloat, CGFloat) -> BodyContent
    var animatableData: AnimatablePair<CGFloat,CGFloat> {
        get { AnimatablePair(spread,lift) }
        set { spread = newValue.first; lift = newValue.second }
    }
    var body: some View { render(min(1,max(0,spread)), max(0,lift)) }
}

// In the second reference the text disappears first. The glass contracts to a
// circle above the active bar, then the circle sinks into the top edge.
struct ContextExit: AnimatableModifier {
    var phase: CGFloat
    let width: CGFloat
    var animatableData: CGFloat {
        get { phase }
        set { phase = newValue }
    }
    func body(content: Content) -> some View {
        let t = min(1,max(0,phase))
        let diameter = min(width,44)
        let shrink = RCMotion.ease((t-0.14)/0.54)
        let sink = RCMotion.ease((t-0.63)/0.37)
        let w = width+(diameter-width)*shrink
        return content
            .opacity(Double(1-RCMotion.ease(t/0.27)))
            .frame(width:w,height:44)
            .clipped()
            .controlGlass(Capsule())
            .scaleEffect(x:1-0.62*sink,y:1-0.34*sink,anchor:.bottom)
            .offset(y:35*sink)
            .opacity(Double(1-RCMotion.ease((t-0.82)/0.18)))
            .allowsHitTesting(t == 0)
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
