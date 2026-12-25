import UIKit
import WebKit
import SwiftUI
import Combine
import LiquidSnakeCore

@main
final class Delegate: UIResponder, UIApplicationDelegate, AppleServices, WKHTTPCookieStoreObserver {
    private var started = false
    private var background = false
    private let guest = WKWebsiteDataStore.nonPersistent()
    private lazy var movie = Movie(dataStore: guest)
    private let screen = Screen()
    private lazy var host = AppleHost(services:self, surface:movie, mount:movie, display:screen)
    fileprivate func connect(_ window: InteractionWindow) {
        InteractionWindow.current = window
        if started {
            window.rootViewController = screen
            window.makeKeyAndVisible()
            return
        }
        started = true
        movie.host = host
        movie.preview = screen.preview
        movie.previewChanged = { [weak self] key in self?.screen.prepared(key) }
        movie.aspectChanged = { [weak self] in self?.screen.videoAspect($0) }
        movie.diagnostic = { [weak self] in self?.screen.diagnostic($0) }
        screen.ui = host.screen
        window.rootViewController = screen
        window.makeKeyAndVisible()
        let jar = guest.httpCookieStore
        Task { @MainActor in
            for cookie in GuestVault.load() {
                await withCheckedContinuation { (done: CheckedContinuation<Void,Never>) in
                    jar.setCookie(cookie) { done.resume() }
                }
            }
            jar.add(self)
            host.start()
        }
    }
    private var cookieGeneration = 0
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        cookieGeneration += 1
        let revision = cookieGeneration
        cookieStore.getAllCookies { [weak self] entries in
            guard self?.cookieGeneration == revision else { return }
            GuestVault.save(entries)
        }
    }
    fileprivate func resignActive() {
        InteractionWindow.current?.releaseTouch()
        host.leavingForeground()
    }
    fileprivate func becomeActive() { host.cancelHandoff() }
    fileprivate func enterBackground() {
        guard !background else { return }
        background = true
        screen.setBackground(true)
        host.foreground(active:false)
    }
    fileprivate func enterForeground() {
        guard background else { return }
        background = false
        screen.setBackground(false)
        host.foreground(active:true)
    }
    func applicationDidReceiveMemoryWarning(_ application: UIApplication) { movie.discardPrepared() }
    func applicationWillTerminate(_ application: UIApplication) {
        guest.httpCookieStore.remove(self)
        host.close()
    }
    private var tasks = [Int32:Task<Void,Never>]()
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration:config,delegate:RedirectGuard(),delegateQueue:nil)
    }()
    func read(key: String) -> String? {
        key == "liquid-snake.FEED" ? GuestVault.lastVideo() : UserDefaults.standard.string(forKey:key)
    }
    func save(key: String, value: String) {
        if key == "liquid-snake.FEED" { GuestVault.saveVideo(value) }
        else { UserDefaults.standard.set(value,forKey:key) }
    }
    func cancel(ticket: Int32) { tasks.removeValue(forKey:ticket)?.cancel() }
    func fetch(ticket: Int32, url: String, headers: [String:String], body: String?) {
        guard let endpoint = URL(string:url), GuestPolicy.accepts(endpoint) else {
            host.reply(ticket:ticket,status:400,text:"")
            return
        }
        var request = URLRequest(url:endpoint, timeoutInterval:20)
        request.allHTTPHeaderFields = headers
        if let payload = body {
            request.httpMethod = "POST"
            request.httpBody = Data(payload.utf8)
        }
        let jar = guest.httpCookieStore
        tasks[ticket] = Task { @MainActor [weak self] in
            guard let self = self else { return }
            do {
                let all: [HTTPCookie] = await withCheckedContinuation { continuation in
                    jar.getAllCookies { continuation.resume(returning:$0) }
                }
                try Task.checkCancellation()
                let selected = GuestPolicy.select(all, for:endpoint)
                let fields = HTTPCookie.requestHeaderFields(with:selected)
                request.setValue(fields["Cookie"],forHTTPHeaderField:"Cookie")
                let (data,response) = try await self.session.data(for:request)
                try Task.checkCancellation()
                guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
                let updates = GuestPolicy.responseCookies(http)
                if !updates.isEmpty {
                    for cookie in updates {
                        try Task.checkCancellation()
                        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                            if cookie.value.isEmpty || (cookie.expiresDate.map { $0 <= Date() } ?? false) {
                                jar.delete(cookie) { continuation.resume() }
                            } else {
                                jar.setCookie(cookie) { continuation.resume() }
                            }
                        }
                    }
                    self.cookiesDidChange(in:jar)
                }
                guard !Task.isCancelled, self.tasks.removeValue(forKey:ticket) != nil else { return }
                self.host.reply(ticket:ticket,status:Int32(http.statusCode),text:String(data:data,encoding:.utf8) ?? "")
            } catch {
                guard !Task.isCancelled, self.tasks.removeValue(forKey:ticket) != nil else { return }
                self.host.reply(ticket:ticket,status:503,text:"")
            }
        }
    }
}

