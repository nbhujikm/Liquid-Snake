import UIKit
import WebKit
import SwiftUI
import LiquidSnakeCore

@main
final class Delegate: UIResponder, UIApplicationDelegate, AppleServices {
    var window: UIWindow?
    private let guest = WKWebsiteDataStore.nonPersistent()
    private lazy var movie = Movie(dataStore: guest)
    private let screen = Screen()
    private lazy var host = AppleHost(services:self, surface:movie, mount:movie, display:screen)
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey:Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        movie.host = host
        screen.ui = host.screen
        window.rootViewController = screen
        self.window = window
        window.makeKeyAndVisible()
        host.start()
        return true
    }
    func applicationDidEnterBackground(_ application: UIApplication) { host.foreground(active:false) }
    func applicationWillEnterForeground(_ application: UIApplication) { host.foreground(active:true) }
    func applicationWillTerminate(_ application: UIApplication) { host.close() }
    private var tasks = [Int32:Task<Void,Never>]()
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration:config,delegate:RedirectGuard(),delegateQueue:nil)
    }()
    func read(key: String) -> String? { UserDefaults.standard.string(forKey:key) }
    func save(key: String, value: String) { UserDefaults.standard.set(value,forKey:key) }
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
                if body == nil && endpoint.absoluteString == "https://www.youtube.com/" {
                    for cookie in GuestPolicy.initialCookies(http) {
                        try Task.checkCancellation()
                        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                            jar.setCookie(cookie) { continuation.resume() }
                        }
                    }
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
    var ui: AppleScreen!
    private let movie = UIView()
    private var visibility: NSKeyValueObservation?

    override func viewDidLoad() {
        super.viewDidLoad()
        movie.isHidden = true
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
    func display(page: ApplePage) {
        model.hasSurface = !movie.isHidden
        model.problem = ""
        model.metrics.received(page)
        model.page = page
    }
    func progress(seconds: Double) { model.clock.seconds = seconds }
    func report(message: String) { model.problem = message }
}

private final class PlaybackClock: ObservableObject {
    @Published var seconds = 0.0
}

