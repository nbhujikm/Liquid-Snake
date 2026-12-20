import UIKit
import WebKit
import SwiftUI
import LiquidSnakeCore

@main
final class Delegate: UIResponder, UIApplicationDelegate, AppleServices, WKHTTPCookieStoreObserver {
    var window: UIWindow?
    private let guest = WKWebsiteDataStore.nonPersistent()
    private lazy var movie = Movie(dataStore: guest)
    private let screen = Screen()
    private lazy var host = AppleHost(services:self, surface:movie, mount:movie, display:screen)
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey:Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        movie.host = host
        movie.aspectChanged = { [weak self] in self?.screen.videoAspect($0) }
        movie.diagnostic = { [weak self] in self?.screen.diagnostic($0) }
        screen.ui = host.screen
        window.rootViewController = screen
        self.window = window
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
        return true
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
    func applicationDidEnterBackground(_ application: UIApplication) { host.foreground(active:false) }
    func applicationWillEnterForeground(_ application: UIApplication) { host.foreground(active:true) }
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

final class Screen: UIViewController, AppleDisplay {
    private let model = Presentation()
    private lazy var playback = SystemPlayback { [weak self] item,seconds in
        self?.model.perform(item,seconds:seconds)
    }
    var ui: AppleScreen!
    private let movie = UIView()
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
        let child = UIHostingController(rootView: SnakeView(model: model, movie: movie))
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
    func diagnostic(_ text:String) { model.record(text) }
    func display(page: ApplePage) {
        model.hasSurface = !movie.isHidden
        model.problem = ""
        model.record(page.message)
        model.metrics.received(page)
        if page.watch && model.page?.watch != true { model.beneathWatch = model.page }
        if !page.watch { model.beneathWatch = nil }
        model.page = page
        playback.update(page)
        updateOrientation(page.watch && !page.playingShort && !page.activeKey.isEmpty)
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
    var beneathWatch: ApplePage?
    var returnToPortrait: (() -> Void)?
    @Published var problem = ""
    @Published var hasSurface = false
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
    "START_SHORTS":"Смотреть Shorts", "PIP_ENABLED":"Мини-плеер", "AUTOPLAY":"Автовоспроизведение"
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
        }.accessibilityLabel(Text(title))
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

private struct Timeline: SwiftUI.View {
    @ObservedObject var clock: PlaybackClock
    let duration: Double
    let compact: Bool
    var trackHeight: CGFloat = 22
    let seek: ((Double) -> Void)?
    @State private var drag: Double?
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
                .gesture(DragGesture(minimumDistance:0)
                    .onChanged { point in
                        if seek != nil { drag = duration * Double(min(1,max(0,point.location.x / width))) }
                    }.onEnded { _ in
                        if let selected = drag { seek?(selected) }
                        drag = nil
                    })
            }.frame(height:compact ? trackHeight : 44)
            if !compact { Text("−" + time(duration-value)) }
        }
        .font(.caption.monospacedDigit())
        .accessibilityElement(children:.ignore)
        .accessibilityLabel("Позиция видео")
        .accessibilityValue(Text(time(value) + " из " + time(duration)))
        .accessibilityAdjustableAction { direction in
            seek?(min(duration,max(0,value + (direction == .increment ? 10 : -10))))
        }
    }
}