// A scene may reconnect during the same application lifetime. Keep the
// existing host and guest session, and only replace the scene's window.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private weak var owner: Delegate?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene,
              let app = UIApplication.shared.delegate as? Delegate else { return }
        owner = app
        let window = InteractionWindow(windowScene:scene)
        self.window = window
        app.connect(window)
    }

    func sceneWillResignActive(_ scene: UIScene) { owner?.resignActive() }
    func sceneDidBecomeActive(_ scene: UIScene) { owner?.becomeActive() }
    func sceneDidEnterBackground(_ scene: UIScene) { owner?.enterBackground() }
    func sceneWillEnterForeground(_ scene: UIScene) { owner?.enterForeground() }

    func sceneDidDisconnect(_ scene: UIScene) {
        window?.rootViewController = nil
        window = nil
        owner = nil
    }
}

final class Screen: UIViewController, AppleDisplay {
    private let model = Presentation()
    private lazy var playback = SystemPlayback { [weak self] item,seconds in
        self?.model.perform(item,seconds:seconds)
    }
    var ui: AppleScreen!
    private let movie = MovieContainer()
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
                self?.diagnostic("Для выхода из полного экрана поверните iPhone вертикально.")
            }
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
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
        let child = UIHostingController(rootView: SnakeView(model: model, movie: movie, preview:preview))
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
    func diagnostic(_ text:String) { model.record(text) }
    func display(page: ApplePage) {
        model.hasSurface = !movie.isHidden
        model.problem = ""
        model.record(page.message)
        model.metrics.received(page)
        model.rememberParents(for:page)
        model.page = page
        playback.update(page)
        updateOrientation(page.watch)
    }
    func progress(seconds: Double) { model.clock.seconds = seconds; playback.position(seconds) }
    func report(message: String) { model.record(message); model.problem = message }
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
    private(set) var notices = [String]()
    func record(_ note: String) {
        guard !note.isEmpty, !notices.contains(note) else { return }
        notices.insert(note,at:0)
        if notices.count > 20 { notices.removeLast() }
    }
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
        items.filter { $0.group == "PLAYER" && $0.action != "SEEK" && !(shortRoot && $0.action == "STOP") }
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
    "MEDIA.SYSTEM_PIP":"Картинка в картинке", "START_SHORTS":"Смотреть Shorts", "PIP_ENABLED":"Мини-плеер", "AUTOPLAY":"Автовоспроизведение"
]
private let symbols = [
    "HOME":"house", "SHORTS":"play.rectangle.on.rectangle", "SUBSCRIPTIONS":"rectangle.stack",
    "SETTINGS":"gearshape", "SEARCH":"magnifyingglass", "PAUSE":"pause.fill",
    "RESUME":"play.fill", "NEXT":"forward.end.fill", "PREVIOUS":"backward.end.fill",
    "STOP":"xmark", "EXPAND":"arrow.up.left.and.arrow.down.right", "RESTORE":"arrow.uturn.backward",
    "MEDIA.SYSTEM_PIP":"pip.enter", "RETRY_PLAYBACK":"arrow.clockwise", "REFRESH":"arrow.clockwise", "BACK":"chevron.backward"
]