private final class Presentation: ObservableObject {
    @Published var page: ApplePage?
    @Published var problem = ""
    @Published var hasSurface = false
    let clock = PlaybackClock()
    let metrics = FeedMetrics()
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
        items.filter { $0.group == "PLAYER" && $0.action != "SEEK" }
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

private struct Plate: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) var solid
    func body(content: Content) -> some SwiftUI.View {
        if solid {
            content.background(Color(uiColor:.secondarySystemBackground),in:Capsule())
        } else {
#if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                content.glassEffect(.regular, in: Capsule())
            } else {
                material(content)
            }
#else
            material(content)
#endif
        }
    }

    private func material(_ content: Content) -> some SwiftUI.View {
        content.background {
            Capsule().fill(.regularMaterial)
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.35), lineWidth:0.7))
        }.shadow(color:.black.opacity(0.12),radius:12,y:4)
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
            }.frame(height:compact ? 22 : 44)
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
    @SwiftUI.Binding var expanded: Bool
    @Namespace private var layout
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var typeSize
    private var compact: Bool { shortVideo && page.shortRoot && !expanded }
    private var tabs: [String] { compact ? page.roots.filter { $0 == "SHORTS" || $0 == "SEARCH" } : page.roots }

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
                .background {
                    if selected {
                        Capsule().fill(Color.accentColor.opacity(0.15))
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
        let name = [card?.author, card?.channelKey].compactMap { $0 }.first { !$0.isEmpty } ?? "Автор недоступен"
        let command = page.action("SEEK")
        return VStack(spacing:0) {
            Button { model.perform(channel) } label: {
                HStack(spacing:7) {
                    Artwork(source:card?.avatarURL ?? "",avatar:true,fallback:name)
                        .frame(width:28,height:28).clipShape(Circle())
                    Text(name).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Spacer(minLength:0)
                    if channel != nil { Image(systemName:"chevron.forward").font(.caption.bold()).foregroundColor(.secondary) }
                }.frame(minHeight:44).contentShape(Rectangle())
            }.disabled(channel == nil).buttonStyle(.plain)
                .accessibilityLabel(Text("Канал " + name))
            Timeline(clock:model.clock,duration:page.duration,compact:true,
                     seek:command.map { item in { value in model.perform(item,seconds:value) } })
        }
        .padding(.horizontal,12).frame(maxWidth:.infinity).modifier(Plate())
        .matchedGeometryEffect(id:"accessory",in:layout)
    }
    var body: some SwiftUI.View {
        VStack(spacing:8) {
            if shortVideo && !compact { accessory }
            if !tabs.isEmpty {
                if compact {
                    HStack(spacing:8) {
                        tab("SHORTS").frame(width:46).padding(3).modifier(Plate())
                        accessory
                        if tabs.contains("SEARCH") { tab("SEARCH").frame(width:46).padding(3).modifier(Plate()) }
                    }
                } else {
                    HStack(spacing:0) {
                        ForEach(tabs,id:\.self) { key in tab(key) }
                    }.padding(4).modifier(Plate())
                }
            }
        }
        .frame(maxWidth:560).padding(.horizontal,16).padding(.bottom,4)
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
    var body: some SwiftUI.View {
        List {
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
        }.listStyle(.insetGrouped).padding(.bottom,66)
    }
}

private struct ScrollMarker: PreferenceKey {
    static var defaultValue: [String:CGFloat] = [:]
    static func reduce(value: inout [String:CGFloat], nextValue: () -> [String:CGFloat]) {
        value.merge(nextValue(),uniquingKeysWith:{_,v in v})
    }
}

private struct SnakeView: SwiftUI.View {
    @ObservedObject var model: Presentation
    let movie: UIView
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @State private var expanded = false
    @State private var fullscreen = false
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var bookmarks: [String:String] = [:]
    @State private var translation: CGFloat = 0
    @State private var edgeScope: String?
    private var motion: Animation? { reduceMotion ? nil : .easeInOut(duration:0.28) }
    private var sign: CGFloat { direction == .rightToLeft ? -1 : 1 }

    var body: some SwiftUI.View {
        GeometryReader { proxy in
            if let page = model.page {
                layout(page, proxy.size)
                    .offset(x:page.modal ? 0 : sign * translation,y:page.modal ? translation : 0)
                    .simultaneousGesture(backDrag(page,proxy.size), including: page.action("BACK") == nil ? .subviews : .all)
                    .onChange(of:page.scopeKey) { _ in
                        expanded = false
                        fullscreen = false
                        translation = 0
                        edgeScope = nil
                        typing = page.context == "SEARCH" && page.rows.isEmpty
                    }
                    .onChange(of:model.hasSurface) { active in
                        if !active { fullscreen = false }
                    }
                    .onAppear { draft = page.query }
            } else {
                VStack(spacing:15) {
                    if model.problem.isEmpty { ProgressView() } else { Text(model.problem) }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            }
        }
    }

    private func layout(_ page: ApplePage, _ size: CGSize) -> some SwiftUI.View {
        let shown = model.hasSurface
        let short = shown && page.shorts && (page.playingShort || !page.pendingKey.isEmpty)
        let full = fullscreen && shown && !short
        let mini = shown && !page.watch && !short && !full
        let dark = short || full
        let inset = !page.roots.isEmpty && !typing && !full
        let transportHeight: CGFloat = mini ? 0 : 54
        let spare = max(200,size.height - (expanded && short ? 248 : short ? 184 : 180))
        let height: CGFloat = !shown ? 0 : mini ? 200 : full ? max(200,size.height-108)
            : short ? spare : min(spare,max(200,size.width * 9 / 16))
        return VStack(spacing:0) {
            if !full {
                if short { shortHeader(page) }
                else if page.watch || page.action("BACK") != nil { navigation(page) }
            }
            HStack(spacing:0) {
                MovieSlot(movie:movie)
                    .frame(width:mini ? 200 : size.width,height:height)
                    .background(Color.black)
                    .clipShape(RoundedRectangle(cornerRadius:mini ? 15 : 0,style:.continuous))
                    .accessibilityHidden(!shown)
                if mini {
                    miniControls(page).frame(maxWidth:.infinity)
                }
            }
            .frame(width:size.width,height:height)
            .animation(motion,value:mini)
            if shown && !mini {
                if !short && page.duration > 0 { timeline(page).padding(.horizontal,18) }
                transport(page,short:short).frame(height:transportHeight)
            } else if !shown && !page.playerItems.isEmpty {
                transport(page,short:false).frame(minHeight:44)
            }
            if !model.problem.isEmpty || !page.message.isEmpty {
                Text(model.problem.isEmpty ? page.message : model.problem)
                    .font(.footnote).foregroundColor(dark ? .white : .red).lineLimit(2)
                    .padding(.horizontal,12).accessibilityLabel("Ошибка")
            }
            if short {
                Spacer(minLength:0)
                Dock(page:page,model:model,shortVideo:true,expanded:$expanded)
            } else if !full {
                ZStack(alignment:.bottom) {
                    content(page,size.width)
                    if inset { Dock(page:page,model:model,shortVideo:false,expanded:$expanded) }
                }.frame(maxWidth:.infinity,maxHeight:.infinity).clipped()
            }
        }
        .frame(width:size.width,height:size.height,alignment:.top)
        .background((dark ? Color.black : Color(uiColor:.systemBackground)).ignoresSafeArea())
        .environment(\.colorScheme,dark ? .dark : colorScheme)
        .animation(motion,value:expanded)
        .simultaneousGesture(shortDrag(page,enabled:short,height:height), including: short ? .all : .subviews)
    }
    @Environment(\.colorScheme) private var colorScheme

    private func backDrag(_ page: ApplePage, _ size: CGSize) -> some Gesture {
        DragGesture(minimumDistance:12)
            .onChanged { g in
                guard page.action("BACK") != nil, !page.atRoot, !fullscreen, !typing else { return }
                let source = sign > 0 ? g.startLocation.x : size.width-g.startLocation.x
                let delta = page.modal ? g.translation.height : sign * g.translation.width
                let cross = page.modal ? g.translation.width : g.translation.height
                guard (page.modal ? g.startLocation.y < 46 : source < 20),
                      delta > abs(cross), edgeScope == nil || edgeScope == page.scopeKey else { return }
                edgeScope = page.scopeKey
                translation = reduceMotion ? 0 : max(0,delta)
            }.onEnded { g in
                let predicted = page.modal ? g.predictedEndTranslation.height : sign * g.predictedEndTranslation.width
                let distance = page.modal ? g.translation.height : sign * g.translation.width
                let commit = edgeScope == page.scopeKey && distance > 36 &&
                    predicted > (page.modal ? size.height : size.width) * 0.34
                edgeScope = nil
                withAnimation(motion) { translation = 0 }
                if commit { model.perform(page.action("BACK")) }
            }
    }

    private func shortDrag(_ page: ApplePage, enabled: Bool, height: CGFloat) -> some Gesture {
        DragGesture(minimumDistance:32).onEnded { g in
            guard enabled, g.startLocation.y > 48, g.startLocation.y < height + 44,
                  g.startLocation.x > 24, abs(g.translation.height) > max(64,abs(g.translation.width)*1.4) else { return }
            model.perform(page.action(g.translation.height < 0 ? "NEXT" : "PREVIOUS"))
        }
    }

    private func navigation(_ page: ApplePage) -> some SwiftUI.View {
        HStack {
            if let back = page.action("BACK") {
                Glyph(name:page.modal ? "chevron.down" : "chevron.backward",title:"Назад") {
                    model.perform(back)
                }.modifier(Plate())
            }
            Text(page.watch ? "Просмотр" : page.channelName).font(.headline).lineLimit(1)
            Spacer()
            if page.buffering || page.loading { ProgressView().padding(.horizontal) }
        }.padding(.horizontal,12).padding(.vertical,3)
    }
    private func shortHeader(_ page: ApplePage) -> some SwiftUI.View {
        HStack {
            if let back = page.action("BACK") {
                Glyph(name:page.modal ? "chevron.down" : "chevron.backward",title:"Назад") { model.perform(back) }
            }
            Text("Shorts").font(.title3.bold())
            Spacer()
            if page.buffering { ProgressView().tint(.white) }
            if let refresh = page.action("REFRESH") {
                Glyph(name:"arrow.clockwise",title:"Обновить") { model.perform(refresh) }
            }
        }.padding(.horizontal,16).frame(height:46)
    }
    private func timeline(_ page: ApplePage) -> some SwiftUI.View {
        Timeline(clock:model.clock,duration:page.duration,compact:false,
                 seek:page.action("SEEK").map { command in { value in model.perform(command,seconds:value) } })
    }
    private func mediaButton(_ item: AppleItem) -> some SwiftUI.View {
        let primary = ["PAUSE","RESUME"].contains(item.action)
        return Button { model.perform(item) } label: {
            Image(systemName:symbols[item.action] ?? "play.circle").font(.system(size:primary ? 24 : 17,weight:.semibold))
                .frame(width:44,height:44)
                .background(Circle().fill(Color.primary.opacity(primary ? 0.10 : 0)))
                .contentShape(Circle())
        }.buttonStyle(.plain).accessibilityLabel(Text(labels[item.action] ?? item.action))
    }
    private func transport(_ page: ApplePage, short: Bool) -> some SwiftUI.View {
        let order = ["RESTORE","PREVIOUS","RESUME","PAUSE","NEXT","RETRY_PLAYBACK","EXPAND","STOP"]
        let controls = page.playerItems.sorted {
            (order.firstIndex(of:$0.action) ?? 10) < (order.firstIndex(of:$1.action) ?? 10)
        }
        return HStack(spacing:4) {
            ForEach(controls,id:\.action) { item in mediaButton(item) }
            if !short && model.hasSurface {
                Glyph(name:fullscreen ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                      title:fullscreen ? "Свернуть" : "На весь экран") {
                    withAnimation(motion) { fullscreen.toggle() }
                }
            }
        }.padding(.horizontal,9).modifier(Plate()).buttonStyle(.plain)
    }
    private func miniControls(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:2) {
            LazyVGrid(columns:[GridItem(.adaptive(minimum:44),spacing:0)],spacing:0) {
                ForEach(page.playerItems,id:\.action) { item in mediaButton(item) }
            }
            if page.duration > 0 {
                Timeline(clock:model.clock,duration:page.duration,compact:true,
                         seek:page.action("SEEK").map { command in { value in model.perform(command,seconds:value) } })
            }
        }.padding(.horizontal,8)
    }

    @ViewBuilder private func content(_ page: ApplePage, _ width: CGFloat) -> some SwiftUI.View {
        if page.context == "SETTINGS" {
            VStack(alignment:.leading,spacing:0) {
                Text("Настройки").font(.largeTitle.bold()).padding(.horizontal,20).padding(.top,12)
                Preferences(page:page,model:model)
            }.background(Color(uiColor:.systemGroupedBackground))
        } else {
            VStack(spacing:0) {
                if let submit = page.action("QUERY") {
                    searchField(submit)
                }
                feed(page,width)
            }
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
        }.frame(minHeight:48).padding(.horizontal,15).modifier(Plate()).padding(.horizontal,16).padding(.vertical,9)
    }

    private func feed(_ page: ApplePage, _ width: CGFloat) -> some SwiftUI.View {
        let blocks: [FeedBlock] = page.channelClips ? [] : FeedBlock.make(page.rows)
        let key = page.scopeKey
        let queryKey = page.context == "SEARCH" ? page.query : ""
        let scrollKey = key + ":" + queryKey
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment:.leading,spacing:0) {
                    if page.watch { watchDetails(page) }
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
                    if !page.sections.isEmpty {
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
                    Color.clear.frame(height:page.roots.isEmpty ? 12 : 84)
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
        VStack(alignment:.leading,spacing:10) {
            if let card = page.current {
                Text(card.title).font(.title3.bold()).fixedSize(horizontal:false,vertical:true)
                if !card.subtitle.isEmpty { Text(card.subtitle).font(.caption).foregroundColor(.secondary) }
                Divider()
                let channel = page.action("OPEN_CHANNEL",card.channelKey)
                Button { model.perform(channel) } label: {
                    HStack {
                        Artwork(source:card.avatarURL,avatar:true,fallback:card.author)
                            .frame(width:38,height:38).clipShape(Circle())
                        Text(card.author).font(.subheadline.bold())
                        Spacer()
                        if channel != nil { Image(systemName:"chevron.forward").font(.caption) }
                    }.frame(minHeight:44).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(channel == nil)
            }
            if let comments = page.action("OPEN_COMMENTS") ?? page.action("CLOSE_COMMENTS") {
                Divider()
                Button { model.perform(comments) } label: {
                    HStack {
                        Text("Комментарии").font(.headline)
                        Text(page.commentCount).font(.subheadline).foregroundColor(.secondary)
                        Spacer()
                        Image(systemName:comments.action == "OPEN_COMMENTS" ? "chevron.down" : "chevron.up")
                    }.frame(minHeight:44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
            ForEach(page.comments.indices,id:\.self) { index in
                let comment = page.comments[index]
                VStack(alignment:.leading,spacing:4) {
                    Text(comment.author).font(.caption.bold())
                    Text(comment.bodyText.isEmpty ? comment.title : comment.bodyText).font(.subheadline)
                }.padding(.vertical,3)
            }
            if let more = page.action("MORE_COMMENTS") ?? page.action("RETRY_COMMENTS") {
                Button(labels[more.action] ?? more.action) { model.perform(more) }.frame(minHeight:44)
            }
            Divider()
            if !page.rows.isEmpty { Text("По теме видео").font(.headline) }
        }.padding(.horizontal,18).padding(.vertical,12)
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
