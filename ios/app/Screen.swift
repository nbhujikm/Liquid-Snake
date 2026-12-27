import UIKit
import SwiftUI
import AVKit
import Combine
import LiquidSnakeCore

final class Screen: UIViewController, AppleDisplay, AppleLogDisplay {
    private let model = Presentation()
    private lazy var playback = SystemPlayback { [weak self] item,seconds in
        self?.model.perform(item,seconds:seconds)
    }
    var ui: AppleScreen!
    private let movie = UIView()
    private let panelDriver = PanelDriver()
    let preview = UIView()
    func prepared(_ key:String) { model.previewKey = key }
    private var visibility: NSKeyValueObservation?
    private var allowLandscape = false
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        allowLandscape ? .allButUpsideDown : .portrait
    }
    override var prefersStatusBarHidden: Bool { allowLandscape && view.bounds.width > view.bounds.height }
    override var prefersHomeIndicatorAutoHidden: Bool { prefersStatusBarHidden }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let wide = prefersStatusBarHidden
        if wide != wasWide {
            wasWide = wide
            setNeedsStatusBarAppearanceUpdate()
            setNeedsUpdateOfHomeIndicatorAutoHidden()
        }
    }
    private var wasWide = false
    private func updateOrientation(_ enabled:Bool) {
        guard allowLandscape != enabled else { return }
        allowLandscape = enabled
        if #available(iOS 16.0, *) {
            setNeedsUpdateOfSupportedInterfaceOrientations()
            if !enabled && view.window?.windowScene?.interfaceOrientation.isLandscape == true {
                requestPortrait()
            }
        } else { UIViewController.attemptRotationToDeviceOrientation() }
        setNeedsStatusBarAppearanceUpdate()
    }
    private func requestPortrait() {
        if #available(iOS 16.0, *) {
            view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations:.portrait)) { [weak self] _ in
                self?.model.problem = "Для выхода из полного экрана поверните iPhone вертикально."
            }
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        _ = ShortsPlacement.active
        movie.isHidden = true
        model.returnToPortrait = { [weak self] in self?.requestPortrait() }
        visibility = movie.observe(\.isHidden, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.model.hasSurface = !self.movie.isHidden
            }
        }
        model.activate = { [weak self] item, text, seconds in
            self?.ui.activate(item: item, text: text, seconds: seconds)
        }
        let child = UIHostingController(rootView: MainUI(model:model,movie:movie,preview:preview,panelDriver:panelDriver))
        addChild(child)
        child.view.frame = view.bounds
        child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(child.view)
        child.didMove(toParent: self)
    }
    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        ui.attach(container: movie)
    }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        ui.detach(container: movie)
    }
    func videoAspect(_ ratio:CGFloat) { if model.videoAspect != ratio { model.videoAspect = ratio } }
    func setBackground(_ value:Bool) { playback.setBackground(value) }
    func diagnostics(state: TraceState) { model.logs.receive(state,page:model.page) }
    func display(page: ApplePage) {
        model.hasSurface = !movie.isHidden
        model.problem = ""
        model.metrics.received(page)
        model.rememberParents(for:page)
        model.page = page
        playback.update(page)
        updateOrientation(page.watch)
    }
    func progress(seconds: Double) { model.clock.seconds = seconds; playback.position(seconds) }
    func report(message: String) { model.problem = message }
}

private final class PlaybackClock: ObservableObject {
    @Published var seconds = 0.0
}

private final class Presentation: ObservableObject {
    @Published var page: ApplePage?
    // Keep the existing scroll view mounted while WATCH is presented.
    private(set) var beneathWatch: ApplePage?
    private var parents = [String:ApplePage]()
    @Published var channelTarget: String?
    private var channelScope = ""

    // Hold only the destination during the visual handoff. Re-resolve the live command.
    func finishChannel() {
        defer { channelTarget = nil }
        guard let key = channelTarget, let current = page, current.scopeKey == channelScope,
              let item = current.action("OPEN_CHANNEL",key) else { return }
        activate?(item,"",0)
    }
    func rememberParents(for next:ApplePage) {
        // WATCH is outside the path. Restoring it from a recommendation must
        // reuse the actual parent feed, not the Short just dismissed.
        let earlier = next.pathKeys.dropLast(next.modal ? 0 : 1)
        parents = parents.filter { earlier.contains($0.key) }
        if let old = page, !old.modal, earlier.contains(old.scopeKey) {
            parents[old.scopeKey] = old
        }
        if let old = beneathWatch, earlier.contains(old.scopeKey) {
            parents[old.scopeKey] = old
        }
        beneathWatch = next.watch ? next.pathKeys.last.flatMap { parents[$0] } : nil
    }
    // Only the immediate channel may reveal its source clip during a back gesture.
    // A new Short on the same navigation stack must never inherit that poster.
    func channelBackdrop(for page:ApplePage) -> AppleCard? {
        guard page.context.hasPrefix("CHANNEL:"), let key = page.pathKeys.dropLast().last,
              let parent = parents[key], parent.shorts else { return nil }
        return parent.current
    }
    func layers(for page:ApplePage) -> [ApplePage] {
        page.pathKeys.dropLast().suffix(1).compactMap { parents[$0] } + [page]
    }
    var tappedVideo: VideoOrigin?
    var returnToPortrait: (() -> Void)?
    @Published var problem = ""
    @Published var hasSurface = false
    @Published var previewKey = ""
    @Published var videoAspect: CGFloat = 16/9
    let clock = PlaybackClock()
    let metrics = FeedMetrics()
    let logs = LogModel()
    var activate: ((AppleItem, String, Double) -> Void)?
    func perform(_ item: AppleItem?, text: String = "", seconds: Double = 0) {
        guard let item = item, page?.items.contains(where: { $0 === item }) == true else { return }
        if item.action == "OPEN_CHANNEL", let current = page, current.watch || current.shorts {
            guard channelTarget == nil else { return }
            channelScope = current.scopeKey
            channelTarget = item.target
            return
        }
        activate?(item, text, seconds)
    }
}

private extension ApplePage {
    func action(_ name: String, _ target: String? = nil) -> AppleItem? {
        items.first { $0.action == name && (target == nil || $0.target == target) }
    }
    var roots: [String] {
        guard !modal else { return [] }
        let available = Set(items.filter { $0.group == "NAV_BAR" }.map(\.target) + [root])
        let order = ["HOME","SHORTS","SUBSCRIPTIONS","SETTINGS","SEARCH"]
        return order.filter { available.contains($0) } + available.subtracting(order).sorted()
    }
    var channelClips: Bool {
        context.hasPrefix("CHANNEL:") && sections.contains { $0.selected && $0.key == "shorts" }
    }
    var shortRoot: Bool { root == "SHORTS" && atRoot }
    var watch: Bool { context == "WATCH" }
    var playerItems: [AppleItem] {
        items.filter { $0.group == "PLAYER" && !$0.action.hasPrefix("MEDIA.") && $0.action != "SEEK" && !(shortRoot && $0.action == "STOP") }
    }
}

private let labels = [
    "HOME":"Главная", "SHORTS":"Shorts", "SUBSCRIPTIONS":"Подписки", "SEARCH":"Поиск",
    "SETTINGS":"Настройки", "BACK":"Назад", "PAUSE":"Пауза", "RESUME":"Продолжить",
    "NEXT":"Следующий ролик", "PREVIOUS":"Предыдущий ролик", "STOP":"Закрыть плеер",
    "EXPAND":"Развернуть", "RESTORE":"Вернуться к видео", "RETRY_PLAYBACK":"Повторить запуск",
    "OPEN_COMMENTS":"Комментарии", "CLOSE_COMMENTS":"Свернуть комментарии",
    "MORE_COMMENTS":"Ещё комментарии", "RETRY_COMMENTS":"Загрузить комментарии снова",
    "LOAD_MORE":"Показать ещё", "RETRY":"Повторить", "REFRESH":"Обновить",
    "START_SHORTS":"Смотреть Shorts", "PIP_ENABLED":"Мини-плеер", "MEDIA.AUTO_SHORT":"Автопереход Shorts", "AUTOPLAY":"Автовоспроизведение"
]
private let symbols = [
    "HOME":"house", "SHORTS":"play.rectangle.on.rectangle", "SUBSCRIPTIONS":"rectangle.stack",
    "SETTINGS":"gearshape", "SEARCH":"magnifyingglass", "PAUSE":"pause.fill",
    "RESUME":"play.fill", "NEXT":"forward.end.fill", "PREVIOUS":"backward.end.fill",
    "STOP":"xmark", "EXPAND":"arrow.up.left.and.arrow.down.right", "RESTORE":"arrow.uturn.backward",
    "RETRY_PLAYBACK":"arrow.clockwise", "REFRESH":"arrow.clockwise", "BACK":"chevron.backward"
]

private struct MovieSlot: UIViewRepresentable {
    let movie: UIView
    func makeUIView(context: Context) -> UIView { movie }
    func updateUIView(_ view: UIView, context: Context) {}
}

private struct Glyph: SwiftUI.View {
    let name: String
    let title: String
    let hit: () -> Void
    var body: some SwiftUI.View {
        Button(action:hit) {
            Image(systemName:name).font(.system(size:18, weight:.medium))
                .frame(width:44, height:44).contentShape(Rectangle())
        }.buttonStyle(RCButton(.circle)).accessibilityLabel(Text(title))
    }
}

private struct Artwork: SwiftUI.View {
    let source: String
    var avatar = false
    var fallback = ""
    private var url: URL? {
        guard let url = URL(string:source), url.scheme == "https", let host = url.host?.lowercased(),
              ["ytimg.com","ggpht.com","googleusercontent.com","youtube.com"].contains(where:{
                  host == $0 || host.hasSuffix("." + $0)
              }) else { return nil }
        return url
    }
    var body: some SwiftUI.View {
        GeometryReader { proxy in
            ZStack {
                LinearGradient(colors:[Color.blue.opacity(0.18),Color.indigo.opacity(0.12)],
                               startPoint:.topLeading,endPoint:.bottomTrailing)
                AsyncImage(url:url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                            .frame(width:proxy.size.width,height:proxy.size.height).clipped()
                    } else if avatar && !fallback.isEmpty {
                        Text(String(fallback.prefix(1)).uppercased()).font(.caption.bold()).foregroundColor(.primary)
                    } else {
                        Image(systemName:avatar ? "person.fill" : "play.rectangle")
                            .font(avatar ? .caption : .title2).foregroundColor(.secondary)
                    }
                }
            }
        }.clipped().accessibilityHidden(true)
    }
}

private final class ScrubLock: ObservableObject {
    @Published private(set) var owner: UUID?
    var busy: Bool { owner != nil }
    func begin(_ id: UUID) -> Bool {
        if owner == nil { owner = id }
        return owner == id
    }
    func end(_ id: UUID) {
        // Simultaneous parent recognizers can finish in the same touch delivery.
        DispatchQueue.main.async { [weak self] in
            if self?.owner == id { self?.owner = nil }
        }
    }
}

private struct Timeline: SwiftUI.View {
    @EnvironmentObject private var scrub: ScrubLock
    @GestureState private var tracking = false
    @State private var token = UUID()
    @ObservedObject var clock: PlaybackClock
    let duration: Double
    let compact: Bool
    var trackHeight: CGFloat = 22
    let seek: ((Double) -> Void)?
    @State private var drag: Double?
    private func release() {
        drag = nil
        scrub.end(token)
    }
    private var value: Double { min(max(drag ?? clock.seconds,0),duration) }
    private func time(_ seconds: Double) -> String {
        let s = Int(seconds)
        return s >= 3600 ? String(format:"%d:%02d:%02d",s/3600,s/60%60,s%60)
            : String(format:"%d:%02d",s/60,s%60)
    }
    var body: some SwiftUI.View {
        HStack(spacing:8) {
            if !compact { Text(time(value)) }
            GeometryReader { proxy in
                let width = max(proxy.size.width,1)
                ZStack(alignment:.leading) {
                    Capsule().fill(Color.secondary.opacity(0.28))
                    Capsule().fill(Color.primary)
                        .frame(width:width * CGFloat(value / max(duration,0.001)))
                }
                .frame(height:drag != nil ? 7 : compact ? 3 : 4)
                .frame(maxHeight:.infinity)
                .contentShape(Rectangle())
                .highPriorityGesture(DragGesture(minimumDistance:0)
                    .updating($tracking) { _,active,_ in active = true }
                    .onChanged { point in
                        guard seek != nil, duration > 0, scrub.begin(token) else { return }
                        InteractionWindow.current?.claimControl(exclusive:true)
                        drag = duration * Double(min(1,max(0,point.location.x / width)))
                    }.onEnded { _ in
                        if scrub.owner == token, let selected = drag { seek?(selected) }
                        release()
                    }, including:seek == nil ? .none : .all)
            }.frame(height:compact ? trackHeight : 44)
            if !compact { Text("−" + time(duration-value)) }
        }
        .onChange(of:tracking) { if !$0 { release() } }
        .onDisappear { release() }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.willResignActiveNotification)) { _ in
            release()
        }
        .font(.caption.monospacedDigit())
        .accessibilityElement(children:.ignore)
        .accessibilityLabel("Позиция видео")
        .accessibilityValue(Text(time(value) + " из " + time(duration)))
        .modifier(SeekAccessibility(duration:duration,value:value,seek:seek))
    }
}

private struct SeekAccessibility: ViewModifier {
    let duration, value: Double
    let seek: ((Double) -> Void)?

    @ViewBuilder func body(content: Content) -> some SwiftUI.View {
        if let seek = seek, duration > 0 {
            content.accessibilityAdjustableAction { direction in
                seek(min(duration,max(0,value + (direction == .increment ? 10 : -10))))
            }
        } else { content }
    }
}


// UIKit owns the glass selection lens, including drag tracking and reselection.
// This is the only bottom surface in the full and two-row layouts.
private struct RootTabStrip: UIViewRepresentable {
    let roots: [String]
    let selected: String
    let interactive: Bool
    let select: (String) -> Void

    final class Coordinator: NSObject, UITabBarDelegate {
        var keys: [String] = []
        var choose: ((String) -> Void)?