private struct Dock: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let shortVideo: Bool
    let width: CGFloat
    @SwiftUI.Binding var expanded: Bool
    @Namespace private var layout
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var typeSize
    private var unit: CGFloat { min(460,max(360,width)) / 420 }
    private var compact: Bool { shortVideo && page.shortRoot && !expanded }
    private var tabs: [String] {
        if shortVideo && !page.shortRoot { return [] }
        return compact ? page.roots.filter { $0 == "SHORTS" || $0 == "SEARCH" } : page.roots
    }

    private func tab(_ key: String) -> some SwiftUI.View {
        let selected = page.root == key
        let folding = page.shortRoot && key == "SHORTS" && shortVideo
        let target = page.action("SELECT_ROOT", key)
        return Button {
            if folding { expanded.toggle() } else { model.perform(target) }
        } label: {
            VStack(spacing:2) {
                Image(systemName:symbols[key] ?? "square.grid.2x2")
                    .font(.system(size:compact ? 19 : 17, weight:.medium))
                if !compact && !typeSize.isAccessibilityCategory {
                    Text(labels[key] ?? key).font(.system(size:10, weight:.medium))
                        .lineLimit(1).minimumScaleFactor(0.8)
                }
            }.frame(maxWidth:.infinity).frame(height:46)
                .foregroundColor(selected ? .accentColor : .primary)
                .overlay(alignment:.bottom) {
                    if selected {
                        Capsule().fill(Color.accentColor).frame(width:18,height:2)
                            .matchedGeometryEffect(id:"selection", in:layout)
                    }
                }.contentShape(Capsule())
        }
        .disabled(target == nil && !folding)
        .accessibilityLabel(Text(folding ? (compact ? "Раскрыть навигацию" : "Свернуть навигацию") : labels[key] ?? key))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .buttonStyle(.plain)
        .matchedGeometryEffect(id:"tab-"+key,in:layout)
    }
    private var accessory: some SwiftUI.View {
        let card = page.current
        let channel = page.action("OPEN_CHANNEL",card?.channelKey ?? "")
        let name = [card?.author, card?.channelKey].compactMap { $0 }.first { !$0.isEmpty } ?? (page.loading ? "Загрузка…" : "Автор недоступен")
        let command = page.playingShort ? page.action("SEEK") : nil
        return VStack(spacing:0) {
            Button { model.perform(channel) } label: {
                HStack(spacing:7) {
                    Artwork(source:card?.avatarURL ?? "",avatar:true,fallback:name)
                        .frame(width:28*unit,height:28*unit).clipShape(Circle())
                    Text(name).font(.system(size:14*unit,weight:.semibold)).lineLimit(1)
                    Spacer(minLength:0)
                    if channel != nil { Image(systemName:"chevron.forward").font(.caption.bold()).foregroundColor(.secondary) }
                }.frame(height:30*unit).contentShape(Rectangle())
            }.disabled(channel == nil).buttonStyle(.plain)
                .accessibilityLabel(Text("Канал " + name))
            Timeline(clock:model.clock,duration:page.playingShort ? page.duration : 0,compact:true,trackHeight:15*unit,
                     seek:command.map { item in { value in model.perform(item,seconds:value) } })
        }
        .padding(.horizontal,compact ? 9 : 14)
        .frame(maxWidth:.infinity).frame(height:max(46,(compact ? 49 : 55)*unit))
        .matchedGeometryEffect(id:"accessory",in:layout)
    }
    var body: some SwiftUI.View {
        VStack(spacing:8) {
            if shortVideo && !compact { accessory }
            if !tabs.isEmpty {
                if compact {
                    HStack(spacing:8) {
                        tab("SHORTS").frame(width:46).padding(3)
                        accessory
                        if tabs.contains("SEARCH") { tab("SEARCH").frame(width:46).padding(3) }
                    }
                } else {
                    HStack(spacing:0) {
                        ForEach(tabs,id:\.self) { key in tab(key) }
                    }.padding(4)
                }
            }
        }
        .frame(maxWidth:560).padding(.horizontal,16)
        .animation(reduceMotion ? nil : .spring(response:0.38,dampingFraction:0.87),value:compact)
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
                Button { model.perform(play) } label: {
                    ZStack(alignment:.bottomTrailing) {
                        Artwork(source:row.imageURL)
                        if row.kind == "PLAYLIST" {
                            Label("Плейлист",systemImage:"rectangle.stack.fill").font(.caption.bold())
                                .padding(7).background(.black.opacity(0.75),in:Capsule()).foregroundColor(.white).padding(8)
                        }
                    }
                    .frame(width:width,height:width * (narrow ? 16.0/9.0 : 9.0/16.0))
                    .clipShape(RoundedRectangle(cornerRadius:narrow ? 14 : 0,style:.continuous))
                }.disabled(play == nil).buttonStyle(.plain).accessibilityLabel(Text(row.title.isEmpty ? "Воспроизвести" : row.title))
            }
            HStack(alignment:.top,spacing:10) {
                if !narrow && (!row.author.isEmpty || channel != nil) {
                    Button { model.perform(channel) } label: {
                        Artwork(source:row.avatarURL,avatar:true,fallback:row.author)
                            .frame(width:36,height:36).clipShape(Circle()).frame(width:44,height:44)
                    }.disabled(channel == nil).buttonStyle(.plain)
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
                ForEach(page.items.filter { $0.group == "SETTINGS" },id:\.action) { item in
                    Toggle(isOn:SwiftUI.Binding(get:{ item.checked },set:{ newValue in
                        if newValue != item.checked { model.perform(item) }
                    })) {
                        Label(labels[item.action] ?? item.action,
                              systemImage:item.action == "AUTOPLAY" ? "play.circle" : "pip")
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
    let panel: DetailPanel
    @ObservedObject var model: Presentation
    @Environment(\.dismiss) private var dismiss

    @ViewBuilder var body: some SwiftUI.View {
        if panel == .share, let source = model.page?.shareURL, let url = URL(string:source), url.scheme == "https" {
            ShareSheet(url:url)
        } else if #available(iOS 16.0, *) {
            reader.presentationDetents([.medium,.large]).presentationDragIndicator(.visible)
        } else {
            reader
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
                        case .comments:
                            comments(page)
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
                Artwork(source:comment.imageURL,avatar:true,fallback:comment.author)
                    .frame(width:34,height:34).clipShape(Circle())
                VStack(alignment:.leading,spacing:5) {
                    Text(comment.author).font(.subheadline.weight(.medium))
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
            Button(labels[more.action] ?? more.action) { model.perform(more) }.frame(minHeight:44)
        }
    }
}

private struct SnakeView: SwiftUI.View {
    @ObservedObject var model: Presentation
    let movie: UIView
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @State private var expanded = false
    @State private var fullscreen = false
    @State private var topicsOpen = false
    @State private var panel: DetailPanel?
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var bookmarks: [String:String] = [:]
    @State private var translation: CGFloat = 0
    @State private var edgeScope: String?
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var controlsHidden = false
    @GestureState private var touching = false
    @State private var pocket = CGPoint(x:1,y:1)
    @GestureState private var grab: CGPoint?
    @GestureState(resetTransaction:Transaction(animation:.easeOut(duration:0.18))) private var slide: CGFloat = 0
    @State private var departing: CGFloat = 0
    private var motion: Animation? { reduceMotion ? nil : .easeInOut(duration:0.28) }
    private var sign: CGFloat { direction == .rightToLeft ? -1 : 1 }

    var body: some SwiftUI.View {
        GeometryReader { proxy in
            if let page = model.page {
                let top = proxy.safeAreaInsets.top
                let bottom = proxy.safeAreaInsets.bottom
                let wide = page.watch && proxy.size.width > proxy.size.height && !page.playingShort
                let edge = wide ? max(proxy.safeAreaInsets.leading,proxy.safeAreaInsets.trailing) : 0
                let extent = CGSize(width:proxy.size.width + (wide ? proxy.safeAreaInsets.leading + proxy.safeAreaInsets.trailing : 0),
                                    height:proxy.size.height + top + bottom)
                layout(page,extent,top,4 + min(bottom,extent.height * 20 / 910),wide,edge)
                    .offset(x:wide ? -proxy.safeAreaInsets.leading : 0,y:-top)
                    .offset(x:page.modal ? 0 : sign * translation,y:page.modal && !(page.watch && page.canMinimize) ? translation : 0)
                    .simultaneousGesture(backDrag(page,extent,top), including: page.action("BACK") == nil ? .subviews : .all)
                    .onChange(of:page.scopeKey) { _ in
                        expanded = false
                        topicsOpen = false
                        panel = nil
                        fullscreen = false
                        translation = 0
                        edgeScope = nil
                        departing = 0
                        controlsHidden = false
                        typing = page.context == "SEARCH" && page.rows.isEmpty
                    }
                    .onChange(of:model.problem) { message in
                        if !message.isEmpty { withAnimation(motion) { translation = 0 } }
                    }
                    .onChange(of:page.commentsOpen) { open in
                        if open { panel = .comments }
                        else if panel == .comments { panel = nil }
                    }
                    .onChange(of:page.activeKey) { _ in
                        if panel == .details || panel == .share { panel = nil }
                        departing = 0
                        controlsHidden = false
                    }
                    .onChange(of:page.pendingKey) { id in
                        if id.isEmpty { departing = 0 }
                    }
                    .onChange(of:page.message) { _ in departing = 0 }
                    .onChange(of:model.hasSurface) { active in
                        if !active { fullscreen = false }
                    }
                    .task(id:departing) {
                        guard departing != 0 else { return }
                        do { try await Task.sleep(nanoseconds:450_000_000) } catch { return }
                        if model.page?.pendingKey.isEmpty == true { departing = 0 }
                    }
                    .onAppear { draft = page.query }
            } else {
                VStack(spacing:15) {
                    if model.problem.isEmpty { ProgressView() } else { Text(model.problem) }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            }
        }
        .sheet(item:$panel,onDismiss:{
            if let close = model.page?.action("CLOSE_COMMENTS") { model.perform(close) }
        }) { item in
            ReaderSheet(panel:item,model:model)
        }
    }

    private func layout(_ page: ApplePage, _ size: CGSize, _ top: CGFloat, _ bottom: CGFloat, _ wide: Bool, _ edge: CGFloat) -> some SwiftUI.View {
        let shown = model.hasSurface
        let short = page.context == "SHORTS" || page.context == "SHORT_VIEW"
        let clip = short && shown && (page.playingShort || !page.pendingKey.isEmpty)
        let full = (fullscreen || wide) && shown && !short
        let mini = shown && !page.watch && !clip && !full
        let canHide = shown && !mini && page.action("PAUSE") != nil && !page.buffering && !voiceOver
        let visible = !canHide || !controlsHidden
        let dock: CGFloat = short && expanded && page.shortRoot ? 128 : 64
        let ratio = model.videoAspect
        let maxWidth = min(244,max(1,size.width-24))
        let maxHeight = min(284,max(1,size.height-top-bottom-dock-24))
        let miniWidth = min(maxWidth,maxHeight*ratio)
        let underneath = page.watch ? model.beneathWatch : (short ? nil : page)
        let progress: CGFloat = page.watch && page.canMinimize && !full && !reduceMotion
            ? min(1,translation/max(180,size.height*0.42)) : 0
        let fraction: CGFloat = mini ? 1 : progress
        let regularHeight = min(size.height-top,size.width*9/16)
        let width = size.width + fraction*(miniWidth-size.width)
        let height: CGFloat = !shown ? 0 : clip || full ? size.height
            : regularHeight + fraction*(miniWidth/ratio-regularHeight)
        let underDock = underneath?.roots.isEmpty == false && !typing
        let travel = CGSize(width:max(0,size.width-miniWidth-24),
                            height:max(0,size.height-miniWidth/ratio-top-bottom-(underDock ? 64 : 0)-24))
        let origin = CGPoint(x:12+pocket.x*travel.width,y:top+12+pocket.y*travel.height)
        let playerTop: CGFloat = clip || full ? 0 : top+fraction*(origin.y-top)
        let watchSpace = shown ? top+regularHeight : top
        return ZStack(alignment:.topLeading) {
            if let base = underneath {
                browsing(base,size,top,bottom)
                    .allowsHitTesting(!page.watch && !full)
                    .accessibilityHidden(page.watch || full)
            }
            if page.watch && !full {
                VStack(spacing:0) {
                    Color.clear.frame(height:watchSpace)
                    if !shown { navigation(page).frame(height:50) }
                    status(page)
                    feed(page,size.width,top:top,bottom:bottom)
                }
                .frame(width:size.width,height:size.height)
                .background(Color(uiColor:.systemBackground))
                .offset(y:progress*size.height)
                .opacity(1-progress)
                .allowsHitTesting(progress == 0)
            }
            // Move the same movie view in every mode. Only its bounds change.
            viewport(page,width,height,clip)
                .gesture(moveMini(travel),including:mini ? .gesture : .subviews)
                .onTapGesture {
                    if mini { model.perform(page.action("EXPAND")) }
                    else if canHide { withAnimation(motion) { controlsHidden.toggle() } }
                }
                .overlay(alignment:.bottomTrailing) {
                    if clip && !page.shareURL.isEmpty && slide == 0 && departing == 0 {
                        shortActions(page).padding(.bottom,bottom+dock+16).padding(.trailing,12)
                    }
                }
                .overlay {
                    if shown && visible && progress == 0 && slide == 0 && departing == 0 {
                        movieControls(page,short:clip,mini:mini,wide:wide)
                            .padding(.horizontal,edge)
                            .padding(.top,clip ? top+46 : full ? top : 0)
                            .padding(.bottom,clip ? dock+bottom : full ? bottom : 0)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius:15*fraction,style:.continuous))
                .shadow(color:.black.opacity(mini ? 0.3 : 0),radius:9,y:4)
                .offset(x:origin.x*fraction,y:playerTop)
                .animation(motion,value:mini)
                .allowsHitTesting(shown)
                .zIndex(mini ? 1 : 0)

            if short {
                edgeBlur(top:top+82,bottom:bottom+dock+20)
                VStack(spacing:0) {
                    shortHeader(page)
                    status(page)
                    Spacer(minLength:0)
                    if !clip {
                        if page.loading || page.buffering { ProgressView().tint(.white) }
                        else { footer(page) }
                        Spacer(minLength:0)
                    }
                    Dock(page:page,model:model,shortVideo:true,width:size.width,expanded:$expanded)
                }
                .padding(.top,top).padding(.bottom,bottom)
                .frame(width:size.width,height:size.height)
                .shadow(color:.black.opacity(0.65),radius:2,y:1)
            }
        }
        .frame(width:size.width,height:size.height,alignment:.topLeading)
        .background((short || full) ? Color.black : Color(uiColor:.systemBackground))
        .environment(\.colorScheme,(short || full) ? .dark : colorScheme)
        .animation(motion,value:expanded)
        .onChange(of:canHide) { if !$0 { controlsHidden = false } }
        .task(id:canHide && visible && !touching && slide == 0 && !expanded ? page.activeKey : "") {
            guard canHide, visible, !touching, slide == 0, !expanded, !page.activeKey.isEmpty else { return }
            do { try await Task.sleep(nanoseconds:4_000_000_000) } catch { return }
            withAnimation(motion) { controlsHidden = true }
        }
    }

    @ViewBuilder private func status(_ page: ApplePage) -> some SwiftUI.View {
        if !model.hasSurface && !page.playerItems.isEmpty {
            HStack {
                ForEach(page.playerItems,id:\.action) { item in mediaButton(item,compact:true) }
            }.frame(minHeight:44)
        }
        if !model.problem.isEmpty || !page.message.isEmpty {
            Text(model.problem.isEmpty ? page.message : model.problem)
                .font(.footnote).foregroundColor(page.shorts ? .white : .red)
                .lineLimit(2).padding(.horizontal,12).accessibilityLabel("Ошибка")
        }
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
                if inset {
                    Dock(page:page,model:model,shortVideo:false,width:size.width,expanded:$expanded)
                }
            }.padding(.top,top).padding(.bottom,bottom)
        }.frame(width:size.width,height:size.height)
    }

    private func edgeBlur(top: CGFloat, bottom: CGFloat) -> some SwiftUI.View {
        VStack(spacing:0) {
            Rectangle().fill(.ultraThinMaterial).frame(height:top)
                .mask(LinearGradient(colors:[.black,.black,.clear],startPoint:.top,endPoint:.bottom))
            Spacer(minLength:0)
            Rectangle().fill(.ultraThinMaterial).frame(height:bottom)
                .mask(LinearGradient(colors:[.clear,.black,.black],startPoint:.top,endPoint:.bottom))
        }.allowsHitTesting(false).accessibilityHidden(true)
    }

    private func moveMini(_ travel: CGSize) -> some Gesture {
        DragGesture(minimumDistance:5,coordinateSpace:.global)
            .updating($grab) { _, start, transaction in
                transaction.disablesAnimations = true
                if start == nil { start = pocket }
            }
            .onChanged { gesture in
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
    }

    private func viewport(_ page: ApplePage, _ width: CGFloat, _ height: CGFloat, _ short: Bool) -> some SwiftUI.View {
        let offset = short && !reduceMotion ? (departing == 0 ? slide : departing) : 0
        return ZStack {
            MovieSlot(movie:movie)
                .allowsHitTesting(false).accessibilityHidden(true)
                .frame(width:width,height:height)
                .offset(y:offset)
            if offset != 0 {
                adjacentCover(page,forward:offset < 0)
                    .frame(width:width,height:height)
                    .offset(y:offset + (offset < 0 ? height : -height))
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .frame(width:width,height:height)
        .background(Color.black).clipped().contentShape(Rectangle())
        .gesture(shortDrag(page,height:height),including:short ? .gesture : .subviews)
    }

    @ViewBuilder private func adjacentCover(_ page: ApplePage, forward: Bool) -> some SwiftUI.View {
        if let current = page.rows.firstIndex(where:{ $0.key == page.activeKey }),
           page.rows.indices.contains(current + (forward ? 1 : -1)) {
            Artwork(source:page.rows[current + (forward ? 1 : -1)].imageURL)
        } else {
            Color.black.overlay(ProgressView().tint(.white))
        }
    }

    @Environment(\.colorScheme) private var colorScheme

    private func backDrag(_ page: ApplePage, _ size: CGSize, _ top: CGFloat) -> some Gesture {
        DragGesture(minimumDistance:12)
            .onChanged { g in
                guard page.action("BACK") != nil, !page.atRoot, !fullscreen, !typing, size.width < size.height else { return }
                let source = sign > 0 ? g.startLocation.x : size.width-g.startLocation.x
                let delta = page.modal ? g.translation.height : sign * g.translation.width
                let cross = page.modal ? g.translation.width : g.translation.height
                let limit = top + (page.watch && page.canMinimize ? max(120,size.width * 9 / 16 - 52) : 46)
                guard (page.modal ? g.startLocation.y < limit : source < 20),
                      delta > abs(cross), edgeScope == nil || edgeScope == page.scopeKey else { return }
                edgeScope = page.scopeKey
                translation = reduceMotion ? 0 : max(0,delta)
            }.onEnded { g in
                let predicted = page.modal ? g.predictedEndTranslation.height : sign * g.predictedEndTranslation.width
                let distance = page.modal ? g.translation.height : sign * g.translation.width
                let commit = edgeScope == page.scopeKey && distance > 36 &&
                    predicted > (page.watch && page.canMinimize ? 100 : (page.modal ? size.height : size.width) * 0.34)
                edgeScope = nil
                if commit && page.watch && page.canMinimize {
                    withAnimation(motion) { translation = size.height }
                    model.perform(page.action("BACK"))
                } else {
                    withAnimation(motion) { translation = 0 }
                    if commit { model.perform(page.action("BACK")) }
                }
            }
    }

    private func shortDrag(_ page: ApplePage, height: CGFloat) -> some Gesture {
        DragGesture(minimumDistance:9,coordinateSpace:.global)
            .updating($slide) { g, value, transaction in
                let dy = g.translation.height
                guard departing == 0, page.playingShort, page.pendingKey.isEmpty,
                      abs(dy) > abs(g.translation.width) * 1.25 else { return }
                transaction.animation = nil
                let available = page.action(dy < 0 ? "NEXT" : "PREVIOUS") != nil
                let distance = min(abs(dy),height)
                value = (dy < 0 ? -1 : 1) * (available ? distance : min(30,distance * 0.12))
            }
            .onEnded { g in
                let dy = g.translation.height
                let projected = g.predictedEndTranslation.height
                guard departing == 0, page.playingShort, page.pendingKey.isEmpty,
                      abs(dy) > abs(g.translation.width) * 1.25, abs(dy) > 22,
                      abs(dy) > height * 0.22 || (projected*dy > 0 && abs(projected) > height * 0.35),
                      let command = page.action(dy < 0 ? "NEXT" : "PREVIOUS") else { return }
                if !reduceMotion {
                    withAnimation(.easeOut(duration:0.20)) { departing = dy < 0 ? -height : height }
                }
                model.perform(command)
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
            if page.action("STOP") == nil, let back = page.action("BACK") {
                Glyph(name:page.modal ? "chevron.down" : "chevron.backward",title:"Назад") { model.perform(back) }
            }
            Text("Shorts").font(.title3.bold())
            Spacer()
            if page.buffering { ProgressView().tint(.white) }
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
        }.buttonStyle(.plain).accessibilityLabel(Text(labels[item.action] ?? item.action))
    }

    // All actions use the current CONTROL snapshot. The presentation never talks to WebKit.
    private func movieControls(_ page: ApplePage, short: Bool, mini: Bool, wide: Bool) -> some SwiftUI.View {
        let center = ["RESUME","PAUSE","RETRY_PLAYBACK"].compactMap { page.action($0) }
        let corner = page.playerItems.filter { !["STOP","PREVIOUS","NEXT","RESUME","PAUSE","RETRY_PLAYBACK"].contains($0.action) }
        return ZStack {
            VStack(spacing:0) {
                HStack(spacing:6) {
                    if page.watch && !mini, let back = page.action("BACK") {
                        Glyph(name:"chevron.down",title:page.canMinimize ? "Свернуть в мини-плеер" : "Назад") {
                            fullscreen = false
                            model.perform(back)
                        }
                    } else if !page.shortRoot, let close = page.action("STOP") {
                        mediaButton(close,compact:true)
                    }
                    Spacer(minLength:0)
                    ForEach(corner,id:\.action) { item in
                        mediaButton(item,compact:true)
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
                }
                Spacer(minLength:0)
                if !short && page.duration > 0 {
                    if mini {
                        Timeline(clock:model.clock,duration:page.duration,compact:true,
                                 seek:page.action("SEEK").map { item in { t in model.perform(item,seconds:t) } })
                    } else {
                        timeline(page).padding(.horizontal,6)
                    }
                }
            }
            .padding(mini ? 7 : 10)
            HStack(spacing:mini ? 12 : 26) {
                if let previous = page.action("PREVIOUS") { mediaButton(previous,compact:true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false) }
                ForEach(center,id:\.action) { item in mediaButton(item,compact:mini) }
                if let next = page.action("NEXT") { mediaButton(next,compact:true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false) }
            }
        }
        .foregroundColor(.white).shadow(color:.black.opacity(0.78),radius:3,y:1)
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
            if typing {
                Button("Готово") { typing = false }.font(.subheadline)
            }
        }.frame(minHeight:48).padding(.horizontal,15).padding(.horizontal,16).padding(.vertical,9)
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
                                    Button(section.title) { model.perform(choice) }
                                        .buttonStyle(.plain).font(.subheadline.weight(.medium))
                                        .padding(.horizontal,14).frame(height:44)
                                        .background(section.selected ? Color.accentColor.opacity(0.16) : Color.secondary.opacity(0.09),in:Capsule())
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
                        }.buttonStyle(.borderedProminent).padding()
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
                }.buttonStyle(.plain).accessibilityHint("Показать описание")
                HStack(spacing:10) {
                    let channel = page.action("OPEN_CHANNEL",card.channelKey)
                    Button { model.perform(channel) } label: {
                        HStack(spacing:9) {
                            Artwork(source:card.avatarURL,avatar:true,fallback:card.author)
                                .frame(width:36,height:36).clipShape(Circle())
                            Text(card.author).font(.subheadline.bold()).lineLimit(1)
                        }.frame(minHeight:44).contentShape(Rectangle())
                    }.buttonStyle(.plain).disabled(channel == nil)
                    Spacer(minLength:0)
                    if !page.shareURL.isEmpty {
                        Button { panel = .share } label: {
                            Label("Поделиться",systemImage:"square.and.arrow.up")
                                .font(.subheadline.weight(.medium)).padding(.horizontal,13)
                                .frame(height:38).background(Color.secondary.opacity(0.12),in:Capsule())
                        }.buttonStyle(.plain)
                    }
                }
            }
            if let open = page.action("OPEN_COMMENTS") {
                Button { model.perform(open) } label: {
                    HStack {
                        Text("Комментарии").font(.subheadline.bold())
                        Text(page.commentCount).font(.subheadline).foregroundColor(.secondary)
                        Spacer()
                        Image(systemName:"chevron.up.chevron.down").font(.caption)
                    }.frame(minHeight:48).padding(.horizontal,14)
                        .background(Color.secondary.opacity(0.11),in:RoundedRectangle(cornerRadius:15))
                }.buttonStyle(.plain)
            }
            if !page.rows.isEmpty { Text("По теме видео").font(.headline).padding(.top,4) }
        }.padding(.horizontal,16).padding(.vertical,12)
    }

    private func homeToolbar(_ page: ApplePage) -> some SwiftUI.View {
        HStack(spacing:10) {
            if !page.sections.isEmpty {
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
                    }
                } else {
                    Button { withAnimation(motion) { topicsOpen = true } } label: {
                        Label(page.sections.first(where: { $0.selected })?.title ?? "Разделы",systemImage:"line.3.horizontal.decrease")
                            .font(.subheadline.weight(.medium)).lineLimit(1)
                            .frame(minHeight:46).padding(.horizontal,16)
                    }
                }
            }
            Spacer(minLength:0)
            Glyph(name:topicsOpen ? "xmark" : "bell",title:topicsOpen ? "Свернуть разделы" : "Уведомления") {
                if topicsOpen { withAnimation(motion) { topicsOpen = false } }
                else { panel = .notices }
            }.padding(1)
        }.buttonStyle(.plain).padding(.horizontal,16).padding(.top,6)
    }

    private func shortActions(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:12) {
            if let open = page.action("OPEN_COMMENTS") {
                VStack(spacing:0) {
                    Glyph(name:"bubble.right",title:"Комментарии") { model.perform(open) }
                    if !page.commentCount.isEmpty { Text(page.commentCount).font(.caption2.bold()) }
                }
            }
            if !page.shareURL.isEmpty {
                Glyph(name:"square.and.arrow.up",title:"Поделиться") { panel = .share }
            }
        }
        .buttonStyle(.plain).foregroundColor(.white).padding(3)
    }

    private func footer(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:12) {
            if page.loading { ProgressView() }
            if !page.loading && page.rows.isEmpty && !page.watch && page.message.isEmpty && page.context != "SEARCH" {
                Text("Пока нет видео").font(.headline).foregroundColor(.secondary)
            }
            if page.context == "SEARCH" && !page.query.isEmpty && page.rows.isEmpty && !page.loading {
                Text("По запросу «" + page.query + "» ничего не найдено").foregroundColor(.secondary)
            }
            ForEach(page.items.filter { ["LOAD_MORE","RETRY","REFRESH"].contains($0.action) },id:\.action) { item in
                Button(labels[item.action] ?? item.action) { model.perform(item) }.frame(minHeight:44)
            }
        }.frame(maxWidth:.infinity).padding()
    }
}