private struct MovieSlot: UIViewRepresentable {
    let movie: UIView
    var showControls = false
    func makeUIView(context: Context) -> UIView { movie }
    func updateUIView(_ view: UIView, context: Context) {
        (view as? MovieContainer)?.showControls = showControls
    }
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

private struct ShortsPanel: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let width: CGFloat
    let backProgress: CGFloat
    let typing: Bool
    @SwiftUI.Binding var expanded: Bool
    @SwiftUI.Binding var absorbing: Bool
    let namespace: Namespace.ID
    @EnvironmentObject private var scrub: ScrubLock
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Environment(\.colorSchemeContrast) private var contrast
    @ObservedObject var driver: PanelDriver
    @State private var pendingSearch: String?
    @State private var pressedGlass: String?
    private func glassButton(_ id:String) -> RCButton {
        RCButton(.shared) { down in
            if down { pressedGlass = id }
            else if pressedGlass == id { pressedGlass = nil }
        }
    }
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
        if next.form != .expanded { pendingSearch = nil }
        if next.progress > 0 && next.form == .channel && !next.reduced {
            driver.previewBack(next.progress,expanded:next.expanded)
        } else {
            driver.move(next.form,reduce:next.reduced)
        }
    }
    private var systemTabs: Bool {
        form != .compact && driver.motion.tabsReady
    }

    private func select(_ key: String) {
        guard !scrub.busy, !absorbing, let current = model.page, current.scopeKey == page.scopeKey else { return }
        pendingSearch = nil
        if current.shortRoot && key == "SHORTS" { expanded.toggle() }
        else if current.shortRoot && !expanded && key == "SEARCH" {
            pendingSearch = current.scopeKey
            expanded = true
        } else { model.perform(current.action("SELECT_ROOT",key)) }
    }

    @ViewBuilder private func surface(_ id: String, _ w: CGFloat, _ h: CGFloat,
                                      contact: CGFloat = 0, opacity: CGFloat = 1) -> some SwiftUI.View {
        // Controls sit above this surface. During a split or an unavailable
        // command the glass still owns its footprint, including button gaps.
        let shape = PanelGlassShape(contact:contact)
        let down = pressedGlass == id
        material(id,w,h,shape:shape)
            .scaleEffect(down && !reduceMotion ? 0.96 : 1)
            .brightness(down ? -0.05 : 0)
            .animation(reduceMotion ? nil : RCMotion.control(down ? 0.10 : 0.16),value:down)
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
                if id == "left" || id == "crest" {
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
            // Keep the material in the same container while UIKit takes over.
            // A hit-test change must not recreate either surface.
            surface("left",leftWidth*stretch,height,opacity:driver.motion.tabsReady ? 0 : g.lowerGlassOpacity)
                .offset(x:-outer+leftWidth/2)
                .allowsHitTesting(!driver.motion.tabsReady)
            if !driver.motion.tabsReady {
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
            GlassEffectContainer(spacing:min(4*scale,metrics.gap/2)) { materials(g) }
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
        let compact = form == .compact
        let active = key == page.root
        let reveal = g.opening.map { panelEase(($0-0.065*CGFloat(index))/0.63) } ?? g.labels
        let opacity = left || right ? 1 : key == "HOME" && g.blur > 0 ? g.home : reveal
        let ready = compact && driver.motion.compactReady && (left || right)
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
        .buttonStyle(glassButton(left ? "left" : "right"))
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
        let interactive = systemTabs && !scrub.busy && !typing && !absorbing
        return ZStack {
            // Keep UIKit and its selection lens mounted through the swipe.
            // Only the visible, settled controls may receive touches.
            RootTabStrip(roots:page.roots,selected:page.root,interactive:interactive,select:select)
                .frame(width:metrics.tabWidth,height:metrics.tabHeight)
                .scaleEffect(x:1-0.034*min(0,g.bump),y:1)
                .offset(y:metrics.tabOffset)
                .opacity(driver.motion.tabsReady ? 1 : Double(g.stripOpacity))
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
        }.buttonStyle(glassButton("player")).accessibilityLabel(Text(labels[command.action] ?? command.action))
    }

    private func accessory(_ g: PanelLayout) -> some SwiftUI.View {
        let card = page.current
        let channel = page.action("OPEN_CHANNEL",card?.channelKey ?? "")
        let name = [card?.author,card?.channelKey].compactMap { $0 }.first { !$0.isEmpty } ?? (page.loading || page.detailsLoading ? "Загрузка…" : "Автор недоступен")
        let confirmed = page.playingShort && !page.viewedKey.isEmpty && page.pendingKey.isEmpty && page.viewedKey == page.activeKey
        let seek = confirmed ? page.action("SEEK") : nil
        return HStack(spacing:0) {
            Button { if !scrub.busy { model.perform(channel) } } label: {
                Artwork(source:card?.imageURL ?? "",fallback:name)
                    .frame(width:32,height:32).clipShape(RoundedRectangle(cornerRadius:9))
                    .frame(width:44,height:44).contentShape(Rectangle())
            }.buttonStyle(glassButton("player")).disabled(channel == nil)
                .accessibilityLabel(Text("Канал "+name))
                .accessibilityHidden(true)
            VStack(alignment:.leading,spacing:0) {
                Button { if !scrub.busy { model.perform(channel) } } label: {
                    VStack(alignment:.leading,spacing:0) {
                        Text(card?.title ?? "").font(.caption.bold())
                        Text(name).font(.caption2).foregroundColor(.secondary)
                    }.lineLimit(1).frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                }.buttonStyle(glassButton("player")).disabled(channel == nil)
                    .accessibilityIdentifier("shorts.author")
                Timeline(clock:model.clock,duration:confirmed ? page.duration : 0,compact:true,trackHeight:12,
                         seek:seek.map { _ in { value in
                             guard let current = model.page, current.sessionKey == page.sessionKey,
                                   current.viewedKey == page.viewedKey else { return }
                             model.perform(current.action("SEEK"),seconds:value)
                         } }).id(page.viewedKey)
            }
            .accessibilityElement(children:.contain)
            .accessibilityAction(named:Text("Описание ролика")) { showDetails() }
            .simultaneousGesture(DragGesture(minimumDistance:10).onEnded { drag in
                if -drag.translation.height > max(22,abs(drag.translation.width)) { showDetails() }
            })
            if confirmed && !page.buffering, let item = page.action("RESUME") ?? page.action("PAUSE") {
                control(item)
            }
            if expanded && g.labels > 0, let next = page.action("NEXT") {
                control(next).opacity(Double(g.labels)).allowsHitTesting(g.labels > 0.95)
                    .accessibilityHidden(g.labels <= 0.95)
            }
        }.padding(.horizontal,5).dynamicTypeSize(...DynamicTypeSize.large)
    }

    private func showDetails() {
        guard !scrub.busy, !absorbing, !page.viewedKey.isEmpty else { return }
        absorbing = true
    }

    @ViewBuilder private func player(_ g: PanelLayout) -> some SwiftUI.View {
        let row = accessory(g).frame(width:max(1,g.width*metrics.scale(for:g)),height:44)
        if #available(iOS 18.0,*), !reduceMotion {
            row.matchedTransitionSource(id:"shortDetails",in:namespace)
        } else { row }
    }

    var body: some SwiftUI.View {
        let g = driver.motion.layout
        let hand = metrics.handOpacity(g)
        let ready = g.content > 0.95 && page.shortRoot && !absorbing && !typing
        ZStack {
            glassGroup(g).transition(.identity)
            tabs(g).allowsHitTesting(!typing && !absorbing)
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
        .accessibilityHidden(typing || absorbing)
        .animation(reduceMotion ? .easeOut(duration:0.14) : nil,value:form)
        .onAppear {
            driver.resume(UIApplication.shared.applicationState != .background)
            update(target)
        }
        .onDisappear { pendingSearch = nil; driver.resume(false) }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.didEnterBackgroundNotification)) { _ in
            pendingSearch = nil
            driver.resume(false)
        }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.didBecomeActiveNotification)) { _ in
            driver.resume(true)
        }
        .onChange(of:target) { next in update(next) }
        .onChange(of:page.scopeKey) { _ in pendingSearch = nil }
        .onChange(of:absorbing) { value in if value { pendingSearch = nil } }
        .onChange(of:form) { _ in pressedGlass = nil }
        .onReceive(ControlHold.shared.$active.removeDuplicates()) { if !$0 { pressedGlass = nil } }
        .onChange(of:driver.motion.tabsReady) { ready in
            if ready, pendingSearch == page.scopeKey, expanded, page.shortRoot {
                pendingSearch = nil
                select("SEARCH")
            }
        }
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