        func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
            guard keys.indices.contains(item.tag) else { return }
            choose?(keys[item.tag])
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UITabBar {
        let view = UITabBar()
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITabBar, context: Context) {
        let coordinator = context.coordinator
        view.isUserInteractionEnabled = interactive
        view.accessibilityElementsHidden = !interactive
        coordinator.choose = interactive ? select : nil
        if roots != coordinator.keys {
            coordinator.keys = roots
            view.items = roots.enumerated().map { index, key in
                let item = UITabBarItem(title:labels[key] ?? key,
                    image:UIImage(systemName:symbols[key] ?? "square.grid.2x2"),tag:index)
                item.accessibilityIdentifier = "tab." + key
                return item
            }
        }
        if let index = roots.firstIndex(of:selected), view.selectedItem?.tag != index {
            view.selectedItem = view.items?[index]
        }
    }

    static func dismantleUIView(_ view: UITabBar, coordinator: Coordinator) {
        view.delegate = nil
        coordinator.choose = nil
    }
}

private struct PanelTarget: Equatable {
    let form: PanelMotion.Form
    let expanded: Bool
    let progress: CGFloat
    let reduced: Bool
}

private extension PanelMetrics {
    init(availableWidth: CGFloat) {
        if #available(iOS 26.0,*) { self.init(width:availableWidth,floating:true) }
        else { self.init(width:availableWidth,floating:false) }
    }
}

// A circular end cap rolls out into a shallow dome on the tab bar rim.
// Keep the same glass identity from the wide player through absorption.
private struct PanelGlassShape: Shape {
    let contact: CGFloat

    func path(in rect: CGRect) -> Path {
        guard contact > 0 else { return Capsule().path(in:rect) }
        let k: CGFloat = 0.55228475
        let rx = rect.width/2
        let ry = rect.height/2
        let side = rect.midY + contact*ry
        let slope = k*ry*(1-contact)
        let flare = 0.55*rx*contact
        var path = Path()
        path.move(to:CGPoint(x:rect.midX,y:rect.minY))
        path.addCurve(to:CGPoint(x:rect.maxX,y:side),
                      control1:CGPoint(x:rect.midX+k*rx,y:rect.minY),
                      control2:CGPoint(x:rect.maxX-flare,y:side-slope))
        path.addCurve(to:CGPoint(x:rect.midX,y:rect.maxY),
                      control1:CGPoint(x:rect.maxX,y:side+slope),
                      control2:CGPoint(x:rect.midX+k*rx,y:rect.maxY))
        path.addCurve(to:CGPoint(x:rect.minX,y:side),
                      control1:CGPoint(x:rect.midX-k*rx,y:rect.maxY),
                      control2:CGPoint(x:rect.minX,y:side+slope))
        path.addCurve(to:CGPoint(x:rect.midX,y:rect.minY),
                      control1:CGPoint(x:rect.minX+flare,y:side-slope),
                      control2:CGPoint(x:rect.midX-k*rx,y:rect.minY))
        path.closeSubpath()
        return path
    }
}

private struct CapsuleProgress: SwiftUI.View {
    @ObservedObject var clock: PlaybackClock
    let duration: Double
    let preview: Double?
    var body: some SwiftUI.View {
        GeometryReader { frame in
            let part = duration > 0 ? min(1,max(0,(preview ?? clock.seconds)/duration)) : 0
            if part > 0 {
                RoundedRectangle(cornerRadius:5,style:.continuous)
                    .fill(Color.red.opacity(0.38))
                    .frame(width:frame.size.width*CGFloat(part))
            }
        }.clipShape(Capsule()).allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct ShortsPanel: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let width: CGFloat
    let backProgress: CGFloat
    let availableHeight: CGFloat
    let safeBottom: CGFloat
    let comments: () -> Void
    let share: () -> Void
    let typing: Bool
    @State private var lift: CGFloat = 0
    @State private var origin: CGFloat = 0
    @State private var vertical: Bool?
    @State private var sample: (Date,CGFloat)?
    @State private var velocity: CGFloat = 0
    @State private var preview: Double?
    @State private var owner = UUID()
    @GestureState private var draggingPanel = false
    private var travel: CapsuleTravel {
        CapsuleTravel(limit:max(90,availableHeight*0.60-safeBottom-metrics.baseline-22),
                      intermediate:ShortsPlacement.active == .drawer)
    }
    @SwiftUI.Binding var expanded: Bool
    @SwiftUI.Binding var absorbing: Bool
    let namespace: Namespace.ID
    @EnvironmentObject private var scrub: ScrubLock
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Environment(\.colorSchemeContrast) private var contrast
    @ObservedObject var driver: PanelDriver
    @Namespace private var glass
    private var metrics: PanelMetrics { PanelMetrics(availableWidth:width) }
    private var scale: CGFloat { metrics.scale }
    // Only the accepted CONTROL route and the local disclosure change
    // the target. Player readiness and feed data affect the contents only.
    private var form: PanelMotion.Form {
        if page.shortRoot { return expanded ? .expanded : .compact }
        return page.root == "SHORTS" ? .channel : .normal
    }
    private var target: PanelTarget {
        PanelTarget(form:form,expanded:expanded,progress:backProgress,
                    reduced:reduceMotion)
    }
    private func update(_ next: PanelTarget) {
        // The one-argument SwiftUI onChange closure captures the previous
        // view. Use the supplied new value for every part of the target.
        if next.progress > 0 && next.form == .channel && !next.reduced {
            driver.previewBack(next.progress,expanded:next.expanded)
        } else {
            driver.move(next.form,reduce:next.reduced)
        }
    }
    private var systemTabs: Bool {
        driver.motion.tabsReady && driver.motion.form != .compact
    }

    private func select(_ key: String) {
        guard !scrub.busy, !absorbing, let current = model.page, current.scopeKey == page.scopeKey else { return }
        if current.shortRoot && key == "SHORTS" { expanded.toggle() }
        else { model.perform(current.action("SELECT_ROOT",key)) }
    }

    @ViewBuilder private func surface(_ id: String, _ w: CGFloat, _ h: CGFloat,
                                      contact: CGFloat = 0, opacity: CGFloat = 1) -> some SwiftUI.View {
        // Controls sit above this surface. During a split or an unavailable
        // command the glass still owns its footprint, including button gaps.
        let shape = PanelGlassShape(contact:contact)
        material(id,w,h,shape:shape)
            .opacity(Double(opacity))
            .contentShape(shape)
            .onTapGesture { }
            .accessibilityHidden(true)
    }

    @ViewBuilder private func material(_ id: String, _ w: CGFloat, _ h: CGFloat,
                                       shape: PanelGlassShape) -> some SwiftUI.View {
        let base = Color.clear.frame(width:max(0,w),height:max(0,h))
        if opaque || contrast == .increased {
            base.background(Color(uiColor:.secondarySystemBackground),in:shape)
        } else {
#if compiler(>=6.2)
            if #available(iOS 26.0,*) {
                if id == "left" || id == "crest" || (id == "player" && driver.motion.layout.bridge > 0) {
                    base.glassEffect(.regular,in:shape)
                        .glassEffectUnion(id:"lower",namespace:glass)
                } else {
                    base.glassEffect(.regular,in:shape).glassEffectID(id,in:glass)
                }
            } else { base.background(.regularMaterial,in:shape) }
#else
            base.background(.regularMaterial,in:shape)
#endif
        }
    }

    private func materials(_ g: PanelLayout) -> some SwiftUI.View {
        let scale = metrics.scale(for:g)
        let diameter = 2*g.radius
        let expansion = panelEase((diameter-48)/12)
        let height = metrics.compactHeight+(metrics.glassHeight-metrics.compactHeight)*expansion
        let stretch = 1-0.034*g.bump
        let paired = g.reach >= g.right-g.left-0.01
        let outer = (g.right+g.radius)*scale
        let leftWidth = max(height,(diameter+g.reach)*scale)
        return ZStack {
            if !systemTabs {
                surface("left",leftWidth*stretch,height,opacity:g.lowerGlassOpacity)
                    .offset(x:-outer+leftWidth/2)
#if compiler(>=6.2)
                if #available(iOS 26.0,*), paired, g.bump > 0, !opaque, contrast != .increased {
                    // Union the raised lip with the same lower glass during lift.
                    surface("crest",86*scale,height*0.7)
                        .offset(y:-height*0.15-10*g.bump*scale)
                        .allowsHitTesting(false)
                }
#endif
                if !paired {
                    surface("right",height,height,opacity:g.lowerGlassOpacity)
                        .offset(x:outer-height/2)
                }
            }
            if g.bridge > 0 {
                // The rim rises before the droplet separates, including interactive pop.
                let lip = 16*scale*g.bridge
                surface("crest",max(32,86*scale*g.bridge),2*lip,contact:1,opacity:g.bridge)
                    .offset(y:-metrics.glassHeight/2+2)
                    .allowsHitTesting(false)
            }
            if g.width > 0 {
                let frame = metrics.playerFrame(g,overSystemBar:systemTabs)
                if frame.opacity > 0 {
                    surface("player",frame.width,frame.height,contact:frame.contact)
                        .offset(y:frame.centerY)
                        .opacity(Double(frame.opacity))
                }
            }
        }.accessibilityHidden(true)
    }

