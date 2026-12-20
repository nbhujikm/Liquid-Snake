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

// Both 3-way separation and 2-way reunion are sampled in reverse on cancellation.
// Left/right gaps are symmetric, so the two seams use one nine-node spring profile.
// Sampling the spring depends only on geometry. Keep one pair per dock across progress updates.
final class DockShapes: ObservableObject {
    private var cached: (DockMesh, DockMesh)?
    func meshes(width:CGFloat,height:CGFloat,side:CGFloat) -> (DockMesh, DockMesh) {
        if let pair = cached, pair.0.width == width, pair.0.height == height, pair.0.side == side {
            return pair
        }
        let pair = (DockMesh(width:width,height:height,side:side,gap:8,two:false),
                    DockMesh(width:width,height:height,side:side,gap:8,two:true))
        cached = pair
        return pair
    }
}

struct DockMesh {
    let width, height, side, gap: CGFloat
    let two:Bool
    private var samples = [[CGFloat]]()
    init(width:CGFloat,height:CGFloat,side:CGFloat,gap:CGFloat,two:Bool) {
        self.width = width
        self.height = height
        self.side = side
        self.gap = gap
        self.two = two
        var nodes = [CGFloat](repeating:0,count:9)
        var velocity = nodes
        samples.append(nodes)
        let dt: CGFloat = two ? 0.0022 : 0.0036
        for i in 1...100 {
            let target = RCMotion.ease((geometry(CGFloat(i)/100).contact-0.03)/0.78)
            for _ in 0..<(two ? 2 : 1) {
                let prev = nodes
                for j in 0..<9 {
                    let x = CGFloat(j)/4-1
                    let desired = target+(1-target)*x*x
                    let neighbour = (prev[max(0,j-1)]+prev[min(8,j+1)])/2
                    let force = 560*(desired-prev[j])+180*(neighbour-prev[j])-33*velocity[j]
                    velocity[j] += force*dt
                    nodes[j] += velocity[j]*dt
                    if nodes[j] < 0 || nodes[j] > 1.045 {
                        nodes[j] = min(1.045,max(0,nodes[j]))
                        velocity[j] = 0
                    }
                }
            }
            samples.append(nodes)
        }
    }
    func geometry(_ progress:CGFloat) -> (rects:[CGRect],contact:CGFloat,radius:CGFloat) {
        let t = RCMotion.ease(progress/0.72)
        let half = height/2
        let seam = two ? width/2 : width*side/max(1,width-2*gap)
        let w = side+(seam+half-side)*t
        let h = side+(height-side)*t
        let x = side+gap+(seam-half-side-gap)*t
        let a = CGRect(x:0,y:height-h,width:w,height:h)
        let b = CGRect(x:width-w,y:height-h,width:w,height:h)
        let c = CGRect(x:x,y:height-h,width:width-2*x,height:h)
        let r = h/2
        let distance = (two ? b.minX : c.minX)-a.maxX
        let contact = RCMotion.ease((0.42*r-distance)/(1.65*r))
        return (two ? [a,b] : [a,c,b],contact,r)
    }
    func outline(_ progress:CGFloat) -> Path {
        let t = max(0,min(1,progress))
        if t >= 1 { return Capsule().path(in:CGRect(x:0,y:0,width:width,height:height)) }
        let g = geometry(t)
        var path = Path()
        for rect in g.rects { path.addRoundedRect(in:rect,cornerSize:CGSize(width:g.radius,height:g.radius)) }
        if g.contact == 0 { return path }
        let i = min(99,Int(t*100))
        let mix = t*100-CGFloat(i)
        let settle = RCMotion.ease((t-0.72)/0.25)
        let radius = g.radius+(height/2-g.radius)*settle
        for (a,b) in zip(g.rects,g.rects.dropFirst()) {
            let middle = (a.maxX+b.minX)/2
            let left = min(a.maxX-g.radius,middle-g.radius*0.12)
            let right = max(b.minX+g.radius,middle+g.radius*0.12)
            var upper = [CGPoint](), lower = [CGPoint]()
            for j in 0..<9 {
                let n = samples[i][j]+(samples[i+1][j]-samples[i][j])*mix
                let k = CGFloat(j)/8
                let blend = n+(1-n)*settle
                let d = 2*k-1
                let h = radius*min(1.025,max(0.002,blend*g.contact+d*d*(1-g.contact)*0.30))
                let x = left+(right-left)*k
                upper.append(CGPoint(x:x,y:a.midY-h))
                lower.append(CGPoint(x:x,y:a.midY+h))
            }
            path.move(to:upper[0])
            for row in [upper,Array(lower.reversed())] {
                path.addLine(to:row[0])
                for j in 0..<8 {
                    let p = row[j], q = row[j+1], before = row[max(0,j-1)], after = row[min(8,j+2)]
                    let c1 = CGPoint(x:p.x+(q.x-before.x)/6,y:p.y+(q.y-before.y)/6)
                    let c2 = CGPoint(x:q.x-(after.x-p.x)/6,y:q.y-(after.y-p.y)/6)
                    path.addCurve(to:q,control1:c1,control2:c2)
                }
            }
            path.closeSubpath()
        }
        return path
    }
}

struct DockContour: Shape {
    let mesh:DockMesh
    var progress:CGFloat
    var animatableData:CGFloat {
        get { progress }
        set { progress = newValue }
    }
    func path(in rect:CGRect) -> Path {
        mesh.outline(progress).applying(CGAffineTransform(translationX:rect.minX,y:rect.minY))
    }
}

// RC.4 has two different paths. Entering Shorts divides the bar into three.
 // Raising the centre lets just the two outer controls reunite.
struct DockMotion<BodyContent: View>: View, Animatable {
    var split, raised: CGFloat
    let render: (CGFloat, CGFloat, Bool) -> BodyContent
    var animatableData: AnimatablePair<CGFloat,CGFloat> {
        get { AnimatablePair(split,raised) }
        set { split = newValue.first; raised = newValue.second }
    }
    var body: some View {
        // The carrier leads the side pieces, then settles a little above its resting position.
        let phase = min(1,max(0,raised))
        let lift = RCMotion.ease(phase/0.48) + 0.05*sin(.pi*phase) + max(0,raised-1)
        let join = RCMotion.ease((phase-0.45)/0.55)
        render(lift, max(1-min(1,max(0,split)),join), raised > 0)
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
            .offset(x:r.minX,y:r.minY-dest.minY)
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