private struct Preferences: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let top, bottom: CGFloat
    var body: some SwiftUI.View {
        List {
            Color.clear.frame(height:top+42).listRowBackground(Color.clear).accessibilityHidden(true)
            SwiftUI.Section(header:Text("Воспроизведение"),footer:Text("Мини-плеер оставляет видео на экране при переходе в другой раздел.")) {
                ForEach(page.items.filter { $0.group == "SETTINGS" && $0.action != "MEDIA.BACKGROUND_MODE" },id:\.action) { item in
                    Toggle(isOn:SwiftUI.Binding(get:{ item.checked },set:{ newValue in
                        if newValue != item.checked { model.perform(item) }
                    })) {
                        Label(labels[item.action] ?? item.action,
                              systemImage:item.action == "AUTOPLAY" ? "play.circle" : "pip")
                    }
                }
            }
            if let mode = page.action("MEDIA.BACKGROUND_MODE") {
                SwiftUI.Section(header:Text("При сворачивании"),footer:Text(
                    mode.choice == "AUDIO" ? "Фоновый звук доступен только у поддерживающих его источников. Встроенный YouTube ставится на паузу." :
                    mode.choice == "PIP" ? "Видео со звуком продолжится в системном окне, если iOS и плеер разрешат PiP. Окно можно открыть заранее кнопкой на видео." :
                    "При уходе из приложения воспроизведение приостановится."
                )) {
                    Picker("Воспроизведение",selection:SwiftUI.Binding(get:{ mode.choice },set:{ value in
                        if value != mode.choice { model.perform(mode,text:value) }
                    })) {
                        Text("Картинка в картинке").tag("PIP")
                        Text("Только аудио").tag("AUDIO")
                        Text("Пауза").tag("PAUSE")
                    }.pickerStyle(.inline).labelsHidden()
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
    case notices = "Уведомления"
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
                        case .notices:
                            if model.notices.isEmpty {
                                Label("Пока нет уведомлений",systemImage:"bell").foregroundColor(.secondary)
                            } else {
                                ForEach(model.notices,id:\.self) { note in
                                    Label(note,systemImage:"info.circle")
                                    Divider()
                                }
                            }
                            Text("В гостевом режиме здесь отображаются сообщения приложения за текущий сеанс.")
                                .font(.footnote).foregroundColor(.secondary)
                        case .share: EmptyView()
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(18)
            }
        }
    }

    @ViewBuilder private func comments(_ page: ApplePage) -> some SwiftUI.View {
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

private struct SnakeView: SwiftUI.View {
    @ObservedObject var model: Presentation
    let movie: UIView
    let preview: UIView
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @StateObject private var scrub = ScrubLock()
    @State private var panelDriver = PanelDriver()
    @State private var navigationBounds: CGRect = .zero
    @State private var searchReveal: CGFloat = 0
    @State private var expanded = false
    @State private var fullscreen = false
    @State private var topicsOpen = false
    @State private var absorbing = false
    @Namespace private var detailsZoom
    @Namespace private var toolbarFrames
    @State private var panel: DetailPanel?
    @State private var readingVideo = ""
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var bookmarks: [String:String] = [:]
    @State private var translation: CGFloat = 0
    @State private var edgeScope: String?
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var controlsHidden = false
    @State private var youtubeControls = false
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
    private var gestureBlocked: Bool { youtubeControls || scrub.busy || InteractionWindow.holdingControl }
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
                    .onChange(of:page.sessionKey) { _ in youtubeControls = false }
                    .onChange(of:page.scopeKey) { _ in youtubeControls = false }
                    .onChange(of:page.context) { context in
                        if context != "SEARCH" { searchReveal = 0 }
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
                        topicsOpen = false
                        absorbing = false
                        panel = nil
                        fullscreen = false
                        translation = 0
                        edgeScope = nil
                        resetSwipe()
                        controlsHidden = false
                        typing = page.context == "SEARCH" && page.rows.isEmpty
                    }
                    .onChange(of:model.problem) { message in
                        if !message.isEmpty { withAnimation(motion) { translation = 0 } }
                    }
                    .onChange(of:page.viewedKey) { id in
                        absorbing = false
                        if landing && id != leavingKey { resetSwipe() }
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
                        if !active && departing == 0 && slide != 0 { cancelSwipe() }
                    }
                    .onChange(of:page.message) { error in
                        if !error.isEmpty && landing { resetSwipe() }
                    }
                    .task(id:departing) { await finishSwipe() }
                    .task(id:finishing) { await finishMinimize() }
                    .onAppear { draft = page.query }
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
        .task(id:absorbing) {
            guard absorbing else { return }
            if !reduceMotion {
                do { try await Task.sleep(nanoseconds:220_000_000) } catch { return }
            }
            if !Task.isCancelled && absorbing && panel == nil { panel = .shortDetails }
        }
        .sheet(item:$panel,onDismiss:closeReader) { item in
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
        let embedded = youtubeControls && shown && (page.watch || clip)
        let full = (fullscreen || wide || embedded) && page.watch
        let mini = !page.watch && !short && page.action("EXPAND") != nil
        let canHide = shown && !mini && page.action("PAUSE") != nil && !page.buffering && !voiceOver
        let visible = !embedded && (!canHide || !controlsHidden)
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
            viewport(page,width,height,clip,embedded:embedded,
                     insetTop:embedded ? (clip || full ? top : 0)+46 : 0,
                     insetBottom:embedded && (clip || full) ? bottom+(clip ? dock : 0) : 0)
                .overlay {
                    if mini && (!shown || page.buffering) {
                        ProgressView().tint(.white).allowsHitTesting(false)
                    } else if page.watch && !full && (!shown || page.buffering) {
                        Artwork(source:page.current?.imageURL ?? source?.image ?? "")
                            .frame(width:width,height:height)
                            .transition(.opacity).allowsHitTesting(false)
                    }
                }
                .gesture(moveMini(travel),including:mini ? .gesture : .subviews)
                .onTapGesture {
                    guard !gestureBlocked else { return }
                    if mini { expandMini(page,from:miniRect) }
                    else if short && expanded { expanded = false }
                    else if canHide { withAnimation(motion) { controlsHidden.toggle() } }
                }
                .overlay(alignment:.bottomTrailing) {
                    if !embedded && clip && (!page.shareURL.isEmpty || !page.viewedKey.isEmpty) && slide == 0 && departing == 0 {
                        shortActions(page).allowsHitTesting(!scrub.busy).padding(.bottom,bottom+dock+16).padding(.trailing,12)
                    }
                }
                .overlay {
                    if embedded {
                        HStack {
                            Label("Управление YouTube",systemImage:"gearshape").font(.subheadline)
                            Spacer()
                            Button("Готово") { youtubeControls = false; controlsHidden = false }
                                .frame(minWidth:64,minHeight:44).font(.headline)
                        }
                        .foregroundColor(.white).padding(.horizontal,16)
                        .frame(height:46).background(Color.black)
                        .padding(.top,clip || full ? top : 0)
                        .frame(maxHeight:.infinity,alignment:.top)
                    } else if (mini || clip || page.watch) && visible && progress == 0 && slide == 0 && departing == 0 {
                        movieControls(page,short:clip,mini:mini,wide:wide,miniRect:miniRect)
                            .padding(.horizontal,edge)
                            .padding(.top,clip ? top+46 : full ? top : 0)
                            .padding(.bottom,clip ? dock+bottom : full ? bottom : 0)
                    }
                }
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

            if short && !embedded {
                if page.shortRoot && expanded && !clip {
                    Color.clear.contentShape(Rectangle())
                        .onTapGesture { if !gestureBlocked { expanded = false } }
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
        // A vertical gesture in the viewing area folds the panel even when
        // the viewport has no item or its previous page turn is in flight.
        // Only shortDrag below can commit a change of video.
        .simultaneousGesture(DragGesture(minimumDistance:8).onChanged { drag in
            guard page.shortRoot, expanded, !gestureBlocked, !absorbing,
                  drag.startLocation.y < size.height-bottom-dock,
                  abs(drag.translation.height) > abs(drag.translation.width) else { return }
            expanded = false
        }, including:page.shortRoot ? .all : .subviews)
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
                .lineLimit(2).padding(.horizontal,12)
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
                } else if let submit = page.action("QUERY") { searchField(submit) }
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

    private func viewport(_ page: ApplePage, _ width: CGFloat, _ height: CGFloat, _ short: Bool, embedded:Bool, insetTop:CGFloat, insetBottom:CGFloat) -> some SwiftUI.View {
        let offset = short && !reduceMotion && !landing ? slide : 0
        return ZStack {
            MovieSlot(movie:movie,showControls:embedded)
                .allowsHitTesting(embedded).accessibilityHidden(!embedded)
                .frame(width:width,height:max(0,height-insetTop-insetBottom))
                .offset(y:offset+(insetTop-insetBottom)/2)
            if short {
                // Keep a waiting clip draggable, even before its surface has a first frame.
                let confirmed = page.playingShort && page.activeKey == page.viewedKey && page.pendingKey.isEmpty
                if !landing && !confirmed, let card = page.current {
                    Artwork(source:card.imageURL)
                        .frame(width:width,height:height).offset(y:offset)
                        .allowsHitTesting(false)
                }
                // Mount both neighbours before the gesture. All slots move by the same offset.
                if let next = neighbour(page,forward:true) {
                    ZStack {
                        Artwork(source:next.imageURL)
                        MovieSlot(movie:preview)
                            .opacity(model.previewKey == next.key ? 1 : 0)
                    }.frame(width:width,height:height).offset(y:offset+height)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
                if let previous = neighbour(page,forward:false) {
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
        .gesture(shortDrag(page,height:height),including:short && !embedded ? .gesture : .subviews)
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
                guard !gestureBlocked, departing == 0, !page.viewedKey.isEmpty,
                      swipeBegan != nil || abs(dy) > abs(g.translation.width) else { return }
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
            if page.buffering && (!page.viewedKey.isEmpty || page.playingShort) { ProgressView().tint(.white) }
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
        let corner = page.playerItems.filter { !(mini && $0.action == "MEDIA.SYSTEM_PIP") && !["STOP","PREVIOUS","NEXT","RESUME","PAUSE","RETRY_PLAYBACK"].contains($0.action) }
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
                    if !mini && !page.sessionKey.isEmpty && page.pendingKey.isEmpty {
                        Glyph(name:"gearshape",title:"Качество и субтитры YouTube") {
                            expanded = false
                            youtubeControls = true
                        }.accessibilityIdentifier("player.youtube.controls")
                    }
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
                if let previous = page.action("PREVIOUS") { mediaButton(previous,compact:true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false).accessibilityHidden(true) }
                ForEach(center.filter { !page.shortRoot || $0.action == "RETRY_PLAYBACK" },id:\.action) { item in mediaButton(item,compact:mini) }
                if !page.shortRoot, let next = page.action("NEXT") { mediaButton(next,compact:true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false).accessibilityHidden(true) }
            }.allowsHitTesting(!scrub.busy)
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

    private func searchField(_ item: AppleItem) -> some SwiftUI.View {
        HStack(spacing:10) {
            HStack(spacing:9) {
                Image(systemName:"magnifyingglass").foregroundColor(.secondary)
                TextField("Поиск",text:$draft).focused($typing).submitLabel(.search)
                    .onSubmit {
                        typing = false
                        model.perform(item,text:draft)
                    }
                if !draft.isEmpty {
                    Glyph(name:"xmark.circle.fill",title:"Очистить") { draft = "" }.foregroundColor(.secondary)
                }
            }.frame(minHeight:46).padding(.horizontal,15)
                .controlGlass(Capsule())
                .modifier(SearchReveal(progress:reduceMotion ? 1 : searchReveal))
            if typing {
                Glyph(name:"keyboard.chevron.compact.down",title:"Закрыть клавиатуру") { typing = false }
                    .matchedGeometryEffect(id:"bell-to-keyboard",in:toolbarFrames)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal,16).padding(.vertical,6)
        .onAppear {
            withAnimation(reduceMotion ? nil : .spring(response:0.36,dampingFraction:0.78)) {
                searchReveal = 1
            }
        }
    }

    private func feed(_ page: ApplePage, _ width: CGFloat, top: CGFloat, bottom: CGFloat) -> some SwiftUI.View {
        let blocks: [FeedBlock] = page.channelClips ? [] : FeedBlock.make(page.rows)
        let key = page.scopeKey
        let queryKey = page.context == "SEARCH" ? page.query : ""
        let scrollKey = key + ":" + queryKey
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
            .onPreferenceChange(ScrollMarker.self) { values in
                if let first = values.filter({ $0.value <= 1 }).max(by:{ $0.value < $1.value }) {
                    bookmarks[scrollKey] = first.key
                } else if let y = values[blocks.first?.id ?? ""], y > 0 {
                    bookmarks.removeValue(forKey:scrollKey)
                }
            }
            .onAppear {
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
            }
            Spacer(minLength:0)
            Glyph(name:topicsOpen ? "xmark" : "bell",title:topicsOpen ? "Свернуть разделы" : "Уведомления") {
                if topicsOpen { withAnimation(motion) { topicsOpen = false } }
                else { panel = .notices }
            }.matchedGeometryEffect(id:"bell-to-keyboard",in:toolbarFrames).id(topicsOpen)
                .transition(.scale(scale:0.7).combined(with:.opacity))
                .padding(1)
        }.buttonStyle(RCButton(.shared)).padding(.horizontal,16).padding(.top,6)
    }

    private func shortActions(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:12) {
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