    @ViewBuilder private func glassGroup(_ g: PanelLayout) -> some SwiftUI.View {
#if compiler(>=6.2)
        if #available(iOS 26.0,*) {
            GlassEffectContainer(spacing:8*scale) { materials(g) }
        } else { materials(g) }
#else
        materials(g)
#endif
    }

    private func tab(_ index: Int, _ g: PanelLayout) -> some SwiftUI.View {
        let scale = metrics.scale(for:g)
        let key = page.roots[index]
        let left = key == "SHORTS", right = key == "SEARCH"
        let position = g.tabPosition(index,count:page.roots.count,key:key)
        let inset = (metrics.compactHeight-48*scale)*g.shift*(1-g.alignment)/2
        let x = position*scale + (left ? inset : right ? -inset : 0)
        let compact = g.shift > 0.45
        let active = key == page.root
        let opacity = g.visibility(key,index:index)
        let ready = !systemTabs && (left || right) && g.stripOpacity < 0.55
        let title = labels[key] ?? key
        return Button { select(key) } label: {
            VStack(spacing:1+g.alignment) {
                Image(systemName:symbols[key] ?? "square.grid.2x2")
                    .font(.system(size:20+2*g.alignment,weight:.medium))
                Text(title).font(.caption2).lineLimit(1).minimumScaleFactor(0.65)
                    .frame(height:14*g.labels).opacity(Double(g.labels)).clipped()
            }
            .frame(width:max(44,(72.8-24.8*g.shift)*scale),height:max(44,48*scale))
            .foregroundColor(active ? .blue : .primary).contentShape(Capsule())
        }
        .buttonStyle(RCButton(.shared))
        .accessibilityLabel(Text(compact && left ? "Shorts, раскрыть навигацию" : title))
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier(compact && left ? "shorts.sections" : compact && right ? "shorts.search" : "tab."+key)
        .blur(radius:index == 2 || index == 3 ? 4*g.blur : 0)
        .scaleEffect(key == "HOME" ? 1-0.36*(1-g.home) : 1)
        .opacity(Double(opacity*(1-g.stripOpacity))).offset(x:x)
        .allowsHitTesting(ready && !scrub.busy && opacity > 0.9)
        .accessibilityHidden(!ready || opacity <= 0.9)
    }

    private func tabs(_ g: PanelLayout) -> some SwiftUI.View {
        let interactive = (systemTabs || g.stripOpacity >= 0.55) && !scrub.busy && !typing && !absorbing
        return ZStack {
            // Keep UIKit and its selection lens mounted through the swipe.
            // Only the visible, settled controls may receive touches.
            RootTabStrip(roots:page.roots,selected:page.root,interactive:interactive,select:select)
                .frame(width:metrics.tabWidth,height:metrics.tabHeight)
                .scaleEffect(x:1-0.034*min(0,g.bump),y:1)
                .offset(y:metrics.tabOffset)
                .opacity(systemTabs ? 1 : Double(g.stripOpacity))
                .allowsHitTesting(interactive)
                .accessibilityHidden(!interactive)
            if !systemTabs {
                ForEach(page.roots.indices,id:\.self) { i in tab(i,g) }
            }
        }
        .frame(width:width,height:metrics.glassHeight)
        .background(GeometryReader { proxy in
            Color.clear.preference(key:NavigationBounds.self,value:proxy.frame(in:.named("display")).insetBy(dx:(width-metrics.glassWidth)/2,dy:0))
        })
    }

    private func control(_ command: AppleItem) -> some SwiftUI.View {
        Button { if !scrub.busy { model.perform(command) } } label: {
            Image(systemName:symbols[command.action] ?? "play.circle")
                .frame(width:44,height:44).contentShape(Rectangle())
        }.buttonStyle(RCButton(.shared)).accessibilityLabel(Text(labels[command.action] ?? command.action))
    }

    private func accessory(_ g: PanelLayout) -> some SwiftUI.View {
        let card = page.current
        let channel = page.action("OPEN_CHANNEL",card?.channelKey ?? "")
        let name = [card?.author,card?.channelKey].compactMap { $0 }.first { !$0.isEmpty } ?? (page.loading || page.detailsLoading ? "Загрузка…" : "Автор недоступен")
        let confirmed = page.playingShort && !page.viewedKey.isEmpty && page.pendingKey.isEmpty && page.viewedKey == page.activeKey
        return HStack(spacing:0) {
            Button { if !scrub.busy { model.perform(channel) } } label: {
                Artwork(source:card?.avatarURL ?? "",avatar:true,fallback:name)
                    .frame(width:32,height:32).clipShape(RoundedRectangle(cornerRadius:9))
                    .frame(width:44,height:44).contentShape(Rectangle())
            }.buttonStyle(RCButton(.shared)).disabled(channel == nil)
                .accessibilityLabel(Text("Канал "+name))
                .accessibilityHidden(true)
            VStack(alignment:.leading,spacing:0) {
                Button { if !scrub.busy { model.perform(channel) } } label: {
                    VStack(alignment:.leading,spacing:0) {
                        Text(card?.title ?? "").font(.caption.bold())
                        Text(name).font(.caption2).foregroundColor(.secondary)
                    }.lineLimit(1).frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                }.buttonStyle(RCButton(.shared)).disabled(channel == nil)
                    .accessibilityIdentifier("shorts.author")
            }
            .frame(height:44).contentShape(Rectangle())
            .accessibilityElement(children:.contain)
            .accessibilityAction(named:Text("Описание ролика")) { settle(travel.limit) }
            .simultaneousGesture(capsuleDrag(max(1,g.width*metrics.scale(for:g)-98)))
            if confirmed && !page.buffering, let item = page.action("RESUME") ?? page.action("PAUSE") {
                control(item)
            } else {
                Color.clear.frame(width:44,height:44).accessibilityHidden(true)
            }
        }.padding(.horizontal,5).dynamicTypeSize(...DynamicTypeSize.large)
    }

    private func settle(_ value:CGFloat) {
        let target = min(travel.limit,max(0,value))
        withAnimation(reduceMotion ? nil : .spring(response:0.34,dampingFraction:0.9)) {
            lift = target
            absorbing = target > 0
        }
    }
    private func finishDrag() {
        preview = nil
        vertical = nil
        sample = nil
        velocity = 0
        scrub.end(owner)
    }
    private func capsuleDrag(_ space:CGFloat) -> some Gesture {
        DragGesture(minimumDistance:5,coordinateSpace:.global)
            .updating($draggingPanel) { _,state,_ in state = true }
            .onChanged { drag in
                guard !page.viewedKey.isEmpty else { return }
                if vertical == nil {
                    vertical = abs(drag.translation.height) >= abs(drag.translation.width)
                    origin = lift
                }
                if vertical == true {
                    let y = -drag.translation.height
                    if let (time,last) = sample {
                        let elapsed = drag.time.timeIntervalSince(time)
                        if elapsed >= 0.04 {
                            velocity = elapsed <= 0.12 ? (y-last)/CGFloat(elapsed) : 0
                            sample = (drag.time,y)
                        }
                    } else { sample = (drag.time,y) }
                    lift = max(0,min(travel.limit,origin+y))
                    absorbing = lift > 0
                } else if travel.description(lift) == 0, page.duration > 0, page.activeKey == page.viewedKey,
                          page.action("SEEK") != nil, scrub.begin(owner) {
                    let start = drag.startLocation.x - (width-space)/2
                    preview = page.duration*Double(min(1,max(0,(start+drag.translation.width)/space)))
                }
            }
            .onEnded { drag in
                if vertical == true {
                    let speed = sample.map { drag.time.timeIntervalSince($0.0) < 0.10 ? velocity : 0 } ?? 0
                    settle(travel.target(lift,velocity:speed))
                } else if let value = preview, let current = model.page,
                          current.viewedKey == page.viewedKey, current.sessionKey == page.sessionKey {
                    model.perform(current.action("SEEK"),seconds:value)
                }
                finishDrag()
            }
    }

    private func player(_ g: PanelLayout) -> some SwiftUI.View {
        let progress = travel.description(lift)
        let start = max(1,g.width*metrics.scale(for:g))
        let w = start + (width-start)*progress
        let extra = progress*(safeBottom+metrics.baseline-metrics.playerY(g)-22)
        let h = max(44,metrics.playerHeight(g))+lift+extra
        let radius = 22*(1-progress)
        let confirmed = page.playingShort && page.activeKey == page.viewedKey && page.pendingKey.isEmpty
        return VStack(spacing:0) {
            accessory(g)
                .frame(height:44)
                .overlay(alignment:.top) {
                    Capsule().fill(.secondary).frame(width:32,height:3).allowsHitTesting(false)
                }
                .background(CapsuleProgress(clock:model.clock,duration:confirmed ? page.duration : 0,preview:preview)
                    .opacity(Double(max(0,1-progress/0.16))))
            if travel.intermediate && lift > 0 {
                HStack {
                    AccountButtons(page:page,model:model,drawer:true)
                    Glyph(name:"bubble.right",title:"Комментарии") { comments() }
                    if let subscribe = page.action("NET.SUBSCRIBE") {
                        Glyph(name:"person.badge.plus",title:"Подписаться") { model.perform(subscribe) }
                    }
                    if !page.shareURL.isEmpty { Glyph(name:"square.and.arrow.up",title:"Поделиться") { share() } }
                    Glyph(name:"chevron.down",title:"Свернуть") { settle(0) }
                }.frame(height:travel.step).allowsHitTesting(lift >= travel.step)
            }
            if progress > 0 {
                HStack {
                    Text("Описание").font(.headline)
                    Spacer()
                    Glyph(name:"xmark",title:"Закрыть описание") { settle(0) }
                }.padding(.horizontal,16)
                ScrollView {
                    Text(page.shortDescription.isEmpty ? (page.detailsLoading ? "Загрузка…" : "У этого Shorts нет описания") : page.shortDescription)
                        .frame(maxWidth:.infinity,alignment:.leading).padding(.horizontal,16).padding(.bottom,safeBottom+16)
                }
            }
        }
        .frame(width:w,height:h,alignment:.top)
        .background {
            if lift > 0 {
                RoundedRectangle(cornerRadius:22,style:.continuous).fill(.regularMaterial)
                    .padding(.bottom,-22*progress)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius:radius,style:.continuous))
        .offset(y:(extra-lift)/2)
        .onChange(of:draggingPanel) { active in
            if !active && vertical != nil {
                if vertical == true { settle(travel.target(lift,velocity:0)) }
                finishDrag()
            }
        }
        .onChange(of:page.viewedKey) { _ in finishDrag(); settle(0) }
        .onDisappear { finishDrag(); lift = 0; absorbing = false }
    }

    var body: some SwiftUI.View {
        let g = driver.motion.layout
        let hand = metrics.handOpacity(g)
        let ready = g.content > 0.95 && page.shortRoot && !typing
        ZStack {
            if !systemTabs || g.width > 0 {
                glassGroup(g).transition(.identity)
            }
            tabs(g).allowsHitTesting(!typing && !absorbing).accessibilityHidden(typing || absorbing)
            if page.shortRoot && g.content > 0 {
                player(g)
                    .opacity(Double(g.content)).blur(radius:4*g.blur*(1-g.content))
                    .offset(y:metrics.playerY(g))
                    .allowsHitTesting(ready).accessibilityHidden(!ready)
            }
            if hand > 0 {
                Text("✋").font(.system(size:24.5*scale))
                    .rotationEffect(.radians(Double(g.angle)),anchor:UnitPoint(x:0.5,y:0.8))
                    .scaleEffect(0.64+0.36*hand).opacity(Double(hand))
                    .offset(y:metrics.playerY(g)).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .frame(width:width,height:2*metrics.baseline)
        // Include the upper row inside the panel's layout bounds. The clear
        // space surrounding the capsules has no gesture or content shape.
        .padding(.top,metrics.rise+metrics.rowHeight/2)
        .opacity(typing && !driver.motion.running ? 0 : 1)
        .allowsHitTesting(!typing || driver.motion.running)
        .accessibilityHidden(typing)
        .animation(reduceMotion ? .easeOut(duration:0.14) : nil,value:form)
        .onAppear {
            driver.resume(UIApplication.shared.applicationState != .background)
            update(target)
        }
        .onDisappear { driver.resume(false) }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.didEnterBackgroundNotification)) { _ in
            driver.resume(false)
        }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.didBecomeActiveNotification)) { _ in
            driver.resume(true)
        }
        .onChange(of:target) { next in update(next) }
    }
}


private struct FeedCard: SwiftUI.View {
    let row: AppleCard
    let page: ApplePage
    let model: Presentation
    let width: CGFloat
    var narrow = false
    private var play: AppleItem? {
        page.action(row.kind == "PLAYLIST" ? "PLAY_PLAYLIST" : "PLAY",row.key)
    }
    var body: some SwiftUI.View {
        let channel = page.action("OPEN_CHANNEL",row.channelKey)
        let info = [row.author,row.subtitle].filter { !$0.isEmpty }.joined(separator:" · ")
        VStack(alignment:.leading,spacing:0) {
            if play != nil || row.kind == "SHORT" || row.kind == "VIDEO" {
                GeometryReader { source in
                    Button {
                        if row.kind != "SHORT" {
                            model.tappedVideo = VideoOrigin(key:row.key,image:row.imageURL,rect:source.frame(in:.named("display")))
                        }
                        model.perform(play)
                    } label: {
                        ZStack(alignment:.bottomTrailing) {
                            Artwork(source:row.imageURL)
                            if row.kind == "PLAYLIST" {
                                Label("Плейлист",systemImage:"rectangle.stack.fill").font(.caption.bold())
                                    .padding(7).controlGlass(Capsule()).padding(8)
                            } else if play != nil {
                                Image(systemName:"play.fill").font(.caption.bold())
                                    .frame(width:32,height:32).controlGlass(Circle()).padding(10)
                            }
                        }
                        .frame(width:width,height:width * (narrow ? 16.0/9.0 : 9.0/16.0))
                        .clipShape(RoundedRectangle(cornerRadius:narrow ? 14 : 0,style:.continuous))
                    }.disabled(play == nil).buttonStyle(RCButton(.shared)).accessibilityLabel(Text(row.title.isEmpty ? "Воспроизвести" : row.title))
                }.frame(width:width,height:width * (narrow ? 16.0/9.0 : 9.0/16.0))
            }
            HStack(alignment:.top,spacing:10) {
                if !narrow && (!row.author.isEmpty || channel != nil) {
                    Button { model.perform(channel) } label: {
                        Artwork(source:row.avatarURL,avatar:true,fallback:row.author)
                            .frame(width:36,height:36).clipShape(Circle()).frame(width:44,height:44)
                    }.disabled(channel == nil).buttonStyle(RCButton(.circle))
                        .accessibilityLabel(Text("Канал " + row.author))
                }
                VStack(alignment:.leading,spacing:4) {
                    if !row.title.isEmpty {
                        Text(row.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                    }
                    if !info.isEmpty { Text(info).font(.caption).foregroundColor(.secondary).lineLimit(2) }
                    if !row.bodyText.isEmpty { Text(row.bodyText).font(.body).fixedSize(horizontal:false,vertical:true) }
                }.frame(maxWidth:.infinity, alignment:.leading).padding(.vertical,5)
            }.padding(.horizontal,narrow ? 0 : 14).padding(.vertical,5)
            if !narrow { Divider() }
        }
    }
}

private struct FeedBlock: Identifiable {
    let id: String
    var cards: [AppleCard]
    var shorts: Bool { cards.first?.kind == "SHORT" }
    static func make(_ rows: [AppleCard]) -> [FeedBlock] {
        var blocks = [FeedBlock]()
        for (index,card) in rows.enumerated() {
            if card.kind == "SHORT" && blocks.last?.shorts == true {
                blocks[blocks.count-1].cards.append(card)
            } else {
                blocks.append(FeedBlock(id:"\(index)-"+card.key,cards:[card]))
            }
        }
        return blocks
    }
}

// Local diagnostic only. Keep aggregate counts, never queries, titles or channel identifiers.
private final class FeedMetrics {
    private(set) var counts = [String:(total:Int, mounted:Int)]()
    private var seen = [String:Set<Int>]()
    private var scopes = [String:Int]()

    private func section(_ page: ApplePage) -> String {
        page.context.hasPrefix("CHANNEL:") ? "CHANNEL" : page.context
    }

    func received(_ page: ApplePage) {
        let key = section(page)
        guard ["HOME","SEARCH","WATCH","CHANNEL"].contains(key), !page.loading else { return }
        let scope = [page.scopeKey,page.query,page.rows.first?.key ?? ""].hashValue
        if scopes[key] != scope {
            scopes[key] = scope
            seen[key] = []
        }
        counts[key] = (page.rows.count,seen[key]?.count ?? 0)
    }

    func appeared(_ row: AppleCard, in page: ApplePage) {
        let key = section(page)
        guard counts[key] != nil,
              let index = page.rows.firstIndex(where:{ $0.key == row.key }) else { return }
        seen[key,default:[]].insert(index)
        counts[key] = (page.rows.count,seen[key]?.filter { $0 < page.rows.count }.count ?? 0)
    }
}

private struct OutputPicker: UIViewRepresentable {
    func makeUIView(context:Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.tintColor = .white
        picker.activeTintColor = .systemBlue
        picker.prioritizesVideoDevices = true
        return picker
    }
    func updateUIView(_ view:AVRoutePickerView,context:Context) {}
}

private struct AccountButtons: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    var vertical = false
    var drawer = false
    @State private var save = false
    @State private var playlist = ""
    private func action(_ name:String, _ icon:String, _ label:String, _ value:String = "") -> some SwiftUI.View {
        Button {
            if name == "SAVE_VIDEO" { save = true }
            else { model.perform(page.action("NET."+name),text:value) }
        } label: {
            Image(systemName:icon).frame(width:44,height:44).contentShape(Rectangle())
        }.accessibilityLabel(label)
    }
    @ViewBuilder private var buttons: some SwiftUI.View {
        if page.action("NET.RATE_VIDEO") != nil {
            action("RATE_VIDEO",page.rating == "like" ? "hand.thumbsup.fill" : "hand.thumbsup",
                   page.rating == "like" ? "Убрать отметку «Нравится»" : "Нравится",page.rating == "like" ? "none" : "like")
            action("RATE_VIDEO",page.rating == "dislike" ? "hand.thumbsdown.fill" : "hand.thumbsdown",
                   page.rating == "dislike" ? "Убрать отметку «Не нравится»" : "Не нравится",page.rating == "dislike" ? "none" : "dislike")
        }
        if !drawer {
            if page.action("NET.SUBSCRIBE") != nil { action("SUBSCRIBE","person.badge.plus","Подписаться") }
            else if page.subscribed { Image(systemName:"person.fill.checkmark").accessibilityLabel("Подписка оформлена") }
            if page.action("NET.SAVE_VIDEO") != nil {
                action("SAVE_VIDEO",page.savedVideo ? "bookmark.fill" : "bookmark","Сохранить в плейлист")
            }
        }
    }
    var body: some SwiftUI.View {
        Group {
            if vertical { VStack(spacing:2) { buttons } }
            else { HStack(spacing:2) { buttons } }
        }
        .sheet(isPresented:$save) {
            VStack(alignment:.leading,spacing:16) {
                Text("Сохранить в плейлист").font(.title2.bold())
                TextField("ID вашего плейлиста (PL…)",text:$playlist)
                    .textInputAutocapitalization(.never).disableAutocorrection(true).textFieldStyle(.roundedBorder)
                Text("Google запросит отдельное разрешение на запись для этого действия.").font(.footnote)
                HStack {
                    Button("Отмена") { save = false }
                    Spacer()
                    Button("Продолжить") {
                        let id = page.viewedKey
                        let value = playlist
                        save = false
                        Task { @MainActor in
                            try? await Task.sleep(nanoseconds:400_000_000)
                            guard let current = model.page, current.viewedKey == id, current.scopeKey == page.scopeKey else { return }
                            model.perform(current.action("NET.SAVE_VIDEO"),text:value)
                        }
                    }.disabled(!playlist.hasPrefix("PL"))
                }
            }.padding(24)
        }
    }
}

private struct PlayerSettings: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    private func option(_ text:String, _ item:AppleItem, _ value:String, _ selected:Bool) -> some SwiftUI.View {
        Button { model.perform(item,text:value) } label: {
            if selected { Label(text,systemImage:"checkmark") } else { Text(text) }
        }
    }
    @ViewBuilder private func choices(_ action:String, _ title:String, _ values:[String], _ selected:String) -> some SwiftUI.View {
        if let item = page.action("MEDIA."+action) {
            Menu(title + (selected.isEmpty ? "" : " · "+selected)) {
                ForEach(Array(Set(values)).sorted(),id:\.self) { value in
                    option(value.isEmpty ? "Выкл." : value,item,value,value == selected)
                }
            }
        }
    }
    var body: some SwiftUI.View {
        let menu = page.playerMenu
        Menu {
            if let rate = page.action("MEDIA.RATE") {
                Menu("Скорость · "+String(format:"%g×",menu.rate)) {
                    ForEach(1...8,id:\.self) { index in
                        let speed = Double(index)/4
                        option(String(format:"%g×",speed),rate,String(speed),speed == menu.rate)
                    }
                }
            }
            if !menu.format.isEmpty { Text("Сейчас · "+menu.format) }
            choices("QUALITY","Ограничение качества",menu.qualities,menu.quality)
            choices("AUDIO_TRACK","Аудиодорожка",menu.audioTracks,menu.audio)
            choices("CAPTIONS","Субтитры",[""]+menu.captionTracks,menu.subtitles)
            if let mute = page.action("MEDIA.MUTE") {
                Button(menu.muted ? "Включить звук" : "Выключить звук") { model.perform(mute,text:String(!menu.muted)) }
            }
            if let repeatItem = page.action("MEDIA.REPEAT") {
                option("Повтор ролика",repeatItem,"",page.repeatItem)
            }
            if let sleep = page.action("MEDIA.SLEEP") {
                Menu("Таймер сна") {
                    ForEach([0,-1,5,10,15,30,45,60],id:\.self) { minutes in
                        option(minutes == 0 ? "Выкл." : minutes == -1 ? "До конца ролика" : String(minutes)+" мин",
                               sleep,String(minutes),Int(page.sleepMinutes) == minutes)
                    }
                    if page.sleepMinutes > 0 { Text("Осталось минут · "+String(page.sleepMinutes)) }
                }
            }
            if let auto = page.action(page.shorts ? "MEDIA.AUTO_SHORT" : "AUTOPLAY") {
                option("Автопереход",auto,"",auto.checked)
            }
            if let pip = page.action("MEDIA.SYSTEM_PIP") {
                Button("Картинка в картинке") { model.perform(pip) }
            }
        } label: {
            Image(systemName:"gearshape.fill").frame(width:44,height:44).contentShape(Circle())
        }.accessibilityLabel("Настройки плеера")
    }
}

private struct Preferences: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let top, bottom: CGFloat
    @State private var selected = ShortsPlacement.resolve(UserDefaults.standard.integer(forKey:ShortsPlacement.key))
    @AppStorage("shorts.transition") private var transition = "C"
    private var accountMessage: String {
        switch page.accountState {
        case "CHANNEL": return "Доступ к каналу подтверждён"
        case "NO_CHANNEL": return "Вход выполнен. Канал не найден."
        case "EXPIRED": return "Требуется повторный вход."
        case "QUOTA": return "Лимит запросов YouTube исчерпан."
        case "NETWORK": return "Не удалось связаться с Google."
        case "DENIED": return "Google не предоставил доступ к каналу."
        case "STORAGE": return "Не удалось обновить связку ключей."
        case "FAILED": return "Операция с аккаунтом не завершена."
        default: return "Гостевой режим"
        }
    }
    var body: some SwiftUI.View {
        List {
            Color.clear.frame(height:top+42).listRowBackground(Color.clear).accessibilityHidden(true)
            SwiftUI.Section(header:Text("Воспроизведение"),footer:Text("Мини-плеер оставляет видео на экране при переходе в другой раздел.")) {
                if let mode = page.action("MEDIA.BACKGROUND_MODE") {
                    Picker("При сворачивании",selection:SwiftUI.Binding(get:{ page.backgroundMode },
                        set:{ model.perform(mode,text:$0) })) {
                        Text("Звук").tag("AUDIO")
                        if page.canPip { Text("Картинка в картинке").tag("PIP") }
                        Text("Пауза").tag("PAUSE")
                    }
                }
                ForEach(page.items.filter { ["AUTOPLAY","PIP_ENABLED","MEDIA.AUTO_SHORT"].contains($0.action) && $0.group == "SETTINGS" },id:\.action) { item in
                    Toggle(isOn:SwiftUI.Binding(get:{ item.checked },set:{ newValue in
                        if newValue != item.checked { model.perform(item) }
                    })) {
                        Label(labels[item.action] ?? item.action,
                              systemImage:item.action == "AUTOPLAY" ? "play.circle" : "pip")
                    }
                }
            }
            SwiftUI.Section(header:Text("Интерфейс")) {
                Picker("Кнопки Shorts",selection:SwiftUI.Binding(get:{ selected },set:{ value in
                    let defaults = UserDefaults.standard
                    defaults.set(value.rawValue,forKey:ShortsPlacement.key)
                    guard defaults.integer(forKey:ShortsPlacement.key) == value.rawValue else {
                        model.problem = "Не удалось сохранить расположение кнопок"; return
                    }
                    selected = value
                })) {
                    ForEach(ShortsPlacement.allCases,id:\.rawValue) { option in Text(option.title).tag(option) }
                }
                if selected != ShortsPlacement.active {
                    Text("Сейчас используется „"+ShortsPlacement.active.title+"“. Изменение применится при следующем запуске приложения.")
                        .font(.footnote).foregroundColor(.secondary)
                }
                Picker("Переход",selection:SwiftUI.Binding(get:{ transition == "B" ? "B" : "C" },set:{ transition = $0 })) {
                    Text("Б · Сначала капля").tag("B")
                    Text("В · От краёв").tag("C")
                }
            }
            SwiftUI.Section(header:Text("Аккаунт Google"),footer:Text("Вход проверяет доступ к вашему каналу. Публичные видео открываются отдельно.")) {
                if page.accountState == "BUSY" {
                    ProgressView("Проверка аккаунта")
                } else if let login = page.action("NET.SIGN_IN") {
                    Text(accountMessage).foregroundColor(.secondary)
                    Button(page.signedIn ? "Сменить аккаунт" : "Войти через Google") { model.perform(login) }
                    if let logout = page.action("NET.SIGN_OUT") {
                        Button("Выйти на этом устройстве",role:.destructive) { model.perform(logout) }
                    }
                } else {
                    Text("Для этой подписи нет зарегистрированного клиента Google или схемы возврата.").foregroundColor(.secondary)
                    Text(Bundle.main.bundleIdentifier ?? "ID недоступен").font(.footnote.monospaced()).textSelection(.enabled)
                }
            }
            if page.action("SUPERVISOR.EXPORT") != nil {
                SwiftUI.Section {
                    Button { model.logs.history() } label: {
                        Label("Диагностика",systemImage:"waveform.path.ecg")
                    }
                }
            }
            if !model.metrics.counts.isEmpty {
                SwiftUI.Section(header:Text("Диагностика ленты"),
                                footer:Text("Карточек создано на экране / получено. При прокрутке счётчик растёт.")) {
                    ForEach(["HOME","SEARCH","WATCH","CHANNEL"],id:\.self) { key in
                        if let count = model.metrics.counts[key] {
                            HStack {
                                Text(labels[key] ?? (key == "WATCH" ? "По теме видео" : "Канал"))
                                Spacer()
                                Text(String(count.mounted) + " / " + String(count.total)).monospacedDigit()
                            }
                        }
                    }
                }
            }
            Color.clear.frame(height:bottom+52).listRowBackground(Color.clear).accessibilityHidden(true)
        }.listStyle(.insetGrouped)
    }
}

private struct ScrollMarker: PreferenceKey {
    static var defaultValue: [String:CGFloat] = [:]
    static func reduce(value: inout [String:CGFloat], nextValue: () -> [String:CGFloat]) {
        value.merge(nextValue(),uniquingKeysWith:{_,v in v})
    }
}

private enum DetailPanel: String, Identifiable {
    case details = "Описание"
    case comments = "Комментарии"
    case shortDetails = "Описание Shorts"
    case share = "Поделиться"
    var id: String { rawValue }
}

private struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems:[url],applicationActivities:nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

private struct ReaderSheet: SwiftUI.View {
    @ObservedObject var hold = ControlHold.shared
    let panel: DetailPanel
    @ObservedObject var model: Presentation
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ""
    @State private var posted = false

    @ViewBuilder var body: some SwiftUI.View {
        if panel == .share, let source = model.page?.shareURL, let url = URL(string:source), url.scheme == "https" {
            ShareSheet(url:url)
        } else if #available(iOS 16.0, *) {
            reader.interactiveDismissDisabled(hold.active)
                .presentationDetents(panel == .shortDetails ? [.fraction(0.56),.fraction(0.78)] : [.medium,.large])
                .presentationDragIndicator(.visible)
        } else {
            reader.interactiveDismissDisabled(hold.active)
        }
    }

    private var reader: some SwiftUI.View {
        VStack(spacing:0) {
            HStack {
                Text(panel.rawValue).font(.title3.bold())
                if panel == .comments { Text(model.page?.commentCount ?? "").foregroundColor(.secondary) }
                Spacer()
                Glyph(name:"xmark",title:"Закрыть") { dismiss() }
            }.padding(.leading,18).padding(.trailing,8).padding(.top,12)
            Divider()
            ScrollView {
                LazyVStack(alignment:.leading,spacing:18) {
                    if let page = model.page {
                        switch panel {
                        case .details:
                            if let card = page.current {
                                Text(card.title).font(.headline)
                                Text([card.author,card.subtitle].filter { !$0.isEmpty }.joined(separator:" · "))
                                    .font(.subheadline).foregroundColor(.secondary)
                                if card.bodyText.isEmpty && page.loading { ProgressView() }
                                else {
                                    Text(card.bodyText.isEmpty ? "Описание отсутствует" : card.bodyText)
                                        .textSelection(.enabled).lineSpacing(3)
                                }
                            }
                        case .shortDetails:
                            if let card = page.current {
                                HStack(spacing:12) {
                                    Artwork(source:card.imageURL)
                                        .frame(width:55,height:80).clipShape(RoundedRectangle(cornerRadius:10))
                                    VStack(alignment:.leading,spacing:5) {
                                        if !card.title.isEmpty { Text(card.title).font(.headline) }
                                        Text(card.author).font(.subheadline).foregroundColor(.secondary)
                                    }
                                }
                            }
                            if page.detailsLoading { ProgressView().frame(maxWidth:.infinity) }
                            else {
                                Text(page.shortDescription.isEmpty ? "У этого Shorts нет описания" : page.shortDescription)
                                    .textSelection(.enabled).lineSpacing(3)
                            }
                        case .comments:
                            if page.commentsOpen {
                                comments(page)
                            } else if page.detailsLoading || page.action("OPEN_COMMENTS") != nil {
                                ProgressView().frame(maxWidth:.infinity)
                            } else {
                                Text("Комментарии к этому видео недоступны").foregroundColor(.secondary)
                            }
                        case .share: EmptyView()
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(18)
            }
        }
    }

    @ViewBuilder private func comments(_ page: ApplePage) -> some SwiftUI.View {
        if let send = page.action("NET.COMMENT") {
            HStack {
                TextField("Ваш комментарий",text:$draft).textFieldStyle(.roundedBorder)
                Button("Опубликовать") { posted = false; model.perform(send,text:draft) }
                    .disabled(draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            }.onChange(of:page.posted) { _ in draft = ""; posted = true }
            if posted { Text("Комментарий опубликован").font(.footnote).foregroundColor(.secondary) }
        }
        ForEach(page.comments,id:\.key) { comment in
            HStack(alignment:.top,spacing:12) {
                let author = page.action("OPEN_CHANNEL",comment.channelKey)
                Button { model.perform(author) } label: {
                    Artwork(source:comment.imageURL,avatar:true,fallback:comment.author)
                        .frame(width:36,height:36).clipShape(Circle())
                        .frame(width:44,height:44).contentShape(Rectangle())
                }.buttonStyle(RCButton(.shared)).disabled(author == nil)
                    .accessibilityLabel(Text("Канал " + comment.author))
                VStack(alignment:.leading,spacing:5) {
                    Button { model.perform(author) } label: {
                        Text(comment.author).font(.subheadline.weight(.medium))
                            .frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                    }.buttonStyle(RCButton(.shared)).disabled(author == nil)
                    Text(comment.bodyText.isEmpty ? comment.title : comment.bodyText)
                        .font(.body).textSelection(.enabled)
                    if !comment.subtitle.isEmpty { Text(comment.subtitle).font(.caption).foregroundColor(.secondary) }
                }
            }
        }
        if page.commentsLoading { ProgressView().frame(maxWidth:.infinity) }
        else if !page.commentsError.isEmpty { Text(page.commentsError).foregroundColor(.secondary) }
        else if page.comments.isEmpty { Text("Пока нет комментариев").foregroundColor(.secondary) }
        if let more = page.action("MORE_COMMENTS") ?? page.action("RETRY_COMMENTS") {
            Button { model.perform(more) } label: { Text(labels[more.action] ?? more.action).padding(.horizontal,16).frame(minHeight:44) }.buttonStyle(RCButton())
        }
    }
}

// This overlay owns gestures only. It never attaches a second playback surface.
private struct WatchGestures: UIViewRepresentable {
    let page: ApplePage
    let model: Presentation
    let tap: () -> Void
    @SwiftUI.Binding var zoom: CGFloat
    @SwiftUI.Binding var boosting: Bool

    final class Coordinator: NSObject {
        var view: WatchGestures
        private var original: (String,Double)?
        private var startScale: CGFloat = 1
        private var lastSeek: (String,TimeInterval,Double)?
        init(_ view: WatchGestures) { self.view = view }
        @objc func single() { view.tap() }
        @objc func double(_ gesture:UITapGestureRecognizer) {
            guard let layer = gesture.view, let page = view.model.page, page.sessionKey == view.page.sessionKey,
                  let seek = page.action("SEEK"), page.duration > 0 else { return }
            let x = gesture.location(in:layer).x/max(1,layer.bounds.width)
            guard x < 0.4 || x > 0.6 else { view.tap(); return }
            let now = ProcessInfo.processInfo.systemUptime
            var initial = view.model.clock.seconds
            if let last = lastSeek, last.0 == page.sessionKey, now-last.1 < 0.75 { initial = last.2 }
            let target = max(0,min(page.duration,initial+(x < 0.4 ? -10 : 10)))
            lastSeek = (page.sessionKey,now,target)
            view.model.perform(seek,seconds:target)
        }
        @objc func pinch(_ gesture:UIPinchGestureRecognizer) {
            if gesture.state == .began { startScale = view.zoom }
            if gesture.state == .changed { view.zoom = min(3,max(1,startScale*gesture.scale)) }
            if gesture.state == .cancelled { view.zoom = startScale }
        }
        @objc func hold(_ gesture:UILongPressGestureRecognizer) {
            switch gesture.state {
            case .began:
                guard let page = view.model.page, page.playing, page.sessionKey == view.page.sessionKey,
                      let rate = page.action("MEDIA.RATE") else { return }
                original = (page.sessionKey,page.playerMenu.rate)
                view.model.perform(rate,text:"2")
                view.boosting = true
            case .ended,.failed,.cancelled: release()
            default: break
            }
        }
        func release() {
            guard let (key,rate) = original else { return }
            original = nil
            view.boosting = false
            if let page = view.model.page, page.sessionKey == key {
                view.model.perform(page.action("MEDIA.RATE"),text:String(rate))
            }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context:Context) -> UIView {
        let area = UIView()
        let handler = context.coordinator
        let single = UITapGestureRecognizer(target:handler,action:#selector(Coordinator.single))
        let twice = UITapGestureRecognizer(target:handler,action:#selector(Coordinator.double(_:)))
        twice.numberOfTapsRequired = 2
        single.require(toFail:twice)
        area.addGestureRecognizer(single)
        area.addGestureRecognizer(twice)
        area.addGestureRecognizer(UIPinchGestureRecognizer(target:handler,action:#selector(Coordinator.pinch(_:))))
        area.addGestureRecognizer(UILongPressGestureRecognizer(target:handler,action:#selector(Coordinator.hold(_:))))
        return area
    }
    func updateUIView(_ uiView:UIView,context:Context) { context.coordinator.view = self }
    static func dismantleUIView(_ uiView:UIView,coordinator:Coordinator) { coordinator.release() }
}

// A stable surface slot with only the current presentation and local gestures.
private struct PlayerUI<ShortDrag: Gesture, Move: Gesture, Extras: SwiftUI.View, Controls: SwiftUI.View>: SwiftUI.View {
    let page: ApplePage
    let movie, preview: UIView
    let previewKey: String
    let width, height: CGFloat
    let short, mini, shown, full: Bool
    let offset: CGFloat
    let landing: Bool
    let landingImage: String?
    let next, previous: AppleCard?
    let poster: String?
    let shortDrag: ShortDrag
    let move: Move
    let model: Presentation
    @SwiftUI.Binding var locked: Bool
    @State private var zoom: CGFloat = 1
    @State private var boosting = false
    let tap: () -> Void
    @ViewBuilder var extras: () -> Extras
    @ViewBuilder var controls: () -> Controls

    var body: some SwiftUI.View {
        ZStack {
            MovieSlot(movie:movie)
                .scaleEffect(page.watch && !mini ? zoom : 1)
                .allowsHitTesting(false).accessibilityHidden(true)
                .frame(width:width,height:height)
                .offset(y:offset)
            if short {
                // Keep a waiting clip draggable, even before its surface has a first frame.
                let confirmed = page.playingShort && page.activeKey == page.viewedKey && page.pendingKey.isEmpty
                if !landing && !confirmed, let card = page.current {
                    Artwork(source:card.imageURL)
                        .frame(width:width,height:height).offset(y:offset)
                        .allowsHitTesting(false)
                }
                // Mount both neighbours before the gesture. All slots move by the same offset.
                if let next {
                    ZStack {
                        Artwork(source:next.imageURL)
                        MovieSlot(movie:preview)
                            .opacity(previewKey == next.key ? 1 : 0)
                    }.frame(width:width,height:height).offset(y:offset+height)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
                if let previous {
                    Artwork(source:previous.imageURL)
                        .frame(width:width,height:height).offset(y:offset-height)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
                if let image = landingImage {
                    Artwork(source:image).frame(width:width,height:height)
                        .allowsHitTesting(false).accessibilityHidden(true).transition(.opacity)
                }
            }
        }
        .frame(width:width,height:height)
        .background(Color.black).clipped().contentShape(Rectangle())
        .gesture(shortDrag,including:short ? .gesture : .subviews)
        .overlay {
            if mini && (!shown || page.buffering) {
                ProgressView().tint(.white).allowsHitTesting(false)
            } else if page.watch && !full && (!shown || page.buffering) {
                Artwork(source:page.current?.imageURL ?? poster ?? "")
                    .frame(width:width,height:height)
                    .transition(.opacity).allowsHitTesting(false)
            }
        }
        .gesture(move,including:mini ? .gesture : .subviews)
        .gesture(TapGesture().onEnded { tap() },including:short || mini ? .gesture : .subviews)
        .overlay {
            if page.watch && !mini && !locked {
                WatchGestures(page:page,model:model,tap:tap,zoom:$zoom,boosting:$boosting)
                    .id(page.sessionKey)
                if boosting { Text("2×").font(.headline).foregroundColor(.white).padding().controlGlass(Capsule()).allowsHitTesting(false) }
            }
        }
        .overlay(alignment:.bottomTrailing,content:extras)
        .overlay {
            if locked && page.watch && !mini {
                Glyph(name:"lock.open",title:"Разблокировать") { locked = false }
                    .foregroundColor(.white).padding(12).controlGlass(Capsule())
            } else { controls() }
        }
        .onChange(of:page.sessionKey) { _ in zoom = 1; boosting = false; locked = false }
    }
}

private struct MainUI: SwiftUI.View {
    @ObservedObject var model: Presentation
    let movie: UIView
    let preview: UIView
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @StateObject private var scrub = ScrubLock()
    let panelDriver: PanelDriver
    @State private var navigationBounds: CGRect = .zero
    @State private var searchFilter = "ALL"
    @State private var expanded = false
    @State private var fullscreen = false
    @State private var topicsOpen = true
    @State private var absorbing = false
    @Namespace private var detailsZoom
    @Namespace private var toolbarFrames
    @State private var panel: DetailPanel?
    @State private var logSheet: LogRequest?
    @State private var readingVideo = ""
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var lastHomeEnd = ""
    @State private var homeDirection = 0
    @State private var bookmarks: [String:String] = [:]
    @State private var translation: CGFloat = 0
    @State private var edgeScope: String?
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var controlsHidden = false
    @State private var locked = false
    @GestureState private var touching = false
    @State private var pocket = CGPoint(x:1,y:1)
    @State private var flightTime:CGFloat = 0
    @State private var finishing:String?
    @State private var tapped:VideoOrigin?
    @GestureState private var grab: CGPoint?
    @GestureState private var swiping = false
    @State private var slide: CGFloat = 0
    @State private var swipeBegan: Date?
    @State private var departing: CGFloat = 0
    @State private var leavingKey = ""
    @State private var landing = false
    @State private var landingImage: String?
    private var gestureBlocked: Bool { scrub.busy || InteractionWindow.holdingControl }
    private var pageTurn: Animation? {
        reduceMotion ? nil : .timingCurve(0.2,0.75,0.25,1,duration:0.32)
    }
    private var motion: Animation? { reduceMotion ? nil : RCMotion.control(0.28) }
    private var pipMotion: Animation? { reduceMotion ? nil : .easeOut(duration:0.22) }
    private var sign: CGFloat { direction == .rightToLeft ? -1 : 1 }

    var body: some SwiftUI.View {
        GeometryReader { proxy in
            if let page = model.page {
                let top = proxy.safeAreaInsets.top
                let bottom = proxy.safeAreaInsets.bottom
                let wide = page.watch && proxy.size.width > proxy.size.height
                let edge = wide ? max(proxy.safeAreaInsets.leading,proxy.safeAreaInsets.trailing) : 0
                let extent = CGSize(width:proxy.size.width + (wide ? proxy.safeAreaInsets.leading + proxy.safeAreaInsets.trailing : 0),
                                    height:proxy.size.height + top + bottom)
                layout(page,extent,top,4 + min(bottom,extent.height * 20 / 910),wide,edge)
                    .coordinateSpace(name:"display")
                    .offset(x:wide ? -proxy.safeAreaInsets.leading : 0,y:-top)
                    .offset(y:page.modal && !(page.watch && page.canMinimize) ? translation : 0)
                    .simultaneousGesture(backDrag(page,extent,top), including: page.action("BACK") == nil ? .subviews : .all)
                    .onChange(of:page.context) { context in
                        if context != "SEARCH" { typing = false }
                    }
                    .onChange(of:page.watch) { watch in
                        if watch {
                            pocket = CGPoint(x:1,y:1)
                            tapped = model.tappedVideo
                            model.tappedVideo = nil
                        } else {
                            flightTime = 0
                            tapped = nil
                            finishing = nil
                        }
                    }
                    .onChange(of:model.channelTarget) { key in
                        guard key != nil else { return }
                        if panel != nil { panel = nil }
                        else { openChannel() }
                    }
                    .onChange(of:page.scopeKey) { key in
                        guard let page = model.page, page.scopeKey == key else { return }
                        if page.root != "SHORTS" { expanded = false }
                        topicsOpen = page.context == "HOME"
                        absorbing = false
                        panel = nil
                        fullscreen = false
                        locked = false
                        translation = 0
                        edgeScope = nil
                        resetSwipe()
                        controlsHidden = false
                        typing = false
                    }
                    .onChange(of:model.problem) { message in
                        if !message.isEmpty { withAnimation(motion) { translation = 0 } }
                    }
                    .onChange(of:page.viewedKey) { id in
                        absorbing = false
                        if id != leavingKey || swipeBegan != nil { resetSwipe() }
                        if panel == .details || panel == .share || panel == .shortDetails || (panel == .comments && id != readingVideo) {
                            panel = nil
                        }
                    }
                    .onChange(of:page.action("OPEN_COMMENTS") != nil) { available in
                        if available && panel == .comments { requestComments() }
                    }
                    .onChange(of:page.activeKey) { _ in
                        controlsHidden = false
                    }
                    .onChange(of:swiping) { active in
                        if !active && departing == 0 && swipeBegan != nil { cancelSwipe() }
                    }
                    .onChange(of:page.message) { error in
                        if !error.isEmpty && landing { resetSwipe() }
                    }
                    .task(id:departing) { await finishSwipe() }
                    .task(id:finishing) { await finishMinimize() }

            } else {
                VStack(spacing:15) {
                    if model.problem.isEmpty { ProgressView() } else { Text(model.problem) }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            }
        }
        .environmentObject(scrub)
        .onReceive(ControlHold.shared.$active.removeDuplicates()) { held in
            // A card replacement can cancel the timeline's drag. The window
            // still knows when the finger was lifted, even if the row is gone.
            if !held, let owner = scrub.owner { scrub.end(owner) }
        }
        .onChange(of:scrub.busy) { active in
            guard active else { return }
            edgeScope = nil
            translation = 0
            if departing == 0 && slide != 0 { cancelSwipe() }
        }
        .onReceive(model.logs.$next) { next in
            if let next, panel == nil && logSheet == nil { logSheet = next }
        }
        .sheet(item:$logSheet,onDismiss:{ model.logs.consume() }) { request in
            LogSheet(logs:model.logs,request:request,page:model.page) { item,text in
                model.perform(item,text:text)
            }
        }
        .sheet(item:$panel,onDismiss:{
            closeReader()
            if logSheet == nil { logSheet = model.logs.next }
        }) { item in
            let reader = ReaderSheet(panel:item,model:model).id(item)
            if #available(iOS 18.0,*), item == .shortDetails && model.page?.shortRoot == true && !reduceMotion {
                reader.navigationTransition(.zoom(sourceID:"shortDetails",in:detailsZoom))
            } else { reader }
        }
    }

    private func openComments(_ page:ApplePage) {
        guard !scrub.busy, let current = model.page, current.scopeKey == page.scopeKey,
              !current.viewedKey.isEmpty, current.viewedKey == page.viewedKey else { return }
        readingVideo = current.viewedKey
        panel = .comments
        requestComments()
    }

    private func requestComments() {
        guard let current = model.page, current.viewedKey == readingVideo, !current.commentsOpen else { return }
        model.perform(current.action("OPEN_COMMENTS"))
    }

    private func openChannel() {
        guard let page = model.page, model.channelTarget != nil else { return }
        if page.watch && page.canMinimize && !reduceMotion {
            fullscreen = false
            minimize(page)
        } else {
            model.finishChannel()
        }
    }

    private func closeReader() {
        absorbing = false
        if model.channelTarget != nil {
            readingVideo = ""
            openChannel()
            return
        }
        if let current = model.page, !readingVideo.isEmpty, current.commentOwner == readingVideo {
            model.perform(current.action("CLOSE_COMMENTS"))
        }
        readingVideo = ""
    }

    private func layout(_ page: ApplePage, _ size: CGSize, _ top: CGFloat, _ bottom: CGFloat, _ wide: Bool, _ edge: CGFloat) -> some SwiftUI.View {
        let shown = model.hasSurface
        let short = page.shorts
        let clip = short && (!page.viewedKey.isEmpty || page.playingShort)
        let full = (fullscreen || wide) && page.watch
        let mini = !page.watch && !short && page.action("EXPAND") != nil
        let canHide = shown && !mini && page.action("PAUSE") != nil && !page.buffering && !voiceOver
        let visible = !canHide || !controlsHidden
        let panelMetrics = PanelMetrics(availableWidth:size.width)
        let panelTop = panelMetrics.baseline + (expanded
            ? panelMetrics.rise + panelMetrics.rowHeight/2 : panelMetrics.compactHeight/2)
        let dock: CGFloat = page.shortRoot ? panelTop : short ? 52 : 64
        let ratio = model.videoAspect
        let maxWidth = min(244,max(1,size.width-24))
        let maxHeight = min(284,max(1,size.height-top-bottom-dock-24))
        let miniWidth = min(maxWidth,maxHeight*ratio)
        let underneath = page.watch ? model.beneathWatch : (short ? nil : page)
        let progress: CGFloat = page.watch && page.canMinimize && !full && !reduceMotion
            ? min(1,translation/max(180,size.height*0.42)) : 0
        let fraction: CGFloat = mini ? 1 : progress
        let topGap: CGFloat = page.watch && !full ? 10 : 0
        let regularWidth = size.width
        let regularHeight = min(size.height-top-topGap,regularWidth*9/16)
        let width = regularWidth + fraction*(miniWidth-regularWidth)
        let height: CGFloat = clip || full ? size.height : !mini && !page.watch ? 0
            : regularHeight + fraction*(miniWidth/ratio-regularHeight)
        let underDock = underneath?.roots.isEmpty == false && !typing
        let travel = CGSize(width:max(0,size.width-miniWidth-24),
                            height:max(0,size.height-miniWidth/ratio-top-bottom-(underDock ? 64 : 0)-24))
        let origin = CGPoint(x:12+pocket.x*travel.width,y:top+12+pocket.y*travel.height)
        let playerTop: CGFloat = clip || full ? 0 : top+topGap+fraction*(origin.y-top-topGap)
        let target = CGRect(x:0,y:top+topGap,width:regularWidth,height:regularHeight)
        let source = page.watch && !reduceMotion ? (tapped ?? model.tappedVideo) : nil
        let fallbackBar = CGRect(x:widthInset(size.width),y:size.height-bottom-64,
                                 width:size.width-2*widthInset(size.width),height:64)
        let bar = !navigationBounds.isEmpty && navigationBounds.maxY <= size.height + 1 &&
            abs(navigationBounds.midX-size.width/2) < 2 ? navigationBounds : fallbackBar
        let miniRect = CGRect(origin:origin,size:CGSize(width:miniWidth,height:miniWidth/ratio))
        let flight = WatchFlight(source:source?.rect ?? target,target:target,bar:bar,screen:size)
        let clock:CGFloat = page.watch && !full && !reduceMotion ? flightTime : 1
        let radius = page.watch && !full ? WatchFlight.corner*(1-fraction) + 12*fraction : 12*fraction
        let panelPhase: CGFloat = page.watch && !full ? clock*(1-progress) : 0
        let backdrop = model.channelBackdrop(for:page)
        return ZStack(alignment:.topLeading) {
            if let card = backdrop {
                Artwork(source:card.imageURL).frame(width:size.width,height:size.height)
                    .background(Color.black).clipped().zIndex(0.1)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
            ZStack {
                if let base = underneath {
                    hierarchy(base,size,top,bottom)
                        // Keep the feed visible behind the expanding glass until it covers the screen.
                        .modifier(FlightVisibility(start:0.90,end:1,phase:panelPhase))
                        .allowsHitTesting(!page.watch && !full && !scrub.busy)
                        .accessibilityHidden(page.watch || full)
                        .transition(reduceMotion ? .identity : .move(edge:.trailing))
                }
            }
            .frame(width:size.width,height:size.height)
            .animation(pageTurn,value:backdrop != nil)
            .zIndex(backdrop != nil ? 0.2 : 0)
            if page.watch && !full {
                VStack(spacing:0) {
                    status(page)
                    feed(page,size.width,top:top,bottom:bottom)
                }
                .allowsHitTesting(!scrub.busy)
                .modifier(WatchPanel(flight:flight,time:clock,shrink:progress))
                .zIndex(1)
                .task(id:page.scopeKey) {
                    guard !reduceMotion && flightTime == 0 else { return }
                    await Task.yield()
                    if !Task.isCancelled {
                        withAnimation(.spring(response:0.37,dampingFraction:0.88,blendDuration:0.08)) { flightTime = 1 }
                    }
                }
            }
            // Move the same movie view in every mode. Only its bounds change.
            PlayerUI(page:page,movie:movie,preview:preview,previewKey:model.previewKey,
                     width:width,height:height,short:clip,mini:mini,shown:shown,full:full,
                     offset:clip && !reduceMotion && !landing ? slide : 0,landing:landing,landingImage:landingImage,
                     next:clip ? neighbour(page,forward:true) : nil,previous:clip ? neighbour(page,forward:false) : nil,
                     poster:source?.image,shortDrag:shortDrag(page,height:height),move:moveMini(travel),model:model,locked:$locked,
                tap:{
                    guard !gestureBlocked else { return }
                    if mini { expandMini(page,from:miniRect) }
                    else if short, page.playingShort, page.pendingKey.isEmpty, page.activeKey == page.viewedKey {
                        model.perform(page.action(page.playing ? "PAUSE" : "RESUME"))
                    }
                    else if canHide { withAnimation(motion) { controlsHidden.toggle() } }
                }, extras:{
                    if clip && (!page.shareURL.isEmpty || !page.viewedKey.isEmpty) && slide == 0 && departing == 0 {
                        if page.modal || ShortsPlacement.active != .drawer {
                            let overlay = page.shortRoot && ShortsPlacement.active == .overlap
                            let covered = absorbing || (overlay && expanded)
                            shortActions(page).allowsHitTesting(!scrub.busy && !covered)
                                .accessibilityHidden(covered).opacity(absorbing ? 0 : 1)
                                .padding(.bottom,bottom+(overlay ? panelMetrics.baseline+panelMetrics.compactHeight/2 : dock)+16)
                                .padding(.trailing,12)
                        }
                    }
                }, controls:{
                    if (mini || clip || page.watch) && visible && progress == 0 && slide == 0 && departing == 0 {
                        movieControls(page,short:clip,mini:mini,wide:wide,miniRect:miniRect)
                            .padding(.horizontal,edge)
                            .padding(.top,clip ? top+46 : full ? top : 0)
                            .padding(.bottom,clip ? dock+bottom : full ? bottom : 0)
                    }
                })
                .clipShape(RoundedRectangle(cornerRadius:radius,style:.continuous))
                .contentShape(RoundedRectangle(cornerRadius:radius,style:.continuous))
                .shadow(color:.black.opacity(0.16*Double(fraction)),radius:8,y:4)
                .modifier(DetachVideo(flight:flight,time:clock))
                .offset(x:origin.x*fraction,y:playerTop)
                // Closing has no destination frame. Never interpolate back to the watch origin.
                .opacity(mini || clip || page.watch ? 1 : 0)
                .allowsHitTesting(mini || clip || page.watch)
                .accessibilityHidden(!mini && !clip && !page.watch)
                .zIndex(short ? 0 : 2)

            if short {
                if page.shortRoot && expanded && !clip {
                    Color.clear.contentShape(Rectangle())
                        .gesture(shortDrag(page,height:size.height))
                        .accessibilityHidden(true)
                }
                edgeBlur(top:top+82,bottom:bottom+dock+20)
                VStack(spacing:0) {
                    shortHeader(page).allowsHitTesting(!scrub.busy)
                    status(page)
                    Spacer(minLength:0)
                    if !clip {
                        if page.loading || page.buffering || (page.rows.isEmpty && page.message.isEmpty && model.problem.isEmpty && page.action("RETRY") == nil) {
                            ProgressView().tint(.white)
                        } else { footer(page) }
                        Spacer(minLength:0)
                    }
                    Color.clear.frame(height:dock).allowsHitTesting(false).accessibilityHidden(true)
                }
                .padding(.top,top).padding(.bottom,bottom)
                .frame(width:size.width,height:size.height)
                .shadow(color:.black.opacity(0.65),radius:2,y:1)
            }
            if let base = short ? page : underneath, !full && !base.roots.isEmpty {
                ShortsPanel(page:base,model:model,width:size.width,
                            backProgress:edgeScope == page.scopeKey && page.pathKeys.count == 2 ? translation/max(1,size.width) : 0,
                            availableHeight:size.height,safeBottom:bottom,
                            comments:{ openComments(page) },share:{ panel = .share },
                            typing:typing,expanded:$expanded,absorbing:$absorbing,namespace:detailsZoom,driver:panelDriver)
                    .padding(.bottom,bottom)
                    .frame(width:size.width,height:size.height,alignment:.bottom)
                    .modifier(FlightVisibility(start:0,end:0.32,phase:panelPhase))
                    .allowsHitTesting(!page.watch).accessibilityHidden(page.watch)
                    .zIndex(short ? 3 : 0.5)
                    .transition(.move(edge:.bottom).combined(with:.opacity))
            }
        }
        .frame(width:size.width,height:size.height,alignment:.topLeading)
        .background((short || full) ? Color.black : Color(uiColor:page.watch ? .systemGroupedBackground : .systemBackground))
        .environment(\.colorScheme,(short || full) ? .dark : colorScheme)
        .onPreferenceChange(NavigationBounds.self) { rect in
            if !page.watch && !short && !typing && !rect.isEmpty && rect != navigationBounds {
                navigationBounds = rect
            }
        }
        .animation(motion,value:typing)
        .onChange(of:canHide) { if !$0 { controlsHidden = false } }
        .task(id:canHide && visible && !scrub.busy && !touching && slide == 0 && !expanded ? page.activeKey : "") {
            guard canHide, visible, !scrub.busy, !touching, slide == 0, !expanded, !page.activeKey.isEmpty else { return }
            do { try await Task.sleep(nanoseconds:4_000_000_000) } catch { return }
            withAnimation(motion) { controlsHidden = true }
        }
    }

    @ViewBuilder private func status(_ page: ApplePage) -> some SwiftUI.View {
        if !page.watch && !page.shorts && page.action("EXPAND") == nil && !model.hasSurface && !page.playerItems.isEmpty {
            HStack {
                ForEach(page.playerItems,id:\.action) { item in mediaButton(item,compact:true) }
            }.frame(minHeight:44)
        }
        if !model.problem.isEmpty || !page.message.isEmpty {
            let message = model.problem.isEmpty ? page.message : model.problem
            Text(message)
                .font(.footnote).foregroundColor(page.shorts ? .white : .red)
                .fixedSize(horizontal:false,vertical:true).padding(.horizontal,12)
                .accessibilityLabel(Text("Ошибка. " + message))
        }
    }

    private func hierarchy(_ base:ApplePage, _ size:CGSize, _ top:CGFloat, _ bottom:CGFloat) -> some SwiftUI.View {
        let drag = !base.modal && base.scopeKey == edgeScope ? min(size.width,translation) : 0
        return ZStack {
            ForEach(model.layers(for:base).filter { !$0.shorts },id:\.depth) { layer in
                let front = layer.depth == base.depth
                browsing(layer,size,top,bottom)
                    .background(Color(uiColor:.systemBackground))
                    .offset(x:sign*(front ? drag : (drag-size.width)*0.27))
                    .zIndex(Double(layer.depth))
                    .allowsHitTesting(front)
                    .accessibilityHidden(!front)
                    .transition(reduceMotion ? .identity : .move(edge:.trailing))
            }
        }
        .animation(reduceMotion ? nil : .timingCurve(0.2,0.75,0.25,1,duration:0.32),value:base.depth)
    }

    private func browsing(_ page: ApplePage, _ size: CGSize, _ top: CGFloat, _ bottom: CGFloat) -> some SwiftUI.View {
        let inset = !page.roots.isEmpty && !typing
        let back = page.action("BACK") != nil
        let toolbar = back || ["HOME","SEARCH","SETTINGS"].contains(page.context)
        return ZStack {
            content(page,size.width,top:top,bottom:bottom)
            edgeBlur(top:top+(toolbar ? 82 : 0),bottom:bottom+(inset ? 84 : 8))
            VStack(spacing:0) {
                if back { navigation(page).frame(height:50) }
                if page.context == "HOME" { homeToolbar(page) }
                else if page.context == "SETTINGS" {
                    Text("Настройки").font(.largeTitle.bold()).frame(maxWidth:.infinity,alignment:.leading)
                        .padding(.horizontal,20).padding(.top,12)
                } else if page.context == "SEARCH" { searchField(page) }
                status(page)
                Spacer(minLength:0)
            }.padding(.top,top).padding(.bottom,bottom)
                .animation(reduceMotion ? nil : RCMotion.control(0.18),value:topicsOpen)
        }.frame(width:size.width,height:size.height)
    }

    private func edgeBlur(top:CGFloat, bottom:CGFloat) -> some SwiftUI.View {
        let stops = (0...16).map { index -> Gradient.Stop in
            let t = CGFloat(index)/16
            let strength = 1-RCMotion.ease(t)
            return Gradient.Stop(color:.black.opacity(Double(strength)),location:t)
        }
        return VStack(spacing:0) {
            Rectangle().fill(.ultraThinMaterial).frame(height:top*1.26)
                .mask(LinearGradient(stops:stops,startPoint:.top,endPoint:.bottom))
            Spacer(minLength:0)
            Rectangle().fill(.ultraThinMaterial).frame(height:bottom*1.35)
                .mask(LinearGradient(stops:stops,startPoint:.bottom,endPoint:.top))
        }.allowsHitTesting(false).accessibilityHidden(true)
    }

    private func widthInset(_ width:CGFloat) -> CGFloat { max(16,(width-560)/2) }

    private func expandMini(_ page:ApplePage,from rect:CGRect) {
        guard !scrub.busy, let latest = model.page, latest.scopeKey == page.scopeKey,
              let action = latest.action("EXPAND") else { return }
        let key = latest.pendingKey.isEmpty ? latest.activeKey : latest.pendingKey
        model.tappedVideo = VideoOrigin(key:key,image:"",rect:rect)
        model.perform(action)
    }

    private func minimize(_ page:ApplePage) {
        guard finishing == nil else { return }
        guard page.canMinimize && !reduceMotion && !fullscreen else {
            fullscreen = false
            model.perform(page.action("BACK"))
            return
        }
        finishing = page.scopeKey
        withAnimation(pipMotion) { translation = 1600 }
    }

    private func finishMinimize() async {
        guard let owner = finishing else { return }
        do { try await Task.sleep(nanoseconds:220_000_000) } catch { return }
        guard let current = model.page, current.watch && current.scopeKey == owner,
              let back = current.action("BACK") else {
            finishing = nil
            model.channelTarget = nil
            withAnimation(pipMotion) { translation = 0 }
            return
        }
        if model.channelTarget != nil { model.finishChannel() }
        else { model.perform(back) }
        finishing = nil
    }

    private func moveMini(_ travel: CGSize) -> some Gesture {
        DragGesture(minimumDistance:5,coordinateSpace:.global)
            .updating($grab) { _, start, transaction in
                transaction.disablesAnimations = true
                if start == nil { start = pocket }
            }
            .onChanged { gesture in
                guard !gestureBlocked else { return }
                let start = grab ?? pocket
                // Commit every frame. Ending or cancelling the drag only drops the anchor.
                var transaction = Transaction(animation:nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    pocket = CGPoint(
                        x:travel.width > 0 ? min(1,max(0,start.x + gesture.translation.width/travel.width)) : start.x,
                        y:travel.height > 0 ? min(1,max(0,start.y + gesture.translation.height/travel.height)) : start.y)
                }
            }
            .onEnded { _ in
                guard !gestureBlocked else { return }
                let corner = CGPoint(x:pocket.x < 0.5 ? 0 : 1,y:pocket.y < 0.5 ? 0 : 1)
                withAnimation(reduceMotion ? nil : RCMotion.control(0.20)) { pocket = corner }
            }
    }

    private func neighbour(_ page:ApplePage,forward:Bool) -> AppleCard? {
        guard let i = page.rows.firstIndex(where:{ $0.key == page.viewedKey }) else { return nil }
        let index = i + (forward ? 1 : -1)
        return page.rows.indices.contains(index) ? page.rows[index] : nil
    }

    private func cancelSwipe() {
        swipeBegan = nil
        withAnimation(pageTurn) { slide = 0 }
    }

    private func resetSwipe() {
        swipeBegan = nil
        departing = 0
        slide = 0
        leavingKey = ""
        landing = false
        withAnimation(reduceMotion ? nil : .easeOut(duration:0.14)) { landingImage = nil }
    }

    private func finishSwipe() async {
        guard departing != 0 else { return }
        if !reduceMotion {
            do { try await Task.sleep(nanoseconds:320_000_000) } catch { return }
        }
        guard !Task.isCancelled, let current = model.page, current.shorts,
              current.viewedKey == leavingKey,
              let command = current.action(departing < 0 ? "NEXT" : "PREVIOUS") else {
            resetSwipe()
            return
        }
        landingImage = neighbour(current,forward:departing < 0)?.imageURL
        landing = true
        model.perform(command)
        do { try await Task.sleep(nanoseconds:600_000_000) } catch { return }
        if landing { resetSwipe() }
    }

    @Environment(\.colorScheme) private var colorScheme

    private func backDrag(_ page: ApplePage, _ size: CGSize, _ top: CGFloat) -> some Gesture {
        DragGesture(minimumDistance:12)
            .onChanged { g in
                guard !gestureBlocked, finishing == nil, page.action("BACK") != nil, !page.atRoot, !fullscreen, !typing, size.width < size.height else { return }
                let source = sign > 0 ? g.startLocation.x : size.width-g.startLocation.x
                let delta = page.modal ? g.translation.height : sign * g.translation.width
                let cross = page.modal ? g.translation.width : g.translation.height
                let limit = top + (page.watch && page.canMinimize ? max(120,size.width * 9 / 16 - 52) : 46)
                guard (page.modal ? g.startLocation.y < limit : source < 20),
                      delta > abs(cross), edgeScope == nil || edgeScope == page.scopeKey else { return }
                edgeScope = page.scopeKey
                translation = reduceMotion ? 0 : max(0,delta)
            }.onEnded { g in
                guard !gestureBlocked else { return }
                let predicted = page.modal ? g.predictedEndTranslation.height : sign * g.predictedEndTranslation.width
                let distance = page.modal ? g.translation.height : sign * g.translation.width
                let commit = edgeScope == page.scopeKey && distance > 36 &&
                    predicted > (page.watch && page.canMinimize ? 100 : (page.modal ? size.height : size.width) * 0.34)
                if commit && page.watch && page.canMinimize {
                    edgeScope = nil
                    minimize(page)
                } else if commit && !page.modal {
                    model.perform(page.action("BACK"))
                } else {
                    withAnimation(motion) { translation = 0; edgeScope = nil }
                    if commit { model.perform(page.action("BACK")) }
                }
            }
    }

    private func shortDrag(_ page: ApplePage, height: CGFloat) -> some Gesture {
        DragGesture(minimumDistance:8,coordinateSpace:.global)
            .updating($swiping) { _,value,_ in value = true }
            .onChanged { g in
                let dy = g.translation.height
                guard !gestureBlocked, !absorbing, panel == nil, logSheet == nil, edgeScope == nil,
                      swipeBegan != nil || abs(dy) > abs(g.translation.width) else { return }
                if page.shortRoot && expanded { expanded = false }
                guard departing == 0, !page.viewedKey.isEmpty else { return }
                if swipeBegan == nil { swipeBegan = g.time }
                let available = page.action(dy < 0 ? "NEXT" : "PREVIOUS") != nil
                slide = max(-height,min(height,dy)) * (available ? 1 : 0.23)
            }
            .onEnded { g in
                guard !gestureBlocked, let started = swipeBegan, departing == 0 else { return }
                let dy = g.translation.height
                let distance = abs(dy)
                let milliseconds = max(1,g.time.timeIntervalSince(started)*1000)
                guard !page.viewedKey.isEmpty,
                      distance > abs(g.translation.width), distance >= 24,
                      distance >= min(100,height*0.14) || Double(distance)/milliseconds >= 0.5,
                      page.action(dy < 0 ? "NEXT" : "PREVIOUS") != nil else { cancelSwipe(); return }
                swipeBegan = nil
                leavingKey = page.viewedKey
                departing = dy < 0 ? -1 : 1
                withAnimation(pageTurn) { slide = departing * height }
            }
    }

    private func navigation(_ page: ApplePage) -> some SwiftUI.View {
        HStack {
            if let back = page.action("BACK") {
                Glyph(name:page.modal ? "chevron.down" : "chevron.backward",title:"Назад") {
                    model.perform(back)
                }
            }
            Text(page.channelName).font(.headline).lineLimit(1)
            Spacer()
            if page.buffering || page.loading { ProgressView().padding(.horizontal) }
        }.padding(.horizontal,12).padding(.vertical,3)
    }
    private func shortHeader(_ page: ApplePage) -> some SwiftUI.View {
        HStack {
            if let back = page.action("BACK") {
                Glyph(name:"xmark",title:"Закрыть Shorts") { model.perform(back) }
                    .accessibilityIdentifier("shorts.close")
            }
            Text("Shorts").font(.title3.bold())
            Spacer()
            if page.playingShort && page.action("MEDIA.RATE") != nil { PlayerSettings(page:page,model:model) }
            if page.playingShort, let refresh = page.action("REFRESH") {
                Glyph(name:"arrow.clockwise",title:"Обновить") { model.perform(refresh) }
            }
        }.padding(.horizontal,16).frame(height:46)
    }
    private func timeline(_ page: ApplePage) -> some SwiftUI.View {
        Timeline(clock:model.clock,duration:page.duration,compact:false,
                 seek:page.action("SEEK").map { command in { value in model.perform(command,seconds:value) } })
    }
    private func mediaButton(_ item: AppleItem, compact: Bool = false) -> some SwiftUI.View {
        let primary = item.action == "PAUSE" || item.action == "RESUME"
        let side: CGFloat = primary && !compact ? 64 : 44
        return Button { model.perform(item) } label: {
            Image(systemName:symbols[item.action] ?? "play.circle")
                .font(.system(size:primary ? side * 0.45 : 18,weight:.semibold))
                .frame(width:side,height:side)
                .contentShape(Circle())
        }.buttonStyle(RCButton(.circle)).accessibilityLabel(Text(labels[item.action] ?? item.action))
    }

    // All actions use the current CONTROL snapshot. The presentation never talks to WebKit.
    private func movieControls(_ page: ApplePage, short: Bool, mini: Bool, wide: Bool, miniRect:CGRect) -> some SwiftUI.View {
        let center = ["RESUME","PAUSE","RETRY_PLAYBACK"].compactMap { page.action($0) }
        let corner = page.playerItems.filter { !["STOP","PREVIOUS","NEXT","RESUME","PAUSE","RETRY_PLAYBACK"].contains($0.action) }
        return ZStack {
            VStack(spacing:0) {
                HStack(spacing:6) {
                    if page.watch && !mini, let back = page.action("BACK") {
                        Glyph(name:"chevron.down",title:page.canMinimize ? "Свернуть в мини-плеер" : "Назад") {
                            if page.canMinimize { minimize(page) }
                            else { fullscreen = false; model.perform(back) }
                        }
                    } else if !short, let close = page.action("STOP") {
                        mediaButton(close,compact:true)
                    }
                    Spacer(minLength:0)
                    ForEach(corner,id:\.action) { item in
                        if item.action == "EXPAND" {
                            Glyph(name:"arrow.up.left.and.arrow.down.right",title:"Развернуть") {
                                expandMini(page,from:miniRect)
                            }
                        } else { mediaButton(item,compact:true) }
                    }
                    if page.watch && !mini, page.canMinimize, let stop = page.action("STOP") {
                        mediaButton(stop,compact:true)
                    }
                    if !mini && !short {
                        if fullscreen || wide {
                            Glyph(name:"lock",title:"Блокировать касания") { locked = true }
                        }
                        OutputPicker().frame(width:44,height:44)
                        if page.action("MEDIA.RATE") != nil { PlayerSettings(page:page,model:model) }
                        Glyph(name:fullscreen || wide ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                              title:fullscreen || wide ? "Свернуть" : "На весь экран") {
                            if wide {
                                fullscreen = false
                                model.returnToPortrait?()
                            } else { withAnimation(motion) { fullscreen.toggle() } }
                        }
                    }
                }.allowsHitTesting(!scrub.busy)
                Spacer(minLength:0)
                if (!short || page.modal) && page.duration > 0 {
                    if mini || short {
                        Timeline(clock:model.clock,duration:page.duration,compact:true,
                                 seek:page.action("SEEK").map { item in { t in model.perform(item,seconds:t) } })
                            .padding(.horizontal,9).padding(.vertical,2).controlGlass(Capsule())
                    } else {
                        timeline(page).padding(.horizontal,14).controlGlass(Capsule())
                    }
                }
            }
            .padding(mini ? 7 : 10)
            HStack(spacing:mini ? 12 : 26) {
                if !short, let previous = page.action("PREVIOUS") { mediaButton(previous,compact:true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false).accessibilityHidden(true) }
                if short && page.buffering { ProgressView().tint(.white) }
                ForEach(center.filter { !short || (!page.buffering && $0.action != "PAUSE") },id:\.action) { item in mediaButton(item,compact:mini) }
                if !short, let next = page.action("NEXT") { mediaButton(next,compact:true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false).accessibilityHidden(true) }
            }.allowsHitTesting(!scrub.busy)
            if let cancel = page.action("MEDIA.CANCEL_NEXT"), page.countdown > 0 {
                Button("Следующее через "+String(page.countdown)+" с · Отмена") { model.perform(cancel) }
                    .padding().controlGlass(Capsule())
            }
        }
        .foregroundColor(.white)
        .environment(\.colorScheme,.dark)
        .simultaneousGesture(DragGesture(minimumDistance:0).updating($touching) { _,value,_ in value = true })
        .transition(.opacity)
    }

    @ViewBuilder private func content(_ page: ApplePage, _ width: CGFloat, top: CGFloat, bottom: CGFloat) -> some SwiftUI.View {
        if page.context == "SETTINGS" {
            Preferences(page:page,model:model,top:top,bottom:bottom)
        } else {
            feed(page,width,top:top,bottom:bottom)
        }
    }

    private func searchField(_ page: ApplePage) -> some SwiftUI.View {
        HStack(spacing:10) {
            HStack(spacing:9) {
                Image(systemName:"magnifyingglass").foregroundColor(.secondary)
                TextField("Поиск",text:$draft).focused($typing).submitLabel(.search)
                    .onSubmit {
                        typing = false
                        guard let current = model.page, current.context == "SEARCH", current.scopeKey == page.scopeKey else { return }
                        model.perform(current.action("QUERY"),text:draft)
                    }
                    .accessibilityIdentifier("search.input")
                    .accessibilityAction(named:Text("Очистить")) { draft = "" }
                    .frame(minWidth:0,maxWidth:.infinity)
                    .clipped()
            }.frame(minHeight:46).padding(.horizontal,15)
                .controlGlass(Capsule())
                .frame(minWidth:0,maxWidth:.infinity)
            Group {
                if typing {
                    Glyph(name:"xmark",title:"Скрыть клавиатуру") { typing = false }
                        .accessibilityIdentifier("search.dismiss")
                } else {
                    Menu {
                        Picker("Тип в загруженной выдаче",selection:$searchFilter) {
                            Text("Все").tag("ALL")
                            Text("Видео").tag("VIDEO")
                            Text("Shorts").tag("SHORT")
                        }
                        if !draft.isEmpty { Button("Очистить текст") { draft = "" } }
                    } label: {
                        Image(systemName:searchFilter == "ALL" ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                            .frame(width:44,height:44).contentShape(Circle())
                    }.controlGlass(Circle()).accessibilityLabel("Фильтры поиска")
                        .accessibilityIdentifier("search.filter")
                }
            }.frame(width:44,height:44).fixedSize().transaction { $0.animation = nil }
        }
        .padding(.horizontal,16).padding(.vertical,6)
        .transaction { $0.animation = nil }
    }

    private func feed(_ page: ApplePage, _ width: CGFloat, top: CGFloat, bottom: CGFloat) -> some SwiftUI.View {
        let rows = page.rows.filter { page.context != "SEARCH" || searchFilter == "ALL" || $0.kind == searchFilter }
        let blocks: [FeedBlock] = page.channelClips ? [] : FeedBlock.make(rows)
        let key = page.scopeKey
        let queryKey = page.context == "SEARCH" ? page.query : ""
        let scrollKey = key + ":" + queryKey + (page.context == "SEARCH" ? ":" + searchFilter : "")
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment:.leading,spacing:0) {
                    if page.watch { watchDetails(page) }
                    else if page.context != "HOME" || page.fromLastVideo || page.rows.isEmpty {
                        Color.clear.frame(height:top+(page.context == "SEARCH" ? 66 : 54)).accessibilityHidden(true)
                    }
                    if page.loading && page.rows.isEmpty {
                        FeedPlaceholder(width:width).transition(.opacity)
                    }
                    if !page.channelName.isEmpty && !page.watch {
                        HStack {
                            Artwork(source:page.channelImage,avatar:true,fallback:page.channelName)
                                .frame(width:56,height:56).clipShape(Circle())
                            VStack(alignment:.leading) {
                                Text(page.channelName).font(.headline)
                                if !page.channelText.isEmpty {
                                    Text(page.channelText).font(.caption).foregroundColor(.secondary).lineLimit(3)
                                }
                            }
                        }.padding(16)
                    }
                    if !page.sections.isEmpty && page.context != "HOME" {
                        ScrollView(.horizontal,showsIndicators:false) {
                            HStack {
                                ForEach(page.sections,id:\.key) { section in
                                    let choice = page.action("SELECT_SECTION",section.key)
                                    Button { model.perform(choice) } label: {
                                        Text(section.title).font(.subheadline.weight(.medium))
                                            .foregroundColor(section.selected ? .accentColor : .primary)
                                            .padding(.horizontal,13).frame(height:44)
                                    }.buttonStyle(RCButton())
                                        .disabled(choice == nil)
                                        .accessibilityAddTraits(section.selected ? .isSelected : [])
                                }
                            }.padding(.horizontal,16)
                        }.padding(.vertical,5)
                    }
                    if page.fromLastVideo {
                        Text("По последнему видео").font(.headline).padding(.horizontal,18).padding(.vertical,12)
                    }
                    if page.channelClips { channelGrid(page,width) }
                    if let start = page.action("START_SHORTS") {
                        Button { model.perform(start) } label: {
                            Label("Смотреть Shorts",systemImage:"play.fill").frame(maxWidth:.infinity,minHeight:44)
                        }.buttonStyle(RCButton()).padding()
                    }
                    ForEach(blocks) { block in
                        blockContent(block,page,width)
                            .background(GeometryReader { geo in
                                Color.clear.preference(key:ScrollMarker.self,value:[block.id:geo.frame(in:.named(scrollKey)).minY])
                            }).id(block.id)
                    }
                    footer(page)
                    Color.clear.frame(height:bottom+(page.roots.isEmpty ? 12 : 68)).accessibilityHidden(true)
                }
                .animation(reduceMotion ? nil : .easeOut(duration:0.16),value:page.loading && page.rows.isEmpty)
            }
            .frame(width:width)
            .coordinateSpace(name:scrollKey)
            .simultaneousGesture(DragGesture(minimumDistance:12).onChanged { drag in
                guard page.context == "HOME", abs(drag.translation.height) > abs(drag.translation.width) else { return }
                let direction = drag.translation.height < 0 ? 1 : -1
                if homeDirection != direction {
                    homeDirection = direction
                    if direction == -1 { lastHomeEnd = "" }
                }
            })
            .onPreferenceChange(ScrollMarker.self) { values in
                if page.context == "HOME", model.page?.scopeKey == key, !page.sections.isEmpty,
                   let first = blocks.first, !values.isEmpty {
                    let offset = -(values[first.id] ?? -40)
                    if offset > 38 && topicsOpen { topicsOpen = false }
                    if offset <= 5 && !topicsOpen { topicsOpen = true }
                }
                if page.context == "HOME", homeDirection == 1,
                   blocks.suffix(3).contains(where:{ values[$0.id] != nil }),
                   let current = model.page, current.scopeKey == key, current.context == "HOME",
                   current.rows.last?.key == rows.last?.key, current.rows.count == rows.count,
                   !current.loading, let more = current.action("LOAD_MORE"), let last = blocks.last {
                    let end = scrollKey + ":" + last.id
                    if lastHomeEnd != end {
                        lastHomeEnd = end
                        model.perform(more)
                    }
                }
                if let first = values.filter({ $0.value <= 1 }).max(by:{ $0.value < $1.value }) {
                    bookmarks[scrollKey] = first.key
                } else if let y = values[blocks.first?.id ?? ""], y > 0 {
                    bookmarks.removeValue(forKey:scrollKey)
                }
            }
            .onAppear {
                if page.context == "HOME" { homeDirection = 0 }
                if let item = bookmarks[scrollKey], blocks.contains(where:{ $0.id == item }) {
                    proxy.scrollTo(item,anchor:.top)
                }
            }
            .id(scrollKey)
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }

    private func channelGrid(_ page: ApplePage, _ width: CGFloat) -> some SwiftUI.View {
        let count = max(2,Int(width / 120))
        let cell = max(1,(width - 3 * CGFloat(count-1)) / CGFloat(count))
        return LazyVGrid(columns:Array(repeating:GridItem(.fixed(cell),spacing:3,alignment:.top),count:count),spacing:10) {
            ForEach(page.rows,id:\.key) { row in
                card(row,page,cell,narrow:true)
            }
        }.padding(.vertical,8)
    }

    private func card(_ row: AppleCard, _ page: ApplePage, _ width: CGFloat, narrow: Bool) -> some SwiftUI.View {
        FeedCard(row:row,page:page,model:model,width:width,narrow:narrow)
            .frame(width:width,alignment:.topLeading)
            .onAppear { model.metrics.appeared(row, in:page) }
    }

    @ViewBuilder private func blockContent(_ block: FeedBlock, _ page: ApplePage, _ width: CGFloat) -> some SwiftUI.View {
        if block.shorts && block.cards.count > 1 {
            VStack(alignment:.leading,spacing:10) {
                Text("Shorts").font(.title3.bold()).padding(.horizontal,18)
                ScrollView(.horizontal,showsIndicators:false) {
                    LazyHStack(alignment:.top,spacing:10) {
                        ForEach(block.cards,id:\.key) { row in
                            card(row,page,width * 0.415,narrow:true)
                        }
                    }.padding(.horizontal,18)
                }
            }.padding(.vertical,12)
        } else if let row = block.cards.first {
            card(row,page,width,narrow:false)
        }
    }

    private func watchDetails(_ page: ApplePage) -> some SwiftUI.View {
        VStack(alignment:.leading,spacing:12) {
            if let card = page.current {
                Button { panel = .details } label: {
                    VStack(alignment:.leading,spacing:5) {
                        Text(card.title).font(.headline).multilineTextAlignment(.leading).lineLimit(3)
                        HStack(spacing:6) {
                            if !card.subtitle.isEmpty { Text(card.subtitle).foregroundColor(.secondary).lineLimit(1) }
                            Text("ещё").fontWeight(.semibold)
                            Image(systemName:"chevron.down").imageScale(.small)
                        }.font(.subheadline)
                    }.frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                    .padding(12)
                }.buttonStyle(RCButton(.shared)).accessibilityIdentifier("watch.description").accessibilityHint("Показать описание")
                HStack(spacing:10) {
                    let channel = page.action("OPEN_CHANNEL",card.channelKey)
                    Button { model.perform(channel) } label: {
                        HStack(spacing:9) {
                            Artwork(source:card.avatarURL,avatar:true,fallback:card.author)
                                .frame(width:36,height:36).clipShape(Circle())
                            Text(card.author).font(.subheadline.bold()).lineLimit(1)
                        }.frame(minHeight:44).contentShape(Rectangle())
                        .padding(.horizontal,10)
                    }.buttonStyle(RCButton(.shared)).disabled(channel == nil)
                    Spacer(minLength:0)
                    if !page.shareURL.isEmpty {
                        Button { panel = .share } label: {
                            Label("Поделиться",systemImage:"square.and.arrow.up")
                                .font(.subheadline.weight(.medium)).padding(.horizontal,13)
                                .frame(height:44)
                        }.buttonStyle(RCButton())
                    }
                }
            }
            if !page.viewedKey.isEmpty {
                if page.action("NET.RATE_VIDEO") != nil {
                    AccountButtons(page:page,model:model).id(page.viewedKey).controlGlass(Capsule())
                }
                Divider().padding(.horizontal,12)
                Button { openComments(page) } label: {
                    HStack {
                        Text("Комментарии").font(.subheadline.bold())
                        Text(page.commentCount).font(.subheadline).foregroundColor(.secondary)
                        Spacer()
                        Image(systemName:"chevron.up.chevron.down").font(.caption)
                    }.frame(minHeight:48).padding(.horizontal,14)
                }.buttonStyle(RCButton(.shared)).accessibilityIdentifier("watch.comments")
            }
            if !page.rows.isEmpty { Text("По теме видео").font(.headline).padding(.top,4) }
        }.padding(.horizontal,16).padding(.vertical,12)
    }

    private func homeToolbar(_ page: ApplePage) -> some SwiftUI.View {
        HStack(spacing:10) {
            if !page.sections.isEmpty {
                ZStack(alignment:.leading) {
                if topicsOpen {
                    ScrollView(.horizontal,showsIndicators:false) {
                        HStack(spacing:4) {
                            ForEach(page.sections,id:\.key) { section in
                                let command = page.action("SELECT_SECTION",section.key)
                                Button {
                                    withAnimation(motion) { topicsOpen = false }
                                    model.perform(command)
                                } label: {
                                    Text(section.title).font(.subheadline.weight(.medium))
                                        .padding(.horizontal,13).frame(height:44)
                                        .foregroundColor(section.selected ? .accentColor : .primary)
                                }.disabled(!section.selected && command == nil)
                                    .accessibilityAddTraits(section.selected ? .isSelected : [])
                            }
                        }.padding(3)
                    }.frame(height:50)
                        .transition(.scale(scale:0.85,anchor:.leading).combined(with:.opacity))
                } else {
                    Button { withAnimation(reduceMotion ? nil : RCMotion.control(0.18)) { topicsOpen = true } } label: {
                        Label(page.sections.first(where: { $0.selected })?.title ?? "Разделы",systemImage:"line.3.horizontal.decrease")
                            .font(.subheadline.weight(.medium)).lineLimit(1)
                            .frame(minHeight:46).padding(.horizontal,16)
                    }.transition(.opacity)
                }
                }
                .controlGlass(Capsule())
                .simultaneousGesture(LongPressGesture(minimumDuration:0.33).onEnded { _ in
                    withAnimation(motion) { topicsOpen = true }
                })
                .simultaneousGesture(DragGesture(minimumDistance:16).onEnded { drag in
                    let dx = drag.translation.width
                    guard abs(dx) > abs(drag.translation.height), abs(dx) < 100,
                          let index = page.sections.firstIndex(where:{ $0.selected }) else { return }
                    let next = index + (dx < 0 ? 1 : -1)
                    guard page.sections.indices.contains(next) else { return }
                    model.perform(page.action("SELECT_SECTION",page.sections[next].key))
                })
            }
            Spacer(minLength:0)
            Glyph(name:topicsOpen && !page.sections.isEmpty ? "xmark" : "bell",title:topicsOpen && !page.sections.isEmpty ? "Свернуть разделы" : "Диагностика") {
                if topicsOpen && !page.sections.isEmpty { withAnimation(motion) { topicsOpen = false } }
                else { model.logs.history() }
            }.matchedGeometryEffect(id:"bell-to-keyboard",in:toolbarFrames).id(topicsOpen)
                .transition(.scale(scale:0.7).combined(with:.opacity))
                .padding(1)
        }.buttonStyle(RCButton(.shared)).padding(.horizontal,16).padding(.top,6)
    }

    private func shortActions(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:12) {
            if page.action("NET.RATE_VIDEO") != nil {
                AccountButtons(page:page,model:model,vertical:true).id(page.viewedKey).controlGlass(Capsule())
            }
            if page.modal && !page.viewedKey.isEmpty {
                Glyph(name:"info.circle",title:"Описание ролика") { panel = .shortDetails }
                if let channel = page.action("OPEN_CHANNEL",page.current?.channelKey ?? "") {
                    Glyph(name:"person.circle",title:"Канал") { model.perform(channel) }
                }
            }
            if !page.viewedKey.isEmpty {
                VStack(spacing:0) {
                    Glyph(name:"bubble.right",title:"Комментарии") { openComments(page) }
                    if !page.commentCount.isEmpty { Text(page.commentCount).font(.caption2.bold()) }
                }
            }
            if !page.shareURL.isEmpty {
                Glyph(name:"square.and.arrow.up",title:"Поделиться") { panel = .share }
            }
        }
        .foregroundColor(.white).padding(3)
    }

    private func footer(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:12) {
            if page.loading && !page.rows.isEmpty { ProgressView() }
            if !page.loading && page.rows.isEmpty && !page.watch && page.message.isEmpty && model.problem.isEmpty && page.context != "SEARCH" {
                Text("Пока нет видео").font(.headline).foregroundColor(.secondary)
            }
            if page.context == "SEARCH" && !page.query.isEmpty && page.rows.isEmpty && !page.loading
                && page.message.isEmpty && model.problem.isEmpty {
                Text("По запросу «" + page.query + "» ничего не найдено").foregroundColor(.secondary)
            }
            ForEach(page.items.filter { ["LOAD_MORE","RETRY","REFRESH"].contains($0.action) },id:\.action) { item in
                Button { model.perform(item) } label: { Text(labels[item.action] ?? item.action).padding(.horizontal,16).frame(minHeight:44) }.buttonStyle(RCButton())
            }
        }.frame(maxWidth:.infinity).padding()
    }
}
