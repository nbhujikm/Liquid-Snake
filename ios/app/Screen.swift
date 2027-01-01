import UIKit
import SwiftUI
import AVKit
import os
import Combine
import LiquidSnakeCore

final class Screen: UIViewController, AppleDisplay, AppleLogDisplay, AppleSeekDisplay {
    private let model = Presentation()
    func setupEmulator(active:Bool,action:@escaping () -> Void) {
        model.emulating = active
        model.emulatorAction = action
    }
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
        let child = UIHostingController(rootView: MainUI(model:model,movie:movie,preview:preview,panelDriver:panelDriver)
            .environment(\.interfaceDemo,model.emulating))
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
        if ui != nil { ui.detach(container: movie) }
    }
    func seekFrames(_ id:String,_ seconds:Double,_ images:[Int:UIImage]) {
        guard model.page?.activeKey == id else { return }
        model.frames.sample = (seconds,images)
    }
    func videoAspect(_ ratio:CGFloat) { if model.videoAspect != ratio { model.videoAspect = ratio } }
    func setBackground(_ value:Bool) { playback.setBackground(value) }
    func diagnostics(state: TraceState) { model.logs.receive(state,page:model.page) }
    func display(page: ApplePage) {
        model.hasSurface = !movie.isHidden
        model.problem = ""
        model.metrics.received(page)
        model.rememberParents(for:page)
        if page.sessionKey != model.page?.sessionKey || !page.pendingKey.isEmpty {
            model.frames.sample = nil
            model.clock.cancel()
            if model.frameVideo != page.activeKey && model.frameVideo != page.pendingKey { model.frameVideo = "" }
        }
        if let prior = model.page, page.context.hasPrefix("CHANNEL:"), prior.context == page.context,
           let old = prior.sections.firstIndex(where: { $0.selected }),
           let new = page.sections.firstIndex(where: { $0.selected }), new != old {
            model.channelForward = new > old
        }
        model.page = page
        if !model.emulating {
            playback.update(page)
            updateOrientation(page.watch)
        }
    }
    func progress(seconds: Double) { model.clock.receive(seconds); if !model.emulating { playback.position(seconds) } }
    func frameShown(video:String) { model.frameVideo = video }
    func seekResult(seconds:Double,actual:Double,accepted:Bool) {
        if model.clock.confirm(seconds,actual:actual,accepted:accepted) && !accepted {
            model.problem = "Эта позиция пока недоступна. Повторите перемотку."
        }
    }
    func report(message: String) { model.problem = message }
}

final class PlaybackClock: ObservableObject {
    @Published var seconds = 0.0
    @Published private(set) var pending:Double?
    private var confirmed:Double?
    private var timeout:DispatchWorkItem?
    private let log = Logger(subsystem:"LiquidSnake",category:"seek")
    func begin(_ target:Double) {
        cancel()
        pending = target
        log.info("release uptime=\(ProcessInfo.processInfo.systemUptime) target=\(target)")
        let work = DispatchWorkItem { [weak self] in self?.cancel() }
        timeout = work
        DispatchQueue.main.asyncAfter(deadline:.now()+9,execute:work)
    }
    func cancel() {
        timeout?.cancel()
        confirmed = nil
        pending = nil
    }
    func receive(_ value:Double) {
        seconds = value
        if let confirmed, abs(confirmed-value) < 0.55 {
            log.info("position uptime=\(ProcessInfo.processInfo.systemUptime)")
            cancel()
        }
    }
    func confirm(_ target:Double,actual:Double,accepted:Bool) -> Bool {
        guard let pending, abs(pending-target) < 0.002 else { return false }
        if accepted {
            confirmed = actual
            if abs(seconds-actual) < 0.1 { cancel() }
        } else { cancel() }
        return true
    }
}

final class PreviewFrames:ObservableObject {
    @Published var sample:(Double,[Int:UIImage])?
}

final class Presentation: ObservableObject {
    struct Confirmation {
        let command:AppleItem
        let title:String
        let button:String
        var message = ""
        var input = ""
    }
    @Published var confirmation:Confirmation?
    @MainActor init() { logs = LogModel() }

    let frames = PreviewFrames()
    var channelForward = true
    var emulating = false
    var emulatorAction: (() -> Void)?
    @Published var frameVideo = ""
    @Published var signInNeeded = false
    func subscription(_ page:ApplePage) {
        if emulating { problem = "Подписки отключены в демо-режиме."; return }
        guard page.signedIn else { signInNeeded = true; return }
        if !page.subscribed { perform(page.action("NET.SUBSCRIBE")) }
    }
    @Published var playlistVideo:String?
    private(set) var playlistCommand:AppleItem?

    func cardAction(_ name:String,row:AppleCard,on source:ApplePage) {
        guard let current = page, current.scopeKey == source.scopeKey, current.accountEpoch == source.accountEpoch else { return }
        if emulating { problem = "Демо-режим. Действия с аккаунтом отключены."; return }
        guard current.signedIn else { signInNeeded = true; return }
        guard let command = current.action(name,row.key), let offered = source.action(name,row.key),
              command.sameCommand(other:offered),
              let live = current.rows.first(where:{ $0.key == row.key }) else { return }
        if name == "NET.SAVE_VIDEO" {
            playlistCommand = command
            playlistVideo = row.key
        } else {
            perform(command,text:live.rating == "like" ? "none" : "like")
        }
    }
    @Published var placement = ShortsPlacement.saved
    @Published var page: ApplePage?
    // Keep the existing scroll view mounted while WATCH is presented.
    private(set) var beneathWatch: ApplePage?
    private var parents = [String:ApplePage]()
    @Published var channelTarget: String?
    private var channelScope = ""
    private var channelVideo = ""
    private var channelCommand:AppleItem?

    // Hold only the destination during the visual handoff. Re-resolve the live command.
    func finishChannel() {
        defer { channelTarget = nil; channelCommand = nil }
        guard let key = channelTarget, let current = page, current.scopeKey == channelScope,
              current.viewedKey == channelVideo, let command = channelCommand,
              let item = current.action("OPEN_CHANNEL",key), item.sameCommand(other:command) else { return }
        activate?(item,"",0)
    }
    func rememberParents(for next:ApplePage) {
        if page?.accountEpoch != next.accountEpoch {
            parents.removeAll()
            beneathWatch = nil
            return
        }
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
    let logs:LogModel
    var activate: ((AppleItem, String, Double) -> Void)?
    func social(_ name:String, on source:ApplePage, value:String = "") {
        guard let current = page, current.scopeKey == source.scopeKey, current.viewedKey == source.viewedKey,
              current.sessionKey == source.sessionKey, !source.viewedKey.isEmpty else { return }
        if emulating { problem = "Демо-режим. Действия с аккаунтом отключены."; return }
        guard current.signedIn else { signInNeeded = true; return }
        guard let action = current.action("NET."+name), let original = source.action("NET."+name),
              action.sameCommand(other:original) else {
            problem = "Для этого ролика действие пока недоступно."
            return
        }
        if name == "SAVE_VIDEO" && value.isEmpty { playlistCommand = action; playlistVideo = current.viewedKey; return }
        perform(action,text:value)
    }
    func perform(_ item: AppleItem?, text: String = "", seconds: Double = 0) {
        guard let original = item, let item = page?.items.first(where: { $0.sameCommand(other:original) }) else { return }
        if item.action == "OPEN_CHANNEL", let current = page, current.watch || current.shorts {
            guard channelTarget == nil else { return }
            channelScope = current.scopeKey
            channelVideo = current.viewedKey
            channelCommand = item
            channelTarget = item.target
            return
        }
        if item.action == "SEEK" || item.action == "MEDIA.FRAME_SEEK" { clock.begin(seconds) }
        activate?(item, text, seconds)
    }
}

extension ApplePage {
    func action(_ name: String, _ target: String? = nil) -> AppleItem? {
        lookup(name:name,target:target)
    }
    var roots: [String] {
        guard !modal else { return [] }
        let available = Set(items.filter { $0.group == "NAV_BAR" }.map(\.target) + [root])
        let order = ["HOME","SHORTS","LIBRARY","SETTINGS","SEARCH"]
        return order.filter { available.contains($0) } + available.subtracting(order).subtracting(["SUBSCRIPTIONS"]).sorted()
    }
    var channelClips: Bool {
        context.hasPrefix("CHANNEL:") && sections.contains { $0.selected && $0.key == "shorts" }
    }
    var shortRoot: Bool { root == "SHORTS" && atRoot }
    var showsShortPanel:Bool { shortRoot || (context == "SHORT_VIEW" && !modal) }
    var watch: Bool { context == "WATCH" }
    var playerItems: [AppleItem] {
        items.filter { $0.group == "PLAYER" && !$0.action.hasPrefix("MEDIA.") && $0.action != "SEEK" && !(shortRoot && $0.action == "STOP") }
    }
}

let labels = [
    "HOME":"Главная", "SHORTS":"Shorts", "LIBRARY":"Библиотека", "SUBSCRIPTIONS":"Подписки", "SEARCH":"Поиск",
    "SETTINGS":"Настройки", "BACK":"Назад", "PAUSE":"Пауза", "RESUME":"Продолжить",
    "NEXT":"Следующий ролик", "PREVIOUS":"Предыдущий ролик", "STOP":"Закрыть плеер",
    "EXPAND":"Развернуть", "RESTORE":"Вернуться к видео", "RETRY_PLAYBACK":"Повторить запуск",
    "OPEN_COMMENTS":"Комментарии", "CLOSE_COMMENTS":"Свернуть комментарии",
    "MORE_COMMENTS":"Ещё комментарии", "RETRY_COMMENTS":"Загрузить комментарии снова",
    "LOAD_MORE":"Показать ещё", "RETRY":"Повторить", "REFRESH":"Обновить",
    "START_SHORTS":"Смотреть Shorts", "PIP_ENABLED":"Мини-плеер", "MEDIA.ORIGINAL_AUDIO":"Оригинальная аудиодорожка", "MEDIA.AUTO_SHORT":"Автопереход Shorts", "AUTOPLAY":"Автовоспроизведение"
]
let symbols = [
    "HOME":"house", "SHORTS":"play.rectangle.on.rectangle", "LIBRARY":"books.vertical", "SUBSCRIPTIONS":"rectangle.stack",
    "SETTINGS":"gearshape", "SEARCH":"magnifyingglass", "PAUSE":"pause.fill",
    "RESUME":"play.fill", "NEXT":"forward.end.fill", "PREVIOUS":"backward.end.fill",
    "STOP":"xmark", "EXPAND":"arrow.up.left.and.arrow.down.right", "RESTORE":"arrow.uturn.backward",
    "RETRY_PLAYBACK":"arrow.clockwise", "REFRESH":"arrow.clockwise", "BACK":"chevron.backward"
]

private struct LoadingGlass: SwiftUI.View {
    var side:CGFloat = 48
    var body: some SwiftUI.View {
        ProgressView().progressViewStyle(.circular).tint(.primary)
            .frame(width:side,height:side)
            .allowsHitTesting(false)
            .accessibilityLabel("Загрузка")
    }
}

struct Glyph: SwiftUI.View {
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

private struct DemoEnvironment: EnvironmentKey {
    static let defaultValue = false
}
private extension EnvironmentValues {
    var interfaceDemo: Bool {
        get { self[DemoEnvironment.self] }
        set { self[DemoEnvironment.self] = newValue }
    }
}

struct DescriptionText: SwiftUI.View {
    let text:String
    init(_ text:String) { self.text = text }
    private static let links = try? NSDataDetector(types:NSTextCheckingResult.CheckingType.link.rawValue)
    private var linked:AttributedString {
        let body = NSMutableAttributedString(string:text)
        for hit in Self.links?.matches(in:text,range:NSRange(text.startIndex...,in:text)) ?? [] {
            guard let url = hit.url, let scheme = url.scheme?.lowercased(),
                  ["https","http"].contains(scheme), url.host != nil else { continue }
            body.addAttribute(.link,value:url,range:hit.range)
        }
        return AttributedString(body)
    }
    var body:some SwiftUI.View { Text(linked).tint(.accentColor) }
}

struct SubscriptionButton<Label:SwiftUI.View>: SwiftUI.View {
    let page:ApplePage
    let model:Presentation
    @ViewBuilder let label:() -> Label
    var body:some SwiftUI.View {
        if page.subscribed, let off = page.action("NET.UNSUBSCRIBE") {
            Menu {
                Button(role:.destructive) { model.perform(off) } label: {
                    SwiftUI.Label("Отписаться",systemImage:"person.badge.minus")
                }
            } label: { label() }.accessibilityLabel("Вы подписаны")
        } else {
            Button { model.subscription(page) } label: { label() }
                .disabled(page.subscribed || (page.signedIn && page.action("NET.SUBSCRIBE") == nil))
                .accessibilityLabel(page.subscribed ? "Вы подписаны" : "Подписаться")
        }
    }
}

private final class CardImage {
    static let cache:NSCache<NSURL,CardImage> = {
        let result = NSCache<NSURL,CardImage>()
        result.countLimit = 96
        return result
    }()
    let image:Image
    init(_ image:Image) { self.image = image }
}

struct Artwork: SwiftUI.View {
    @Environment(\.interfaceDemo) private var demo
    var demoKey = ""
    let source: String
    var localOnly = false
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
                Color(uiColor:.secondarySystemBackground)
                if demo && !avatar {
                    Image(uiImage:DemoLibrary.art(demoKey)).resizable().scaledToFill()
                } else if !demo, let url, let hit = CardImage.cache.object(forKey:url as NSURL) {
                    hit.image.resizable().scaledToFill()
                        .frame(width:proxy.size.width,height:proxy.size.height).clipped()
                } else {
                AsyncImage(url:demo || localOnly ? nil : url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                            .frame(width:proxy.size.width,height:proxy.size.height).clipped()
                            .onAppear { if let url, !demo { CardImage.cache.setObject(CardImage(image),forKey:url as NSURL) } }
                    } else if avatar && !fallback.isEmpty {
                        Text(String(fallback.prefix(1)).uppercased()).font(.caption.bold()).foregroundColor(.primary)
                    } else {
                        Image(systemName:avatar ? "person.fill" : "play.rectangle")
                            .font(avatar ? .caption : .title2).foregroundColor(.secondary)
                    }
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

private struct ScrubArtwork: SwiftUI.View {
    @ObservedObject var frames:PreviewFrames
    let target:Double
    let film:Bool
    let caption:String
    private var images:[Int:UIImage] {
        guard let sample = frames.sample, abs(sample.0-target) < 0.001 else { return [:] }
        return sample.1
    }
    var body:some SwiftUI.View {
        VStack(spacing:4) {
            if film {
                GeometryReader { proxy in
                    let w = proxy.size.width/9
                    HStack(spacing:0) {
                        ForEach(-4...4,id:\.self) { i in
                            ZStack {
                                Color.black.opacity(0.60)
                                if let image = images[i] {
                                    Image(uiImage:image).resizable().scaledToFill()
                                }
                            }.frame(width:w,height:42).clipped()
                                .overlay { if i == 0 { Rectangle().strokeBorder(Color.white,lineWidth:2) } }
                        }
                    }
                }.frame(height:42).snakeCorners()
            } else if let image = images[0] {
                Image(uiImage:image).resizable().scaledToFit().frame(width:130,height:74).snakeCorners()
            }
            Text(caption).font(.caption.bold().monospacedDigit()).padding(.horizontal,10)
                .frame(height:26).controlGlass(Capsule())
        }.allowsHitTesting(false).accessibilityHidden(true)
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
    var buffered:Double = 0
    var lower:Double = 0
    var live:Bool = false
    var fps:Double = 0
    var frames:PreviewFrames?
    var preview:((String)->Void)?
    var precise:((Double)->Void)?
    @State private var filmAnchor:Double?
    @State private var filmX:CGFloat = 0
    private var film:Bool { filmAnchor != nil }
    private var frameRate:Double { fps > 0 ? fps : 30 }
    private var span:Double { max(0.001,duration-lower) }
    private var request:String {
        guard let drag else { return "" }
        return String(drag) + (film ? ",1" : ",0")
    }
    let seek: ((Double) -> Void)?
    @State private var drag: Double?
    private func release() {
        if drag != nil { preview?("off") }
        filmAnchor = nil
        drag = nil
        scrub.end(token)
    }
    private var value: Double { min(max(drag ?? clock.pending ?? clock.seconds,lower),duration) }
    private func time(_ seconds: Double) -> String {
        let s = Int(seconds.isFinite ? max(0,seconds) : 0)
        return s >= 3600 ? String(format:"%d:%02d:%02d",s/3600,s/60%60,s%60)
            : String(format:"%d:%02d",s/60,s%60)
    }
    var body: some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.progress)
        HStack(spacing:9) {
            if !compact {
                Text(live ? "−"+time(duration-value) : time(value)).font(.caption.bold().monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
                    .opacity(film ? 0 : 1).allowsHitTesting(false)
            }
            GeometryReader { proxy in
                let width = max(proxy.size.width,1)
                ZStack(alignment:.leading) {
                    if !compact && buffered > 0 {
                        ProgressView(value:min(1,max(0,buffered-lower)/span)).tint(.secondary)
                    }
                    let part = min(1,max(0,(value-lower)/span))
                    ProgressView(value:part).tint(compact ? Color.primary : Color.red)
                    if !compact {
                        let size:CGFloat = drag == nil ? 11 : 17
                        Image(systemName:"circle.fill").font(.system(size:size)).foregroundStyle(.red)
                            .offset(x:max(0,min(width-size,width*CGFloat(part)-size/2)))
                    }
                }
                .progressViewStyle(.linear)
                .opacity(film ? 0 : 1)
                .frame(height:drag != nil ? 7 : compact ? 3 : 4)
                .frame(maxHeight:.infinity)
                .contentShape(Rectangle())
                .highPriorityGesture(DragGesture(minimumDistance:0)
                    .updating($tracking) { _,active,_ in active = true }
                    .onChanged { point in
                        guard seek != nil, duration > 0, scrub.begin(token) else { return }
                        InteractionWindow.current?.claimControl(exclusive:true)
                        let coarse = lower + span * Double(min(1,max(0,point.location.x / width)))
                        if preview != nil && !compact && !live && point.translation.height < -32 && !film {
                            filmAnchor = drag ?? coarse
                            filmX = point.location.x
                        }
                        if let start = filmAnchor {
                            let steps = Double((point.location.x-filmX)/max(8,width/18)).rounded()
                            drag = min(duration,max(lower,(start*frameRate).rounded()/frameRate+steps/frameRate))
                        } else { drag = min(duration,coarse) }
                    }.onEnded { _ in
                        if scrub.owner == token, let selected = drag {
                            if film, let precise { precise(selected) }
                            else { seek?(selected) }
                        }
                        release()
                    }, including:seek == nil ? .none : .all)
            }.frame(minWidth:60,maxWidth:.infinity).frame(height:compact ? trackHeight : 44)
            if !compact {
                Text(live ? "ЭФИР" : time(duration)).opacity(film ? 0 : 1).font(.caption.bold().monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
                    .allowsHitTesting(false)
            }
        }
        .overlay(alignment:.bottom) {
            if let drag, let frames {
                ScrubArtwork(frames:frames,target:drag,film:film,
                             caption:time(drag)+(film ? String(format:".%03d",Int(drag*1000)%1000) : ""))
                    .offset(y:film ? -2 : -50).allowsHitTesting(false)
            }
        }
        .task(id:request) {
            guard !request.isEmpty, let preview else { return }
            do { try await Task.sleep(nanoseconds:65_000_000) } catch { return }
            guard !Task.isCancelled, scrub.owner == token else { return }
            preview(request)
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
        .modifier(SeekAccessibility(duration:duration,value:value,lower:lower,seek:seek))
    }
}

private struct SeekAccessibility: ViewModifier {
    let duration, value, lower: Double
    let seek: ((Double) -> Void)?

    @ViewBuilder func body(content: Content) -> some SwiftUI.View {
        if let seek = seek, duration > 0 {
            content.accessibilityAdjustableAction { direction in
                seek(min(duration,max(lower,value + (direction == .increment ? 10 : -10))))
            }
        } else { content }
    }
}


// UIKit owns the glass selection lens, including drag tracking and reselection.
// This is the only bottom surface in the full and two-row layouts.
struct RootTabStrip: UIViewRepresentable {
    let roots: [String]
    let selected: String
    @Environment(\.accessibilityReduceMotion) private var reduced
    let interactive: Bool
    let select: (String) -> Void

    final class Coordinator: NSObject, UITabBarDelegate {
        var keys: [String] = []
        var items: [UITabBarItem] = []
        var choose: ((String) -> Void)?

        func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
            guard keys.indices.contains(item.tag) else { return }
            choose?(keys[item.tag])
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    // Let UIKit size the actual floating bar. Forcing it into a UIView's
    // bounds makes the system choose the compact 48 pt appearance.
    func makeUIView(context:Context) -> UITabBar {
        let view = UITabBar()
        if #available(iOS 17.0,*) { view.traitOverrides.verticalSizeClass = .regular }
        view.delegate = context.coordinator
        return view
    }
    func updateUIView(_ view:UITabBar,context:Context) {
        let coordinator = context.coordinator
        if view.isUserInteractionEnabled != interactive { view.isUserInteractionEnabled = interactive }
        if view.accessibilityElementsHidden == interactive { view.accessibilityElementsHidden = !interactive }
        coordinator.choose = interactive ? select : nil
        if roots != coordinator.keys {
            coordinator.keys = roots
            coordinator.items = roots.enumerated().map { index, key in
                let item = UITabBarItem(title:labels[key] ?? key,
                    image:UIImage(systemName:symbols[key] ?? "square.grid.2x2"),tag:index)
                item.accessibilityLabel = labels[key] ?? key
                item.accessibilityIdentifier = "tab." + key
                return item
            }
        }
        // Keep one stable item tree. Removing the selected item while UIKit's
        // lens is moving leaves its snapshot visible for a later display pass.
        if view.items?.first !== coordinator.items.first || view.items?.count != coordinator.items.count {
            UIView.performWithoutAnimation { view.setItems(coordinator.items,animated:false) }
        }
        if let index = roots.firstIndex(of:selected), view.selectedItem?.tag != index {
            if #available(iOS 18.0,*), !reduced, view.window != nil {
                context.animate { view.selectedItem = coordinator.items[index] }
            } else { view.selectedItem = coordinator.items[index] }
        }
    }

    static func dismantleUIView(_ view:UITabBar, coordinator: Coordinator) {
        view.delegate = nil
        coordinator.choose = nil
    }
}

private extension PanelMetrics {
    init(availableWidth: CGFloat) {
        if #available(iOS 26.0,*) { self.init(width:availableWidth,floating:true) }
        else { self.init(width:availableWidth,floating:false) }
    }
}

private struct CapsuleProgress: SwiftUI.View {
    @ObservedObject var clock: PlaybackClock
    let duration: Double
    let preview: Double?
    var body: some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.capsuleProgress)
        let part = duration > 0 ? min(1,max(0,(preview ?? clock.pending ?? clock.seconds)/duration)) : 0
        if part > 0 {
            ProgressView(value:part).progressViewStyle(.linear).tint(.red)
                .padding(.horizontal,18).allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

private struct DescriptionSource: ViewModifier {
    let namespace:Namespace.ID
    @Environment(\.accessibilityReduceMotion) private var reduced
    @ViewBuilder func body(content:Content) -> some SwiftUI.View {
        if #available(iOS 18.0,*), !reduced {
            content.matchedTransitionSource(id:"shortDetails",in:namespace)
        } else { content }
    }
}

private struct ShortsPanel: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let width: CGFloat
    let roots: [String]
    @Environment(\.shellChrome) private var chrome
    let availableHeight: CGFloat
    let safeBottom: CGFloat
    let comments: () -> Void
    let share: () -> Void
    let showDescription: () -> Void
    let typing: Bool
    @State private var lift: CGFloat = 0
    @State private var origin: CGFloat = 0
    @State private var vertical: Bool?
    @State private var contact:CGRect?
    @State private var preview: Double?
    @State private var owner = UUID()
    @GestureState private var draggingPanel = false
    private var travel: CapsuleTravel {
        CapsuleTravel(limit:max(90,availableHeight*0.60-safeBottom-metrics.baseline-metrics.rowHeight/2-(expanded ? metrics.rise : 0)),
                      intermediate:model.placement == .drawer)
    }
    @SwiftUI.Binding var expanded: Bool
    @SwiftUI.Binding var absorbing: Bool
    let namespace: Namespace.ID
    @EnvironmentObject private var scrub: ScrubLock
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var glass
    let driver: PanelDriver
    private var metrics: PanelMetrics { PanelMetrics(availableWidth:width) }

    private func select(_ key: String) {
        guard !scrub.busy, !absorbing, let current = model.page, current.scopeKey == page.scopeKey else { return }
        if current.showsShortPanel && key == "SHORTS" { expanded.toggle() }
        else if let command = current.action("SELECT_ROOT",key) {
            if key == "SEARCH" { driver.searchFeedback() }
            model.perform(command)
        }
    }

    private func settle(_ value:CGFloat, velocity:CGFloat = 0) {
        let read = value >= travel.limit
        let target = read ? 0 : min(travel.step,max(0,value))
        let animation = velocity == 0 ? NavigationMotion.spring : NavigationMotion.release(velocity,remaining:target-lift)
        withAnimation(reduceMotion ? nil : animation) {
            lift = target
            absorbing = target > 0
        }
        if read { showDescription() }
    }
    private func finishDrag() {
        preview = nil
        vertical = nil
        contact = nil
        scrub.end(owner)
    }
    private func openDescription() {
        guard !scrub.busy, let current = model.page, current.scopeKey == page.scopeKey,
              current.viewedKey == page.viewedKey, !page.viewedKey.isEmpty else { return }
        settle(travel.limit)
    }

    private func openAuthor() {
        guard let current = model.page, current.scopeKey == page.scopeKey,
              current.viewedKey == page.viewedKey, !page.viewedKey.isEmpty else { return }
        guard let channel = current.action("OPEN_CHANNEL",page.current?.channelKey ?? "") else {
            model.problem = "Канал пока недоступен."
            return
        }
        model.perform(channel)
    }
    private func capsuleDrag(_ frame:CGRect,handleOnly:Bool = false) -> some Gesture {
        DragGesture(minimumDistance:7,coordinateSpace:.global)
            .updating($draggingPanel) { _,state,_ in state = true }
            .onChanged { drag in
                guard !page.viewedKey.isEmpty else { return }
                if contact == nil {
                    origin = lift
                    contact = frame
                }
                guard let bounds = contact else { return }
                let dx = drag.translation.width, dy = -drag.translation.height
                if vertical == nil {
                    guard hypot(dx,dy) >= 7 else { return }
                    vertical = abs(dy) >= abs(dx)
                }
                if vertical == true {
                    // Only the optional actions row is part of the capsule.
                    // UIKit owns the description and its interactive dismissal.
                    let rise = max(0,origin+dy)
                    lift = min(travel.limit,rise)
                    absorbing = rise > 0
                } else if !handleOnly, page.duration > 0, page.activeKey == page.viewedKey,
                          page.action("SEEK") != nil, scrub.begin(owner) {
                    preview = page.duration * capsuleFraction(drag.location.x,bounds)
                }
            }
            .onEnded { drag in
                defer { finishDrag() }
                guard let bounds = contact, let current = model.page, current.scopeKey == page.scopeKey,
                      current.sessionKey == page.sessionKey, current.viewedKey == page.viewedKey else { return }
                if vertical == true {
                    let v = -drag.velocity.height
                    let projected = travel.target(max(0,origin-drag.predictedEndTranslation.height))
                    settle(projected,velocity:v)
                } else if vertical == false, preview != nil, let seek = current.action("SEEK") {
                    model.perform(seek,seconds:current.duration*capsuleFraction(drag.location.x,bounds))
                }
            }
    }

    private func accessory(_ w:CGFloat, _ h:CGFloat) -> some SwiftUI.View {
        let card = page.current
        let name = [card?.author,card?.channelKey].compactMap { $0 }.first { !$0.isEmpty } ?? (page.loading || page.detailsLoading ? "Загрузка…" : "Автор недоступен")
        let confirmed = page.playingShort && page.activeKey == page.viewedKey && page.pendingKey.isEmpty
        let send = travel.intermediate
        let titleWidth = max(44,w-96)
        return GeometryReader { geo in
            HStack(spacing:0) {
                Button { openAuthor() } label: {
                    Artwork(source:card?.avatarURL ?? "",avatar:true,fallback:name)
                        .frame(width:34,height:34).clipShape(Circle()).frame(width:48,height:h)
                }.accessibilityLabel("Канал "+name).accessibilityIdentifier("shorts.avatar")
                Button { openDescription() } label: {
                    VStack(spacing:1) {
                        if let title = card?.title, !title.isEmpty { Text(title).font(.caption.bold()) }
                        Text(name).font(.caption2)
                    }.lineLimit(1).frame(width:titleWidth,height:44)
                        .transaction { $0.animation = nil }.dockGroup()
                        .frame(minWidth:0,maxWidth:.infinity).clipped().contentShape(Rectangle())
                }.accessibilityIdentifier("shorts.author").accessibilityHint("Описание ролика")
                if send {
                    Button {
                        guard let current = model.page, current.scopeKey == page.scopeKey,
                              current.viewedKey == page.viewedKey, !current.shareURL.isEmpty else { return }
                        share()
                    } label: {
                        Image(systemName:"square.and.arrow.up").frame(width:48,height:h)
                    }.accessibilityIdentifier("shorts.share").accessibilityLabel("Поделиться")
                } else {
                    SubscriptionButton(page:page,model:model) {
                        Image(systemName:page.subscribed ? "checkmark" : "plus").dockSymbol().font(.headline).frame(width:48,height:h)
                    }.accessibilityIdentifier("shorts.subscribe")
                }
            }
            .buttonStyle(.plain)
            .frame(width:w,height:h)
            .contentShape(Rectangle())
            .highPriorityGesture(capsuleDrag(geo.frame(in:.global)))
        }
        .frame(width:w,height:h)
        .overlay(alignment:.bottom) { CapsuleProgress(clock:model.clock,duration:confirmed ? page.duration : 0,preview:preview) }
        .accessibilityElement(children:.contain)
        .id(page.viewedKey)
    }

    private func player(_ frame:PanelMetrics.Accessory, reveal:CGFloat) -> some SwiftUI.View {
        let drawer = min(max(0,lift),travel.step)
        let revealed = travel.step > 0 ? drawer/travel.step : 0
        let w = drawer > 0 ? max(frame.width,224) : frame.width
        let h = frame.height+drawer
        let extra = drawer-lift
        return VStack(spacing:0) {
            if travel.intermediate && lift > 0 {
                ClipActions(page:page,model:model,comments:comments,share:share,inline:true,pitch:44)
                    .padding(.top,8).frame(height:drawer).clipped()
                    .modifier(ChromeReveal(visible:revealed > 0.5)).allowsHitTesting(revealed == 1 && contact == nil)
                    .accessibilityHidden(revealed != 1)
            }
            accessory(w,frame.height).dockGroup()
        }
        .frame(width:w,height:h,alignment:.top)
        .overlay(alignment:.top) {
            Capsule().fill(.secondary).frame(width:32,height:3).padding(.top,3)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
        .overlay(alignment:.top) {
            if travel.intermediate && lift > 0 {
                GeometryReader { geo in
                    Color.clear.contentShape(Rectangle())
                        .gesture(capsuleDrag(geo.frame(in:.global),handleOnly:true))
                }.frame(width:min(100,w),height:12).accessibilityHidden(true)
            }
        }
        .dockGroup()
        .blur(radius:6.5*(1-reveal))
        .opacity(Double(reveal))
        .dockGlass("accessory",namespace:glass)
        .allowsHitTesting(reveal > 0.5).accessibilityHidden(reveal <= 0.5)
        .modifier(DescriptionSource(namespace:namespace))
        .accessibilityAction(.escape) { settle(0) }
        .accessibilityAction(named:Text("Раскрыть описание")) { openDescription() }
        .offset(y:frame.centerY+(extra-lift)/2)
        .onChange(of:draggingPanel) { active in
            if !active && contact != nil {
                if vertical == true { settle(travel.target(origin)) }
                finishDrag()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.willResignActiveNotification)) { _ in
            if contact != nil { settle(origin); finishDrag() }
        }
        .onChange(of:page.viewedKey) { _ in finishDrag(); settle(0) }
        .onDisappear { finishDrag(); lift = 0; absorbing = false }
    }

    @ViewBuilder private var rail:some SwiftUI.View {
        if model.placement != .drawer && page.showsShortPanel && !page.viewedKey.isEmpty {
            let room = availableHeight-safeBottom-metrics.highEdge-120
            let pitch = min(56,max(44,room/5))
            let edge = metrics.railEdge(model.placement,pitch:pitch)
            let covered = expanded && model.placement == .overlap
            let action = ClipActions(page:page,model:model,comments:comments,share:share,covered:covered,pitch:pitch)
            Group {
                if room < 220 { ScrollView { action }.frame(width:48,height:max(60,room)) }
                else { action }
            }.foregroundColor(.white)
                .padding(.trailing,16).padding(.bottom,edge)
                .chromeVisible(chrome.showsActions)
                .allowsHitTesting(!absorbing && !scrub.busy && !typing)
                .accessibilityHidden(absorbing || typing)
        }
    }

    private var capsules:some SwiftUI.View {
        let open = page.showsShortPanel && expanded
        return DockFarewell(metrics:metrics,reduced:reduceMotion,leaving:!page.showsShortPanel,
                            remaining:open ? 1 : 0) { drop in
            DockDisclosure(metrics:metrics,presence:page.showsShortPanel ? 1 : 0,position:open ? 1 : 0) { layout,edge in
                if page.showsShortPanel, let layout {
                    player(edge?.player ?? layout.player,reveal:edge?.content ?? 1)
                        .transition(.identity)
                } else if let layout {
                    let frame = edge?.player ?? layout.player
                    Color.clear.frame(width:frame.width,height:frame.height)
                        .dockGlass("accessory",namespace:glass)
                        .allowsHitTesting(false).accessibilityHidden(true).transition(.identity)
                } else if let drop, drop.opacity > 0 {
                    Text("✋").font(.system(size:24.5*metrics.scale))
                        .rotationEffect(.radians(Double(drop.angle)),anchor:UnitPoint(x:0.5,y:0.8))
                        .scaleEffect(reduceMotion ? 1 : 0.64+0.36*drop.handOpacity)
                        .opacity(Double(drop.handOpacity))
                        .frame(width:drop.width,height:drop.height)
                        .dockGlass("accessory",namespace:glass)
                        .offset(y:drop.centerY).opacity(Double(drop.opacity))
                        .allowsHitTesting(false).accessibilityHidden(true).transition(.identity)
                }
                NavigationStrip(roots:roots,selected:page.showsShortPanel ? "SHORTS" : page.root == "SUBSCRIPTIONS" ? "HOME" : page.root,
                                metrics:metrics,layout:layout ?? metrics.disclosure(at:1),edge:edge,
                                namespace:glass,native:layout == nil && drop == nil,
                                locked:scrub.busy || typing || absorbing || !chrome.showsActions,select:select)
                    .chromeVisible(chrome.showsActions)
            }
            .animation(!reduceMotion && page.showsShortPanel ? NavigationMotion.disclosure : nil,value:open)
            .animation(reduceMotion ? nil : NavigationMotion.edgeSplit,value:page.showsShortPanel && !open)
        }
        .animation(page.showsShortPanel ? nil : .linear(duration:reduceMotion ? 0.22 : PanelMetrics.Farewell.duration),value:open)
        .frame(width:width,height:2*metrics.baseline)
    }

    @ViewBuilder private var joinedGlass:some SwiftUI.View {
        if #available(iOS 26.0,*) {
            GlassEffectContainer(spacing:metrics.mergeDistance) { capsules }
        } else { capsules }
    }

    var body:some SwiftUI.View {
        joinedGlass
            .padding(.top,metrics.rise+metrics.rowHeight/2)
            .frame(width:width,height:max(1,availableHeight-safeBottom),alignment:.bottom)
            .background(alignment:.bottomTrailing) { rail }
            .opacity(typing ? 0 : 1)
            .allowsHitTesting(!typing && chrome.mode != .expandedDescription)
            .accessibilityHidden(typing || chrome.mode == .expandedDescription)
    }
}

private struct FeedCard: SwiftUI.View {
    let row: AppleCard
    let page: ApplePage
    let model: Presentation
    let width: CGFloat
    var narrow = false
    var carousel = false
    private var play: AppleItem? {
        page.action(row.kind == "PLAYLIST" ? "PLAY_PLAYLIST" : "PLAY",row.key)
    }
    private var channel:AppleItem? { page.action("OPEN_CHANNEL",row.channelKey) }
    private var home:Bool { page.context == "HOME" || page.context == "SUBSCRIPTIONS" }
    private var details:String { CardText.detail(row.subtitle) }

    private var overflow: some SwiftUI.View {
        Menu {
            if let play { Button("Воспроизвести") { model.perform(play) } }
            if let channel { Button("Открыть канал") { model.perform(channel) } }
        } label: {
            Image(systemName:"ellipsis").frame(width:44,height:44).contentShape(Rectangle())
        }.accessibilityLabel("Действия с видео")
    }

    private func preview(_ w:CGFloat,_ h:CGFloat) -> some SwiftUI.View {
        GeometryReader { proxy in
            Button {
                if row.kind != "SHORT" {
                    model.tappedVideo = VideoOrigin(key:row.key,image:row.imageURL,rect:proxy.frame(in:.named("display")))
                }
                model.perform(play)
            } label: {
                ZStack(alignment:.bottomTrailing) {
                    Artwork(demoKey:row.key,source:row.imageURL)
                    if narrow {
                        Text(row.title).font(.subheadline.bold()).foregroundColor(.primary).lineLimit(2)
                            .multilineTextAlignment(.leading).frame(maxWidth:.infinity,alignment:.leading).padding(9)
                            .background(Color(uiColor:.secondarySystemBackground))
                    } else if row.live {
                        Text("В ЭФИРЕ").font(.caption.bold()).foregroundColor(.white).padding(6)
                            .background(Color.red,in:Capsule()).padding(7)
                    } else if row.kind == "PLAYLIST" || !row.durationText.isEmpty {
                        Text(row.kind == "PLAYLIST" ? "Плейлист" : row.durationText)
                            .font(.caption.bold().monospacedDigit()).foregroundColor(.white)
                            .padding(.horizontal,6).padding(.vertical,3)
                            .background(.black.opacity(0.72),in:Capsule())
                            .padding(7)
                    }
                }.frame(width:w,height:h).clipped().playbackProgress(row.progress).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(play == nil)
                .accessibilityLabel(Text(row.title.isEmpty ? "Воспроизвести" : row.title))
        }.frame(width:w,height:h)
    }

    private var author: some SwiftUI.View {
        Button { model.perform(channel) } label: {
            HStack(spacing:8) {
                Artwork(source:row.avatarURL,avatar:true,fallback:row.author)
                    .frame(width:32,height:32).clipShape(Circle())
                VStack(alignment:.leading,spacing:2) {
                    if !row.author.isEmpty { Text(row.author).lineLimit(1) }
                    if !details.isEmpty { Text(details).font(.caption).lineLimit(1).minimumScaleFactor(0.75) }
                }.font(.subheadline).foregroundColor(.secondary)
            }.frame(maxWidth:.infinity,minHeight:44,alignment:.leading).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(channel == nil)
    }

    private var tools: some SwiftUI.View {
        HStack(spacing:0) {
            if page.action("NET.RATE_VIDEO",row.key) != nil || !page.signedIn {
                Button { model.cardAction("NET.RATE_VIDEO",row:row,on:page) } label: {
                    Image(systemName:row.rating == "like" ? "hand.thumbsup.fill" : "hand.thumbsup")
                        .frame(width:44,height:44)
                }.accessibilityLabel(row.rating == "like" ? "Убрать оценку" : "Нравится")
            }
            if let comments = page.action("PLAY_COMMENTS",row.key) {
                Button { model.perform(comments) } label: {
                    Image(systemName:"bubble.left").frame(width:44,height:44)
                }.accessibilityLabel("Комментарии")
            }
            if page.action("NET.SAVE_VIDEO",row.key) != nil || !page.signedIn {
                Button { model.cardAction("NET.SAVE_VIDEO",row:row,on:page) } label: {
                    Image(systemName:row.saved ? "bookmark.fill" : "bookmark").frame(width:44,height:44)
                }.accessibilityLabel("Сохранить в плейлист")
            }
            overflow
        }.font(.system(size:17,weight:.medium)).buttonStyle(RCButton(.shared))
            .fixedSize()
    }

    var body: some SwiftUI.View {
        if carousel {
            VStack(alignment:.leading,spacing:6) {
                preview(width,width*9/16).snakeCorners()
                HStack(spacing:6) {
                    Button { model.perform(channel) } label: {
                        Artwork(source:row.avatarURL,avatar:true,fallback:row.author)
                            .frame(width:32,height:32).clipShape(Circle())
                    }.buttonStyle(.plain).disabled(channel == nil)
                    Button { model.perform(play) } label: {
                        VStack(alignment:.leading,spacing:2) {
                            Text(row.title).font(.subheadline.bold()).lineLimit(1)
                            Text([row.author,details].filter { !$0.isEmpty }.joined(separator:" · "))
                                .font(.caption).foregroundColor(.secondary).lineLimit(1)
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.buttonStyle(.plain).disabled(play == nil)
                    overflow
                }
            }
        } else if narrow {
            preview(width,width*1.54)
                .overlay(alignment:.topTrailing) { overflow.foregroundColor(.white) }
                .snakeCorners()
        } else if page.context.hasPrefix("CHANNEL:") && row.kind == "VIDEO" {
            let w = width*0.40
            HStack(alignment:.top,spacing:9) {
                preview(w,w*9/16).snakeCorners()
                Button { model.perform(play) } label: {
                    VStack(alignment:.leading,spacing:5) {
                        Text(row.title).font(.subheadline.weight(.semibold)).lineLimit(3)
                        if !details.isEmpty { Text(details).font(.caption).foregroundColor(.secondary).lineLimit(2) }
                    }.multilineTextAlignment(.leading).frame(maxWidth:.infinity,alignment:.leading)
                }.buttonStyle(.plain).disabled(play == nil)
                overflow
            }.padding(.leading,14).padding(.vertical,6)
        } else {
            VStack(alignment:.leading,spacing:0) {
                if play != nil || !row.imageURL.isEmpty {
                    preview(width,width*9/16)
                }
                if home && row.kind == "VIDEO" {
                    Button { model.perform(play) } label: {
                        Text(row.title).font(.headline).lineLimit(2).multilineTextAlignment(.leading)
                            .frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                    }.buttonStyle(.plain).disabled(play == nil).padding(.horizontal,14).padding(.top,10)
                    HStack(spacing:4) { author; tools }
                        .padding(.leading,14).padding(.trailing,8).padding(.vertical,8)
                } else {
                    HStack(alignment:.top,spacing:9) {
                        Button { model.perform(channel) } label: {
                            Artwork(source:row.avatarURL,avatar:true,fallback:row.author)
                                .frame(width:34,height:34).clipShape(Circle()).frame(width:44,height:44)
                        }.buttonStyle(.plain).disabled(channel == nil).accessibilityLabel("Канал "+row.author)
                        VStack(alignment:.leading,spacing:4) {
                            Text(row.title).font(.subheadline.bold()).lineLimit(2)
                            Text([row.author,details].filter { !$0.isEmpty }.joined(separator:" · "))
                                .font(.caption).foregroundColor(.secondary).lineLimit(2)
                            if !row.bodyText.isEmpty { DescriptionText(row.bodyText).font(.body).fixedSize(horizontal:false,vertical:true) }
                            if !model.emulating, play == nil, row.kind == "PLAYLIST",
                               row.key.range(of:"^[a-zA-Z0-9_-]+$",options:.regularExpression) != nil,
                               let link = URL(string:"https://www.youtube.com/playlist?list="+row.key) {
                                Link("Плейлист в YouTube",destination:link).font(.subheadline)
                            }
                        }.frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,4)
                        if play != nil || channel != nil { overflow }
                    }.padding(.leading,8).padding(.vertical,8)
                }
            }.background(home ? Color(uiColor:.secondarySystemBackground) : .clear)
                .padding(.bottom,home ? 14 : 8)
        }
    }
}

// Local diagnostic only. Keep aggregate counts, never queries, titles or channel identifiers.
final class FeedMetrics {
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
    @SwiftUI.Binding var presenting:Bool
    final class Coordinator:NSObject, AVRoutePickerViewDelegate {
        let presenting:SwiftUI.Binding<Bool>
        init(_ presenting:SwiftUI.Binding<Bool>) { self.presenting = presenting }
        func routePickerViewWillBeginPresentingRoutes(_ routePickerView: AVRoutePickerView) {
            presenting.wrappedValue = true
        }
        func routePickerViewDidEndPresentingRoutes(_ routePickerView: AVRoutePickerView) {
            presenting.wrappedValue = false
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator($presenting) }
    func makeUIView(context:Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.delegate = context.coordinator
        picker.tintColor = .white
        picker.activeTintColor = .systemBlue
        picker.prioritizesVideoDevices = true
        return picker
    }
    func updateUIView(_ view:AVRoutePickerView,context:Context) {}
    static func dismantleUIView(_ view:AVRoutePickerView,coordinator:Coordinator) {
        view.delegate = nil
        if coordinator.presenting.wrappedValue {
            DispatchQueue.main.async { coordinator.presenting.wrappedValue = false }
        }
    }
}

private struct SavePlaylist: SwiftUI.View {
    let page:ApplePage
    let model:Presentation
    @SwiftUI.Binding var afterDismiss: (() -> Void)?
    @State private var playlist = ""
    var body: some SwiftUI.View {
            VStack(alignment:.leading,spacing:16) {
                Text("Сохранить в плейлист").font(.title2.bold())
                TextField("ID вашего плейлиста (PL…)",text:$playlist)
                    .textInputAutocapitalization(.never).disableAutocorrection(true).textFieldStyle(.roundedBorder)
                Text("Если доступа для записи ещё нет, Google попросит разрешение.").font(.footnote)
                HStack {
                    Button("Отмена") { model.playlistVideo = nil }
                    Spacer()
                    Button("Продолжить") { [model] in
                        guard let command = model.playlistCommand else { return }
                        let value = playlist
                        let scope = page.scopeKey, epoch = page.accountEpoch
                        afterDismiss = { [weak model] in
                            guard let model, let current = model.page, current.scopeKey == scope, current.accountEpoch == epoch else { return }
                            model.perform(command,text:value)
                        }
                        model.playlistVideo = nil
                    }.disabled(!playlist.hasPrefix("PL"))
                }
            }.padding(24)
    }
}

private struct ClipActions: SwiftUI.View {
    let page:ApplePage
    let model:Presentation
    let comments:() -> Void
    let share:() -> Void
    var inline = false
    var covered = false
    var pitch:CGFloat = 52
    var compactWatch = false
    var wideWatch = false
    private func icon(_ symbol:String, _ count:String = "") -> some SwiftUI.View {
        VStack(spacing:1) {
            Image(systemName:symbol).dockSymbol().font(.system(size:18,weight:.semibold))
            if !count.isEmpty {
                Text(Int64(count).map { $0.formatted(.number.notation(.compactName)) } ?? count)
                    .font(.caption2.bold()).lineLimit(1).minimumScaleFactor(0.65)
            }
        }.frame(width:44,height:pitch).contentShape(Rectangle())
    }
    private func action(_ symbol:String,_ label:String,_ id:String,_ count:String = "",_ tap:@escaping () -> Void) -> some SwiftUI.View {
        Button(action:tap) { icon(symbol,count) }
            .buttonStyle(RCButton(.shared)).accessibilityLabel(label).accessibilityValue(count)
            .accessibilityIdentifier((page.watch ? "watch.action." : "shorts.")+id)
    }
    @ViewBuilder private var actions: some SwiftUI.View {
        action(page.rating == "like" ? "hand.thumbsup.fill" : "hand.thumbsup","Нравится","like",compactWatch ? "" : page.likeCount) {
            model.social("RATE_VIDEO",on:page,value:page.rating == "like" ? "none" : "like")
        }
        action(page.rating == "dislike" ? "hand.thumbsdown.fill" : "hand.thumbsdown","Не нравится","dislike") {
            model.social("RATE_VIDEO",on:page,value:page.rating == "dislike" ? "none" : "dislike")
        }
        if !compactWatch { action("bubble.right","Комментарии","comments",page.commentCount,comments) }
        if wideWatch {
            action(page.savedVideo ? "bookmark.fill" : "bookmark","Сохранить в плейлист","save") {
                model.social("SAVE_VIDEO",on:page)
            }
        }
        if inline && !page.watch {
            SubscriptionButton(page:page,model:model) { icon(page.subscribed ? "checkmark" : "plus") }
                .buttonStyle(RCButton(.shared)).accessibilityIdentifier("shorts.subscribe")
        } else { action(compactWatch ? "arrowshape.turn.up.right" : "square.and.arrow.up","Поделиться","share","",share) }
        Menu {
            Button(page.savedVideo ? "Сохранить в другой плейлист" : "Сохранить в плейлист") {
                model.social("SAVE_VIDEO",on:page)
            }
            if page.modal && !page.watch {
                if let author = page.action("OPEN_CHANNEL",page.current?.channelKey ?? "") {
                    Button("Открыть канал") { model.perform(author) }
                }
                if page.action("NET.SUBSCRIBE") != nil || page.action("NET.UNSUBSCRIBE") != nil {
                    if page.subscribed, let off = page.action("NET.UNSUBSCRIBE") {
                        Button("Отписаться",role:.destructive) { model.perform(off) }
                    } else { Button("Подписаться") { model.subscription(page) } }
                }
            }
        } label: { icon("ellipsis") }
        .accessibilityLabel("Ещё").accessibilityIdentifier("shorts.more")
        .chromeVisible(!covered)
    }
    var body: some SwiftUI.View {
        if inline { HStack(spacing:0) { actions }.frame(maxWidth:.infinity) }
        else { VStack(spacing:0) { actions }.frame(width:46).controlGlass(Capsule()) }
    }
}

private enum CardText {
    static let iso = ISO8601DateFormatter()
    static let fractional: ISO8601DateFormatter = {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime,.withFractionalSeconds]
        return parser
    }()
    static let relative: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = Locale(identifier:"ru_RU")
        formatter.unitsStyle = .short
        return formatter
    }()
    static func date(_ value:String) -> Date? {
        guard value.contains("T") else { return nil }
        return iso.date(from:value) ?? fractional.date(from:value)
    }
    static func detail(_ value:String) -> String {
        value.components(separatedBy:" · ").map { piece -> String in
            if let time = date(piece) { return relative.localizedString(for:time,relativeTo:Date()) }
            if let count = Int64(piece) {
                return count.formatted(.number.notation(.compactName).locale(Locale(identifier:"ru_RU"))) + " просм."
            }
            return piece
        }.joined(separator:" · ")
    }
    static func day(_ row:AppleCard) -> String {
        guard let date = date(row.published) else { return "Ранее" }
        if Calendar.current.isDateInToday(date) { return "Сегодня" }
        if Calendar.current.isDateInYesterday(date) { return "Вчера" }
        return "Ранее"
    }
}

private struct PublicationList: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let width: CGFloat
    let bottom: CGFloat
    let locked: Bool
    @State private var filter = "Все"
    var body: some SwiftUI.View {
        ScrollView {
            LazyVStack(alignment:.leading,spacing:0) {
                messages
                if filter == "Все" && page.signedIn { uploads }
                if filter != "Все" || !page.signedIn, let refresh = page.action("REFRESH") {
                    Button("Обновить") { model.perform(refresh) }
                        .frame(maxWidth:.infinity,minHeight:44).buttonStyle(RCButton())
                }
            }.padding(.top,8).padding(.bottom,bottom+96)
        }
        .modifier(FeedInteraction(locked:locked,allowsRefresh:page.signedIn || page.notices.available || page.notices.failed,
                                  scope:page.scopeKey,model:model))
        .safeAreaInset(edge:.top,spacing:0) {
            ScrollView(.horizontal,showsIndicators:false) {
                HStack(spacing:8) {
                    ForEach(["Все","Комментарии","Упоминания"],id:\.self) { title in
                        Button { filter = title } label: {
                            Text(title).font(.subheadline.bold()).lineLimit(1)
                                .padding(.horizontal,12).frame(height:34)
                                .foregroundColor(filter == title ? Color(uiColor:.systemBackground) : .primary)
                                .background(filter == title ? Color.primary : Color.clear,in:Capsule())
                                .controlGlass(Capsule())
                                .frame(minHeight:44)
                        }.buttonStyle(.plain).accessibilityAddTraits(filter == title ? .isSelected : [])
                    }
                }.padding(.horizontal,16)
            }.sectionStrip().frame(height:48).contentShape(Rectangle())
            .background(Color(uiColor:.systemBackground))
            .background(GeometryReader { geo in
                Color.clear.preference(key:SectionStripBounds.self,value:[page.scopeKey:geo.frame(in:.global)])
            })
        }
    }

    private var messages: some SwiftUI.View {
        let inbox = page.notices
        let rows = inbox.rows.filter { filter == "Все" || (filter == "Комментарии" ? $0.comment : $0.mention) }
        return VStack(alignment:.leading,spacing:14) {
            if inbox.loading && rows.isEmpty {
                LoadingGlass()
            } else if inbox.failed {
                EmptyView() // The shell presents the error outside the lazy stack.
            } else if inbox.available {
                if rows.isEmpty {
                    Text("Нет новых уведомлений в этом разделе").foregroundColor(.secondary)
                }
                ForEach(rows,id:\.key) { row in
                    HStack(alignment:.top,spacing:12) {
                        Artwork(source:row.avatar,avatar:true,fallback:row.text)
                            .frame(width:38,height:38).clipShape(Circle())
                        VStack(alignment:.leading,spacing:4) {
                            Text(row.text).font(.subheadline)
                            if !row.time.isEmpty { Text(row.time).font(.caption).foregroundColor(.secondary) }
                        }
                    }.accessibilityElement(children:.combine)
                }
            } else if !page.signedIn {
                Text("Авторизуйтесь для ленты уведомлений")
                    .foregroundColor(.secondary).accessibilityIdentifier("notifications.unavailable")
            } else {
                Text("Для ответов на комментарии и упоминаний войдите на YouTube в настройках.")
                    .foregroundColor(.secondary).font(.subheadline)
            }
            if filter == "Все" && page.signedIn {
                Text("Новые видео из подписок YouTube").font(.caption).foregroundColor(.secondary)
                if page.loading && page.rows.isEmpty { LoadingGlass() }
                if !page.loading && page.rows.isEmpty && page.message.isEmpty {
                    Text("В подписках пока нет публикаций").foregroundColor(.secondary)
                }
            }
        }.padding(.horizontal,16)
    }

    @ViewBuilder private var uploads: some SwiftUI.View {
        let rows = page.rows.sorted { $0.published > $1.published }
        ForEach(Array(rows.enumerated()),id:\.element.key) { index, row in
            let day = CardText.day(row)
            if index == 0 || CardText.day(rows[index-1]) != day {
                Text(day).font(.subheadline.bold()).foregroundColor(.secondary)
                    .padding(.horizontal,16).padding(.top,16).padding(.bottom,5)
            }
            publication(row)
        }
        ForEach(page.items.filter { ["LOAD_MORE","RETRY","REFRESH"].contains($0.action) },id:\.action) { item in
            Button(labels[item.action] ?? item.action) { model.perform(item) }
                .frame(maxWidth:.infinity,minHeight:44).buttonStyle(RCButton())
        }
    }

    private func publication(_ row:AppleCard) -> some SwiftUI.View {
        let play = page.action("PLAY",row.key)
        let channel = page.action("OPEN_CHANNEL",row.channelKey)
        let preview = min(128,width*0.26)
        return HStack(alignment:.top,spacing:0) {
            Button { model.perform(play) } label: {
                HStack(alignment:.top,spacing:9) {
                    Artwork(source:row.avatarURL,avatar:true,fallback:row.author)
                        .frame(width:34,height:34).clipShape(Circle())
                    VStack(alignment:.leading,spacing:3) {
                        Text(row.author).font(.subheadline.bold()).lineLimit(1)
                        Text("Загружено видео «"+row.title+"»").font(.subheadline).lineLimit(2)
                        Text(CardText.detail(row.published)).font(.caption).foregroundColor(.secondary)
                    }.frame(maxWidth:.infinity,alignment:.leading)
                    Artwork(demoKey:row.key,source:row.imageURL).frame(width:preview,height:preview*9/16)
                        .playbackProgress(row.progress)
                        .snakeCorners()
                }.multilineTextAlignment(.leading).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(play == nil)
            if channel != nil || play != nil {
                Menu {
                    if let channel { Button("Открыть канал") { model.perform(channel) } }
                    if let play { Button("Смотреть") { model.perform(play) } }
                } label: {
                    Image(systemName:"ellipsis").frame(width:44,height:44)
                }.accessibilityLabel("Ещё")
            }
        }.padding(.leading,14).padding(.vertical,11)
    }
}

private struct PlayerSettings: UIViewRepresentable {
    let model: Presentation
    @SwiftUI.Binding var presenting: Bool

    final class Gear: UIButton {
        var shown: ((Bool) -> Void)?
        override func contextMenuInteraction(_ interaction:UIContextMenuInteraction,
                willDisplayMenuFor configuration:UIContextMenuConfiguration, animator:UIContextMenuInteractionAnimating?) {
            super.contextMenuInteraction(interaction,willDisplayMenuFor:configuration,animator:animator)
            shown?(true)
        }
        override func contextMenuInteraction(_ interaction:UIContextMenuInteraction,
                willEndFor configuration:UIContextMenuConfiguration, animator:UIContextMenuInteractionAnimating?) {
            super.contextMenuInteraction(interaction,willEndFor:configuration,animator:animator)
            shown?(false)
        }
    }

    func makeUIView(context:Context) -> Gear {
        let button = Gear(type:.custom)
        button.setImage(UIImage(systemName:"gearshape.fill"),for:.normal)
        button.tintColor = .white
        button.accessibilityLabel = "Настройки плеера"
        button.accessibilityIdentifier = "player.settings"
        button.showsMenuAsPrimaryAction = true
        button.menu = UIMenu(children:[UIDeferredMenuElement.uncached { [weak model, weak button] complete in
            guard let model, let page = model.page else { complete([]); return }
            complete(Self.elements(page,model) + [UILayoutTelemetry.menu(in:button?.window)])
        }])
        return button
    }

    func updateUIView(_ button:Gear, context:Context) {
        button.shown = { presenting = $0 }
    }

    @MainActor private static func elements(_ page:ApplePage,_ model:Presentation) -> [UIMenuElement] {
        let menu = page.playerMenu
        var result = [UIMenuElement]()
        func option(_ item:AppleItem,_ title:String,_ value:String,_ checked:Bool) -> UIAction {
            UIAction(title:title,state:checked ? .on : .off) { [weak model] _ in
                guard let model, let current = model.page, current.sessionKey == page.sessionKey,
                      current.viewedKey == page.viewedKey, let live = current.action(item.action),
                      live.sameCommand(other:item) else { return }
                model.perform(live,text:value)
            }
        }
        func choices(_ title:String,_ action:String,_ symbol:String,_ values:[(String,String,Bool)]) {
            guard let item = page.action("MEDIA."+action), !values.isEmpty else {
                result.append(UIAction(title:title,image:UIImage(systemName:symbol),attributes:.disabled) { _ in })
                return
            }
            let children = values.map { option(item,$0.0,$0.1,$0.2) }
            let value = values.first { $0.2 }?.0 ?? ""
            let submenu = UIMenu(title:value.isEmpty ? title : title+" · "+value,image:UIImage(systemName:symbol),children:children)
            result.append(submenu)
        }
        choices("Скорость","RATE","speedometer",(1...8).map { i in
            let speed = Double(i)/4
            return (String(format:"%g×",speed),String(speed),menu.rate == speed)
        })
        choices("Качество","QUALITY","slider.horizontal.3",menu.qualities.map { ($0,$0,$0 == menu.quality) })
        choices("Аудиодорожка","AUDIO_TRACK","waveform",menu.audioTracks.map { ($0,$0,$0 == menu.audio) })
        choices("Субтитры","CAPTIONS","captions.bubble",([""]+menu.captionTracks).map {
            ($0.isEmpty ? "Выкл." : $0,$0,$0 == menu.subtitles)
        })
        choices("Таймер сна","SLEEP","moon",[0,-1,5,10,15,30,45,60].map { n in
            let label = n == 0 ? "Выкл." : (n == -1 ? "До конца ролика" : String(n)+" мин")
            return (label,String(n),Int(page.sleepMinutes) == n)
        })
        if let mute = page.action("MEDIA.MUTE") { result.append(option(mute,"Без звука",String(!menu.muted),menu.muted)) }
        if let repeatItem = page.action("MEDIA.REPEAT") { result.append(option(repeatItem,"Повтор ролика","",page.repeatItem)) }
        if let auto = page.action(page.shorts ? "MEDIA.AUTO_SHORT" : "AUTOPLAY") {
            result.append(option(auto,"Автопереход","",auto.checked))
        }
        if page.watch && page.canMinimize, let stop = page.action("STOP") { result.append(option(stop,"Остановить","",false)) }
        if let pip = page.action("MEDIA.SYSTEM_PIP") { result.append(option(pip,"Картинка в картинке","",false)) }
        return result
    }
}

private struct Preferences: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let top, bottom: CGFloat
    @State private var selected = ShortsPlacement.saved
    @State private var pending: ShortsPlacement?
    @State private var saveFailed = false
    @State private var confirmPlacement = false
    private func applyPlacement(_ now:Bool) {
        guard let choice = pending else { return }
        if model.emulating {
            selected = choice
            model.placement = choice
            pending = nil
            return
        }
        guard choice.store(), ShortsPlacement.saved == choice else { saveFailed = true; return }
        selected = choice
        if now { model.placement = ShortsPlacement.saved }
        pending = nil
    }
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
            SwiftUI.Section(header:Text("Воспроизведение"),footer:Text("Если YouTube обозначил оригинальную дорожку или её язык, плеер выберет её при открытии видео. Дорожку можно сменить в меню плеера.")) {
                if let mode = page.action("MEDIA.BACKGROUND_MODE") {
                    Picker("При сворачивании",selection:SwiftUI.Binding(get:{ page.backgroundMode },
                        set:{ model.perform(mode,text:$0) })) {
                        Text("Звук").tag("AUDIO")
                        if page.canPip { Text("Картинка в картинке").tag("PIP") }
                        Text("Пауза").tag("PAUSE")
                    }
                }
                ForEach(page.items.filter { ["AUTOPLAY","PIP_ENABLED","MEDIA.AUTO_SHORT","MEDIA.ORIGINAL_AUDIO"].contains($0.action) && $0.group == "SETTINGS" },id:\.action) { item in
                    Toggle(isOn:SwiftUI.Binding(get:{ item.checked },set:{ newValue in
                        if newValue != item.checked { model.perform(item) }
                    })) {
                        Label(labels[item.action] ?? item.action,
                              systemImage:item.action == "AUTOPLAY" ? "play.circle" : "pip")
                    }
                }
            }
            SwiftUI.Section(header:Text("Лента"),footer:Text("Показываем исходные названия, когда YouTube их предоставляет. Для дополнительных данных нужен вход в Google.")) {
                if let titles = page.action("FEED.ORIGINAL_TITLES") {
                    Toggle("Оригинальные названия видео",isOn:SwiftUI.Binding(get:{ titles.checked },set:{ value in
                        if titles.checked != value { model.perform(titles) }
                    }))
                }
                if let clear = page.action("FEED.CLEAR_BLOCKED"), clear.checked {
                    Button("Разблокировать все каналы в Liquid Snake") { model.perform(clear) }
                }
            }
            SwiftUI.Section(header:Text("Интерфейс")) {
                if let action = model.emulatorAction {
                    Button(action:action) {
                        Label(model.emulating ? "Выйти из эмулятора" : "Эмулятор интерфейса",
                              systemImage:model.emulating ? "xmark.circle" : "iphone")
                    }.accessibilityIdentifier("settings.emulator")
                    if !model.emulating {
                        Text("Проверьте интерфейс на примерах без сети. Кнопку «Демо» можно передвигать. Нажмите её для выхода.")
                            .font(.footnote).foregroundColor(.secondary)
                    }
                }
                Picker("Кнопки Shorts",selection:SwiftUI.Binding(get:{ selected },set:{ choice in
                    guard choice != selected else { return }
                    saveFailed = false
                    pending = choice
                    if model.emulating || choice == model.placement { applyPlacement(false) }
                    else { confirmPlacement = true }
                })) {
                    ForEach(ShortsPlacement.allCases,id:\.rawValue) { option in Text(option.title).tag(option) }
                }.pickerStyle(.menu).accessibilityIdentifier("placement.picker")
                if model.emulating {
                    Text("В демо изменения действуют до выхода.").font(.footnote).foregroundColor(.secondary)
                } else if selected == model.placement {
                    Text("Потребуется перезапуск").font(.footnote).foregroundColor(.secondary)
                } else {
                    Text("Применится после перезапуска. Сейчас — "+model.placement.title).font(.footnote)
                    Button("Перезапустить сейчас") { pending = selected; applyPlacement(true) }
                }
            }
            .onAppear { if model.emulating { selected = model.placement } }
            SwiftUI.Section(header:Text("Аккаунт Google"),footer:Text("Google используется для метаданных роликов и подписок. Для действий потребуется отдельное согласие.")) {
                if model.emulating {
                    Text("Вход в Google отключён в демо-режиме.")
                } else if page.accountState == "BUSY" {
                    ProgressView("Проверка аккаунта").padding(12)
                } else if let login = page.action("NET.SIGN_IN") {
                    Text(accountMessage).foregroundColor(.secondary)
                    Button(page.signedIn ? "Сменить аккаунт" : "Войти через Google") { model.perform(login) }
                    if let logout = page.action("NET.SIGN_OUT") {
                        Button("Выйти на этом устройстве",role:.destructive) {
                            model.confirmation = .init(command:logout,title:"Выйти из Google на этом устройстве?",
                                                       button:"Выйти")
                        }
                    }
                } else {
                    Text("Для этой подписи нет зарегистрированного клиента Google или схемы возврата.").foregroundColor(.secondary)
                    Text(Bundle.main.bundleIdentifier ?? "ID недоступен").font(.footnote.monospaced()).textSelection(.enabled)
                }
            }
            if !model.emulating, let source = page.action("NET.HOME_SOURCE"), !source.sourceValue.isEmpty {
                SwiftUI.Section(header:Text("Вход на YouTube"),footer:Text(
                    "После входа окно закроется автоматически. Главная и Shorts используют одну веб-сессию. Доступ к аккаунту Google настраивается отдельно.")) {
                    if page.homeExpired || page.shortsExpired {
                        Text("Сессия истекла. Войдите на сайт заново.").foregroundStyle(.secondary)
                    }
                    Button {
                        model.perform(source,text:"login\n"+source.sourceValue)
                    } label: {
                        Label {
                            VStack(alignment:.leading,spacing:3) {
                                Text("Войти на YouTube")
                                Text(source.sourceValue).font(.footnote).foregroundStyle(.secondary)
                            }
                        } icon: { Image(systemName:"globe") }
                    }.accessibilityIdentifier("source.login")
                    Button("Очистить веб-сессию",role:.destructive) {
                        model.confirmation = .init(command:source,title:"Выйти из YouTube для Главной и Shorts?",
                            button:"Очистить",message:"Доступ Google и гостевая сессия сохранятся.",input:"clear\n")
                    }
                }
            }
            if !model.emulating && page.action("SUPERVISOR.EXPORT") != nil {
                SwiftUI.Section {
                    Button { model.logs.history() } label: {
                        Label("Диагностика",systemImage:"waveform.path.ecg")
                    }.accessibilityIdentifier("settings.diagnostics")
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
        .confirmationDialog("Применить расположение «"+(pending?.title ?? "")+"»?",
                            isPresented:$confirmPlacement,titleVisibility:.visible) {
            Button("Перезапустить сейчас") { applyPlacement(true) }
            Button("Позже") { applyPlacement(false) }
            Button("Отмена",role:.cancel) { pending = nil }
        } message: {
            Text("Интерфейс перезапустится, воспроизведение продолжится.")
        }
        .alert("Не удалось сохранить расположение",isPresented:$saveFailed) {
            Button("Повторить") { applyPlacement(false) }
            Button("Отмена",role:.cancel) { pending = nil }
        }
    }
}

private struct ShelfMarker: PreferenceKey {
    static var defaultValue: [String:CGFloat] = [:]
    static func reduce(value:inout [String:CGFloat], nextValue:() -> [String:CGFloat]) {
        value.merge(nextValue(),uniquingKeysWith:{ _,next in next })
    }
}

private enum DetailPanel: String, Identifiable {
    case comments = "Комментарии"
    case shortDetails = "Описание Shorts"
    case share = "Поделиться"
    var id: String { rawValue }
}

struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems:[url],applicationActivities:nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

// Keep the complete discussion mounted while it leaves the screen. Sending
// CLOSE_COMMENTS earlier would replace the text during the slide.
private struct BroadcastChat:SwiftUI.View {
    @ObservedObject var model:Presentation
    @State private var draft = ""
    @State private var pending:AppleItem?
    @State private var confirmed = ""
    @FocusState private var editing:Bool

    private func chatConfirmation(_ page:ApplePage) -> ScreenAlert? {
        guard let command = pending, page.action("NET.CHAT_MESSAGE")?.sameCommand(other:command) == true else { return nil }
        let text = confirmed
        return ScreenAlert(title:"Отправить в публичный чат YouTube?",message:text,actions:[
            .init("Отправить") { pending = nil; model.perform(command,text:text) },
            .init("Отмена",.cancel) { pending = nil }
        ])
    }

    var body:some SwiftUI.View {
        if let page = model.page, page.chatOpen {
            VStack(spacing:10) {
                HStack {
                    Text("Чат трансляции").font(.headline)
                    Spacer()
                    Glyph(name:"xmark",title:"Закрыть чат") { model.perform(page.action("FEED.CLOSE_CHAT")) }
                }
                if page.chatError.isEmpty && page.chatLines.isEmpty {
                    if page.action("NET.CHAT_MESSAGE") == nil { LoadingGlass() }
                    else { Text("Сообщений пока нет").foregroundColor(.secondary) }
                }
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment:.leading,spacing:10) {
                            ForEach(page.chatLines,id:\.key) { line in
                                (Text(line.author+"  ").bold().foregroundColor(.secondary) + Text(line.text))
                                    .frame(maxWidth:.infinity,alignment:.leading).id(line.key)
                            }
                        }
                    }
                    .onChange(of:page.chatLines.last?.key) { key in
                        if let key, !editing { proxy.scrollTo(key,anchor:.bottom) }
                    }
                }
                if let send = page.action("NET.CHAT_MESSAGE") {
                    HStack {
                        TextField("Сообщение",text:$draft).focused($editing)
                            .padding(.horizontal,12).frame(minHeight:44).controlGlass(Capsule())
                        Glyph(name:"arrow.up",title:"Проверить сообщение") {
                            confirmed = draft.trimmingCharacters(in:.whitespacesAndNewlines)
                            editing = false
                            pending = send
                        }.disabled(draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || draft.utf16.count > 200)
                    }
                }
            }.padding(16).background(Color(uiColor:.systemBackground))
            .screenAlert(chatConfirmation(page),message:page.chatError)
            .onChange(of:page.chatSent) { _ in
                if draft.trimmingCharacters(in:.whitespacesAndNewlines) == confirmed { draft = "" }
            }
        }
    }
}

private struct PlaylistNotice:PreferenceKey {
    static let defaultValue = ""
    static func reduce(value:inout String,nextValue:() -> String) {
        let next = nextValue()
        if !next.isEmpty { value = next }
    }
}

private struct PlaylistPanel: SwiftUI.View {
    let page:ApplePage
    let list:PlaylistWindow
    let model:Presentation
    let height:CGFloat
    let bottom:CGFloat
    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body:some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.playlist)
        let rows = list.entries
        let position = list.position
        // The provider's global index is a row ID, not an offset into this window.
        let target:Int32? = position.index >= 0 && position.index < position.length &&
            rows.contains(where:{ $0.index == position.index }) ? position.index : nil
        VStack(spacing:0) {
            Divider()
            Button {
                withAnimation(reduced ? nil : NavigationMotion.spring) { expanded.toggle() }
            } label: {
                HStack(spacing:12) {
                    Image(systemName:"list.bullet.rectangle")
                    Text(list.title.isEmpty ? "Плейлист" : list.title).font(.headline).lineLimit(1)
                    Spacer(minLength:4)
                    if let target {
                        Text("\(Int(target) + 1) / \(position.length)").font(.subheadline.monospacedDigit())
                            .foregroundColor(.secondary)
                    }
                    Image(systemName:expanded ? "chevron.down" : "chevron.up").dockSymbol()
                }.padding(.horizontal,16).frame(minHeight:54).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("watch.playlist")
                .accessibilityValue(expanded ? "Развёрнут" : "Свёрнут")
            if expanded {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing:2) {
                            if rows.isEmpty {
                                Text("Нет доступных видео").foregroundColor(.secondary).padding()
                            }
                            ForEach(rows,id:\.index) { row in
                                let selected = row.index == target
                                let command = page.action("MEDIA.PLAYLIST_ITEM",String(row.index))
                                let number = Int(row.index) + 1
                                Button { model.perform(command) } label: {
                                    HStack(spacing:10) {
                                        if selected {
                                            Image(systemName:"play.fill").foregroundColor(.accentColor).frame(width:30)
                                        } else {
                                            Text(String(number)).font(.caption.monospacedDigit()).frame(width:30)
                                        }
                                        Artwork(source:row.thumbnail).frame(width:88,height:50).clipped()
                                            .clipShape(ContainerRelativeShape())
                                        Text(row.title.isEmpty ? "Видео \(number)" : row.title)
                                            .font(.subheadline).lineLimit(2).multilineTextAlignment(.leading)
                                        Spacer(minLength:0)
                                    }.padding(.vertical,6).padding(.horizontal,12)
                                    .background(selected ? Color(uiColor:.secondarySystemBackground) : Color.clear)
                                    .contentShape(Rectangle())
                                }.buttonStyle(.plain).disabled(command == nil)
                                .accessibilityIdentifier("watch.playlist.item.\(row.index)")
                                .accessibilityAddTraits(selected ? .isSelected : []).id(row.index)
                            }
                        }
                    }.frame(height:height)
                    .onAppear { if let target { proxy.scrollTo(target,anchor:.center) } }
                    .onChange(of:target) { if let id = $0 { proxy.scrollTo(id,anchor:.center) } }
                }
            }
        }.padding(.bottom,bottom).background(Color(uiColor:.systemBackground))
            .preference(key:PlaylistNotice.self,value:expanded ? list.notice : "")
    }
}

private struct WatchDiscussion: SwiftUI.View {
    let model: Presentation
    var body: some SwiftUI.View {
        ReaderSheet(panel:.comments,model:model)
            .opaqueSheet()
            .accessibilityIdentifier("watch.discussion")
    }
}

private struct ReaderSheet: SwiftUI.View {
    @ObservedObject var hold = ControlHold.shared
    let panel: DetailPanel
    @ObservedObject var model: Presentation
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ""
    @State private var posted = false

    @ViewBuilder var body: some SwiftUI.View {
        if panel == .share && model.emulating {
            VStack(spacing:18) {
                Text("Отправка ссылок в демо-режиме отключена.")
                Button("Закрыть") { dismiss() }
            }.padding()
        } else if panel == .share, let source = model.page?.shareURL, let url = URL(string:source), url.scheme == "https" {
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
                    .accessibilityIdentifier(panel == .shortDetails ? "shorts.description.title" : "reader.title")
                if panel == .comments { Text(model.page?.commentCount ?? "").foregroundColor(.secondary) }
                Spacer()
                Glyph(name:"xmark",title:"Закрыть") {
                    dismiss()
                }.accessibilityIdentifier("reader.close")
            }.padding(.leading,18).padding(.trailing,8).padding(.top,12)
            Divider()
            ScrollView {
                LazyVStack(alignment:.leading,spacing:18) {
                    if let page = model.page {
                        switch panel {
                        case .shortDetails:
                            if let card = page.current {
                                HStack(spacing:12) {
                                    Artwork(demoKey:card.key,source:card.imageURL)
                                        .frame(width:55,height:80).snakeCorners()
                                    VStack(alignment:.leading,spacing:5) {
                                        if !card.title.isEmpty { Text(card.title).font(.headline) }
                                        Text(card.author).font(.subheadline).foregroundColor(.secondary)
                                    }
                                }
                            }
                            if page.detailsLoading { LoadingGlass().frame(maxWidth:.infinity) }
                            else {
                                DescriptionText(page.shortDescription.isEmpty ? "У этого Shorts нет описания" : page.shortDescription)
                                    .textSelection(.enabled).lineSpacing(3)
                            }
                        case .comments:
                            if page.commentsOpen {
                                comments(page)
                            } else if page.detailsLoading || page.action("OPEN_COMMENTS") != nil {
                                LoadingGlass().frame(maxWidth:.infinity)
                            } else {
                                Text("Комментарии к этому видео недоступны").foregroundColor(.secondary)
                            }
                        case .share: EmptyView()
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(18)
            }
        }
        .screenAlert(message:commentsError)
    }

    private var commentsError:String {
        guard panel == .comments, let page = model.page, page.commentsOpen, !page.commentsLoading else { return "" }
        return page.commentsError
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
                    if !comment.subtitle.isEmpty { Text(CardText.detail(comment.subtitle)).font(.caption).foregroundColor(.secondary) }
                }
            }
        }
        if page.commentsLoading { LoadingGlass().frame(maxWidth:.infinity) }
        else if page.commentsError.isEmpty && page.comments.isEmpty { Text("Пока нет комментариев").foregroundColor(.secondary) }
        if let more = page.action("MORE_COMMENTS") ?? page.action("RETRY_COMMENTS") {
            Button { model.perform(more) } label: { Text(labels[more.action] ?? more.action).padding(.horizontal,16).frame(minHeight:44) }.buttonStyle(RCButton())
        }
    }
}

private struct MainUI: SwiftUI.View {
    @ObservedObject var model: Presentation
    let movie: UIView
    let preview: UIView
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @StateObject private var scrub = ScrubLock()
    @ObservedObject var panelDriver: PanelDriver
    @State private var navigationBounds: CGRect = .zero
    @State private var searchFilter = "ALL"
    private var expanded:Bool {
        get { panelDriver.expanded }
        nonmutating set { panelDriver.expanded = newValue }
    }
    @State private var fullscreen = false
    @State private var absorbing = false
    @Namespace private var headerSpace
    @Namespace private var detailsZoom
    @State private var panel: DetailPanel?
    @State private var logSheet: LogRequest?
    @State private var logNotice: LogRequest?
    @State private var playlistNotice = ""
    @State private var dismissedMessage: String?
    @State private var readingVideo = ""
    @State private var watchComments = false
    @State private var descriptionExpanded = false
    @State private var draft = ""
    @FocusState private var typing: Bool
    @State private var feedMemory = FeedScrollMemory()
    @State private var shelfBookmarks: [String:String] = [:]
    @State private var translation: CGFloat = 0
    @GestureState private var edgeDragging = false
    @State private var edgeScope: String?
    @State private var sectionStrips: [String:CGRect] = [:]
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var afterPlaylistDismissal: (() -> Void)?
    @State private var relatedOpen = false
    @State private var playerOptions = false
    @State private var choosingOutput = false
    @State private var controlsHidden = false
    @State private var locked = false
    @GestureState private var touching = false
    @State private var pocket = CGPoint(x:1,y:1)
    @State private var finishing:String?
    @State private var tapped:VideoOrigin?
    @GestureState private var grab: CGPoint?
    @GestureState private var swiping = false
    @State private var slide: CGFloat = 0
    @State private var swipeBegan: Date?
    @State private var departing: CGFloat = 0
    @State private var swipeSettled = false
    @State private var leavingKey = ""
    @State private var landing = false
    @State private var landingImage: String?
    private var gestureBlocked: Bool { scrub.busy || InteractionWindow.holdingControl }
    private var pageTurn: Animation? {
        reduceMotion ? nil : NavigationMotion.spring
    }
    private var motion: Animation? { reduceMotion ? nil : NavigationMotion.selection }
    private var sign: CGFloat { direction == .rightToLeft ? -1 : 1 }

    var body: some SwiftUI.View {
        RootShellView(watch:model.page?.watch == true) { extent,top,bottom,wide,edge in
            if let page = model.page {
                layout(page,extent,top,bottom,wide,edge)
                    .onPreferenceChange(SectionStripBounds.self) { sectionStrips = $0 }
                    .offset(y:page.modal && !(page.watch && page.canMinimize) ? translation : 0)
                    .simultaneousGesture(backDrag(page,extent,top), including: page.action("BACK") == nil ? .subviews : .all)
                    .onChange(of:page.context) { context in
                        if context != "SEARCH" { typing = false }
                    }
                    .onChange(of:page.watch) { watch in
                        if !watch && watchComments { watchComments = false }
                        if watch {
                            pocket = CGPoint(x:1,y:1)
                            tapped = model.tappedVideo
                            model.tappedVideo = nil
                        } else {
                            tapped = nil
                            finishing = nil
                        }
                    }
                    .onChange(of:model.channelTarget) { key in
                        guard key != nil else { return }
                        if panel != nil { panel = nil }
                        else if watchComments { watchComments = false }
                        else { openChannel() }
                    }
                    .onChange(of:page.accountEpoch) { _ in
                        CardImage.cache.removeAllObjects()
                        feedMemory.bookmarks.removeAll()
                        shelfBookmarks.removeAll()
                        feedMemory.lastHomeEnd = ""
                    }
                    .onChange(of:page.scopeKey) { key in
                        relatedOpen = false
                        guard let page = model.page, page.scopeKey == key else { return }
                        model.playlistVideo = nil
                        if !page.showsShortPanel { expanded = false }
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
                        relatedOpen = false
                        descriptionExpanded = false
                        if watchComments && id != readingVideo { watchComments = false; readingVideo = "" }
                        model.playlistVideo = nil
                        model.channelTarget = nil
                        absorbing = false
                        if id != leavingKey || swipeBegan != nil { resetSwipe() }
                        if panel == .share || panel == .shortDetails || (panel == .comments && id != readingVideo) {
                            panel = nil
                        }
                    }
                    .onChange(of:page.commentOwner) { owner in
                        guard !watchComments && panel == nil else { return }
                        guard !owner.isEmpty, let current = model.page, current.watch, current.commentsOpen,
                              current.viewedKey == owner else { return }
                        readingVideo = owner
                        fullscreen = false
                        withAnimation(motion) { watchComments = true }
                    }
                    .onChange(of:page.action("OPEN_COMMENTS") != nil) { available in
                        if available && (panel == .comments || watchComments) { requestComments() }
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
                    .task(id:swipeSettled) { if swipeSettled { await finishSwipe() } }

            } else {
                VStack(spacing:15) {
                    if model.problem.isEmpty { LoadingGlass() }
                    else if dismissedMessage == model.problem { Text(model.problem) }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            }
        }
        .environmentObject(scrub)
        .onReceive(ControlHold.shared.$active.removeDuplicates()) { held in
            // A card replacement can cancel the timeline's drag. The window
            // still knows when the finger was lifted, even if the row is gone.
            if !held, let owner = scrub.owner { scrub.end(owner) }
        }
        .onChange(of:edgeDragging) { active in
            if !active && edgeScope != nil {
                withAnimation(motion) { translation = 0; edgeScope = nil }
            }
        }
        .onChange(of:scrub.busy) { active in
            guard active else { return }
            edgeScope = nil
            translation = 0
            if departing == 0 && slide != 0 { cancelSwipe() }
        }
        .sheet(isPresented:SwiftUI.Binding(get:{model.page?.chatOpen == true},set:{ visible in
            if !visible { model.perform(model.page?.action("FEED.CLOSE_CHAT")) }
        }),onDismiss:resumeLogSheet) {
            BroadcastChat(model:model).opaqueSheet()
        }
        .sheet(isPresented:SwiftUI.Binding(get:{ model.playlistVideo != nil },set:{ if !$0 { model.playlistVideo = nil } }),onDismiss:{
            let resume = afterPlaylistDismissal
            afterPlaylistDismissal = nil
            resume?()
            resumeLogSheet()
        }) {
            if let page = model.page, model.playlistVideo != nil { SavePlaylist(page:page,model:model,afterDismiss:$afterPlaylistDismissal).opaqueSheet() }
        }
        .onPreferenceChange(PlaylistNotice.self) { playlistNotice = $0 }
        .screenAlert(warnings,message:screenMessage)
        .onChange(of:confirmationExpired) { if $0 { model.confirmation = nil } }
        .onChange(of:warningMessage) { _ in dismissedMessage = nil }
        .onReceive(model.logs.$next) { next in
            logNotice = next
            if let next, next.failure == nil, canPresentAlert { logSheet = next }
        }
        .onChange(of:playerOptions) { if !$0 { controlsHidden = false; resumeLogSheet() } }
        .onChange(of:choosingOutput) { if !$0 { resumeLogSheet() } }
        .sheet(item:$logSheet,onDismiss:{
            if logNotice?.failure != nil { dismissedMessage = warningMessage }
            model.logs.consume()
        }) { request in
            LogSheet(logs:model.logs,request:request,page:model.page) { item,text in
                model.perform(item,text:text)
            }.opaqueSheet()
        }
        .sheet(isPresented:$relatedOpen,onDismiss:resumeLogSheet) {
            if let page = model.page, page.watch {
                if #available(iOS 16.4,*) {
                    relatedVideos(page).presentationBackground(.regularMaterial)
                        .presentationDragIndicator(.visible)
                } else { relatedVideos(page).background(.regularMaterial) }
            }
        }
        .sheet(isPresented:$watchComments,onDismiss:{ closeReader(); resumeLogSheet() }) {
            WatchDiscussion(model:model)
        }
        .sheet(item:$panel,onDismiss:{
            closeReader()
            resumeLogSheet()
        }) { item in
            let reader = ReaderSheet(panel:item,model:model).id(item)
                .opaqueSheet(item == .shortDetails ? .secondarySystemBackground : .systemBackground)
            if #available(iOS 18.0,*), item == .shortDetails && !reduceMotion {
                reader.navigationTransition(.zoom(sourceID:"shortDetails",in:detailsZoom))
            } else { reader }
        }
    }

    private var canPresentAlert:Bool {
        panel == nil && !watchComments && !relatedOpen && logSheet == nil &&
            model.playlistVideo == nil && model.page?.chatOpen != true && !playerOptions && !choosingOutput
    }

    private func resumeLogSheet() {
        if canPresentAlert, let next = model.logs.next, next.failure == nil { logSheet = next }
    }

    private var screenMessage:String {
        guard canPresentAlert, let page = model.page else { return "" }
        if page.context == "NOTIFICATIONS", page.notices.failed,
           !page.notices.loading || !page.notices.rows.isEmpty {
            return "Не удалось загрузить уведомления YouTube. Проверьте вход на YouTube и обновите список."
        }
        return page.watch && page.playlistPage != nil ? playlistNotice : ""
    }

    private var warningMessage:String {
        model.problem.isEmpty ? (model.page?.message ?? "") : model.problem
    }

    private var confirmationExpired:Bool {
        guard let confirmation = model.confirmation else { return false }
        return model.page?.items.contains { $0.sameCommand(other:confirmation.command) } != true
    }

    private var warnings:ScreenAlert? {
        guard canPresentAlert else { return nil }
        if let confirmation = model.confirmation, !confirmationExpired {
            return ScreenAlert(title:confirmation.title,message:confirmation.message,actions:[
                .init(confirmation.button,.destructive) {
                    guard model.confirmation?.command.sameCommand(other:confirmation.command) == true else { return }
                    model.confirmation = nil
                    model.perform(confirmation.command,text:confirmation.input)
                },
                .init("Отмена",.cancel) { model.confirmation = nil }
            ])
        }
        if let request = logNotice, let event = request.failure {
            return failureAlert(request,event)
        } else if model.page?.action("NET.SOURCE_LOGIN") != nil {
            return ScreenAlert(title:"Сессия YouTube истекла",
                message:"Войдите для Главной и Shorts. Если отложить вход, на Главной появятся подписки.",
                actions:[
                    .init("Войти заново") { model.perform(model.page?.action("NET.SOURCE_LOGIN")) },
                    .init("Позже",.cancel) { model.perform(model.page?.action("NET.SOURCE_LATER")) }
                ])
        } else if model.signInNeeded {
            return signInAlert
        } else if !warningMessage.isEmpty && warningMessage != dismissedMessage {
            return ScreenAlert(title:"Liquid Snake",message:warningMessage,actions:[
                .init("ОК") { dismissedMessage = warningMessage }
            ])
        }
        return nil
    }

    private var signInAlert:ScreenAlert {
        var actions = [ScreenAlert.Action]()
        if let settings = model.page?.action("SELECT_ROOT","SETTINGS") {
            actions.append(.init("Открыть настройки") { model.signInNeeded = false; model.perform(settings) })
        }
        actions.append(.init("Закрыть",.cancel) { model.signInNeeded = false })
        return ScreenAlert(title:"Нужен вход в Google",
            message:"Войдите в Google для оценок, подписок и сохранения видео.",actions:actions)
    }

    private func failureAlert(_ request:LogRequest,_ event:TraceEvent) -> ScreenAlert {
        let finish: @MainActor () -> Void = {
            dismissedMessage = warningMessage
            model.logs.consume()
        }
        var actions = [ScreenAlert.Action]()
        if let original = request.retry, let current = model.page?.action("RETRY_PLAYBACK"),
           current.sameCommand(other:original), model.logs.state?.alert?.errorId == event.errorId {
            actions.append(.init("Повторить") { finish(); model.perform(current) })
        }
        let playback = request.retry != nil || model.logs.state?.current.events.contains(where:{
            $0.trace == event.trace && $0.generation != nil
        }) == true
        if playback && !event.summary.isEmpty {
            actions.append(.init("Скопировать диагностику") {
                UIPasteboard.general.string = event.summary
                finish()
            })
        }
        actions.append(.init("Подробнее") { logSheet = request })
        actions.append(.init("Закрыть",.cancel,finish))
        return ScreenAlert(title:playback ? "Ошибка воспроизведения" : "Не удалось завершить действие",
            message:warningMessage.isEmpty ? event.summary : warningMessage,actions:actions,requestID:request.id)
    }
    private func openChat(_ page:ApplePage) {
        if page.signedIn { model.perform(page.action("FEED.OPEN_CHAT")) }
        else { model.signInNeeded = true }
    }

    private func openComments(_ page:ApplePage) {
        guard !scrub.busy, let current = model.page, current.scopeKey == page.scopeKey,
              !current.viewedKey.isEmpty, current.viewedKey == page.viewedKey else { return }
        readingVideo = current.viewedKey
        if current.watch {
            guard !watchComments else { return }
            fullscreen = false
            withAnimation(motion) { watchComments = true }
        } else { panel = .comments }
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
        let full = (fullscreen || wide) && page.watch && !watchComments
        let mini = !page.watch && !short && page.action("EXPAND") != nil
        let canHide = !playerOptions && !choosingOutput && !page.chatOpen && !relatedOpen && shown && !mini && page.action("PAUSE") != nil && !page.buffering && !voiceOver
        let visible = !canHide || !controlsHidden || page.paused || page.buffering
        let panelMetrics = PanelMetrics(availableWidth:size.width)
        let panelTop = panelMetrics.baseline + (expanded
            ? panelMetrics.rise + panelMetrics.rowHeight/2 : panelMetrics.compactHeight/2)
        let dock: CGFloat = page.showsShortPanel ? panelTop : short ? 52 : panelMetrics.dockHeight
        let ratio = model.videoAspect > 0 && model.videoAspect.isFinite ? model.videoAspect : 16.0/9.0
        let maxWidth = min(244,max(1,size.width-24))
        let maxHeight = min(284,max(1,size.height-top-bottom-dock-24))
        let miniWidth = min(maxWidth,maxHeight*ratio)
        let underneath = page.watch ? model.beneathWatch : (short ? nil : page)
        let progress: CGFloat = page.watch && page.canMinimize && !full && !reduceMotion
            ? min(1,translation/max(180,size.height*0.42)) : 0
        let regularWidth = size.width
        let available = max(0,size.height-top)
        let regularHeight = min(watchComments ? available*0.47 : available,regularWidth*9/16)
        let width = mini ? miniWidth : regularWidth
        let height: CGFloat = clip || full ? size.height : mini ? miniWidth/ratio : page.watch ? regularHeight : 0
        let underDock = underneath?.roots.isEmpty == false && !typing
        let travel = CGSize(width:max(0,size.width-miniWidth-24),
                            height:max(0,size.height-miniWidth/ratio-top-bottom-(underDock ? panelMetrics.dockHeight : 0)-24))
        let origin = CGPoint(x:12+pocket.x*travel.width,y:top+12+pocket.y*travel.height)
        let playerTop: CGFloat = clip || full ? 0 : mini ? origin.y : top
        let target = CGRect(x:0,y:top,width:regularWidth,height:regularHeight)
        let source = page.watch && !reduceMotion ? (tapped ?? model.tappedVideo) : nil
        let fallbackBar = CGRect(x:(size.width-panelMetrics.glassWidth)/2,
                                 y:size.height-bottom-panelMetrics.dockHeight,
                                 width:panelMetrics.glassWidth,height:panelMetrics.glassHeight)
        let bar = !navigationBounds.isEmpty && navigationBounds.maxY <= size.height + 1 &&
            abs(navigationBounds.midX-size.width/2) < 2 ? navigationBounds : fallbackBar
        let miniRect = CGRect(origin:origin,size:CGSize(width:miniWidth,height:miniWidth/ratio))
        let flight = WatchFlight(source:source?.rect ?? target,target:target,mini:miniRect,bar:bar,screen:size)
        let watching = page.watch && !full
        let backdrop = model.channelBackdrop(for:page)
        return WatchStage(flight:flight,watching:watching,time:page.watch ? 1 : 0,shrink:progress) { sample in
            if let card = backdrop {
                Artwork(demoKey:card.key,source:card.imageURL).frame(width:size.width,height:size.height)
                    .background(Color.black).clipped().zIndex(0.1)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
            ZStack {
                if let base = underneath {
                    hierarchy(base,size,top,bottom)
                        .opacity(watching ? Double(sample.backdropOpacity) : 1)
                        .allowsHitTesting(!page.watch && !full && !scrub.busy && edgeScope == nil)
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
                    ZStack(alignment:.bottom) {
                        feed(page,size.width,top:top,bottom:bottom)
                            .safeAreaInset(edge:.bottom,spacing:0) {
                                if let list = page.playlistPage, !watchComments {
                                    PlaylistPanel(page:page,list:list,model:model,
                                                  height:max(90,(size.height-height-top-bottom-58)*0.72),bottom:bottom)
                                        .id(list.position.id)
                                }
                            }
                            .allowsHitTesting(!watchComments && edgeScope == nil).accessibilityHidden(watchComments)
                    }.clipped()
                }
                .allowsHitTesting(!scrub.busy && edgeScope == nil)
                .modifier(WatchPanel(flight:flight,sample:sample))
                .zIndex(1)
            }
            // Move the same movie view in every mode. Only its bounds change.
            PlayerOverlayLayer(page:page,movie:movie,preview:preview,previewKey:model.previewKey,
                     width:width,height:height,short:clip,mini:mini,shown:shown,full:full,
                     reservedBottom:page.showsShortPanel ? dock+bottom : 0,
                     offset:clip && !reduceMotion && !landing ? slide : 0,landing:landing,landingImage:landingImage,
                     next:clip ? neighbour(page,forward:true) : nil,previous:clip ? neighbour(page,forward:false) : nil,
                     poster:source?.key == page.viewedKey ? source?.image : nil,shortDrag:shortDrag(page,height:height),move:moveMini(travel),model:model,locked:$locked,
                tap:{
                    guard !gestureBlocked else { return }
                    if mini { expandMini(page,from:miniRect) }
                    else if short, page.playingShort, page.pendingKey.isEmpty, page.activeKey == page.viewedKey {
                        model.perform(page.action(page.playing ? "PAUSE" : "RESUME"))
                    }
                    else if canHide { withAnimation(motion) { controlsHidden.toggle() } }
                }, extras:{
                    if clip && (!page.shareURL.isEmpty || !page.viewedKey.isEmpty) && slide == 0 && departing == 0 {
                        if page.modal {
                            shortActions(page).allowsHitTesting(!scrub.busy)
                                .padding(.bottom,bottom+dock+16).padding(.trailing,16)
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
                .clipShape(RoundedRectangle(cornerRadius:mini ? WatchFlight.miniRadius :
                    watching ? flight.videoRadius(sample) : 0,style:.continuous))
                .modifier(WatchVideoFlight(target:target,video:watching ? sample.video : target))
                .offset(x:mini ? origin.x : 0,y:playerTop)
                // Closing has no destination frame. Never interpolate back to the watch origin.
                .opacity(mini || clip || page.watch ? 1 : 0)
                .allowsHitTesting(mini || clip || page.watch)
                .accessibilityHidden(!mini && !clip && !page.watch)
                .zIndex(short ? 0 : 2)
                .animation(nil,value:short)
                .animation(nil,value:clip)

            if short {
                if page.showsShortPanel && expanded && !clip {
                    Color.clear.contentShape(Rectangle())
                        .gesture(shortDrag(page,height:size.height))
                        .accessibilityHidden(true)
                }
                VStack(spacing:0) {
                    shortHeader(page).modifier(ContextVisibility())
                    status(page)
                    Spacer(minLength:0)
                    if !clip {
                        if page.loading || page.buffering {
                            LoadingGlass()
                        } else { footer(page) }
                        Spacer(minLength:0)
                    }
                    Color.clear.frame(height:dock).allowsHitTesting(false).accessibilityHidden(true)
                }
                .padding(.top,top).padding(.bottom,bottom)
                .frame(width:size.width,height:size.height)
            }
            if let base = short ? page : underneath, !full && !base.roots.isEmpty {
                NavigationBarLayer(size:size,bottom:bottom,opacity:watching ? sample.dockOpacity : 1) {
                    ShortsPanel(page:base,model:model,width:size.width,roots:base.roots,
                            availableHeight:size.height,safeBottom:bottom,
                            comments:{ openComments(page) },share:{ panel = .share },
                            showDescription:{ panel = .shortDetails },typing:typing,expanded:$panelDriver.expanded,absorbing:$absorbing,namespace:detailsZoom,driver:panelDriver)
                }
                    .allowsHitTesting(!page.watch && edgeScope == nil).accessibilityHidden(page.watch)
                    .zIndex(short ? 3 : 0.5)
                    .transition(.identity)
            }
        }
        .animation(watching && !reduceMotion ? .timingCurve(0.38,0,0.25,1,duration:0.38) : nil,value:page.watch)
        .frame(width:size.width,height:size.height,alignment:.topLeading)
        .background((short || full) ? Color.black : Color(uiColor:.systemBackground))
        .environment(\.colorScheme,(short || full) ? .dark : colorScheme)
        .modifier(ShellChrome(shorts:short,scrubbing:scrub.busy,
                              description:panel == .shortDetails || (short ? absorbing : page.watch && descriptionExpanded && !full),
                              fullscreen:full))
        .onPreferenceChange(NavigationBounds.self) { rect in
            if !page.watch && !short && !typing && !rect.isEmpty && rect != navigationBounds {
                navigationBounds = rect
            }
        }
        .animation(motion,value:typing)
        .animation(reduceMotion ? nil : NavigationMotion.spring,value:page.context == "SHORT_VIEW")
        .onChange(of:canHide) { if !$0 { controlsHidden = false } }
        .onChange(of:full) { if !$0 { relatedOpen = false } }
        .onChange(of:page.paused) { if $0 { locked = false; controlsHidden = false } }
        .onReceive(NotificationCenter.default.publisher(for:UIApplication.didBecomeActiveNotification)) { _ in
            if page.paused { locked = false; controlsHidden = false }
        }
        .task(id:canHide && visible && !scrub.busy && !touching && slide == 0 && !expanded ? page.activeKey : "") {
            guard canHide, visible, !scrub.busy, !touching, slide == 0, !expanded, !page.activeKey.isEmpty else { return }
            do { try await Task.sleep(nanoseconds:4_000_000_000) } catch { return }
            guard !Task.isCancelled, !playerOptions, !choosingOutput, !relatedOpen else { return }
            withAnimation(motion) { controlsHidden = true }
        }
    }

    @ViewBuilder private func status(_ page: ApplePage) -> some SwiftUI.View {
        if !page.watch && !page.shorts && page.action("EXPAND") == nil && !model.hasSurface && !page.playerItems.isEmpty {
            HStack {
                ForEach(page.playerItems,id:\.action) { item in mediaButton(item,compact:true) }
            }.frame(minHeight:44)
        }
    }

    private func hierarchy(_ base:ApplePage, _ size:CGSize, _ top:CGFloat, _ bottom:CGFloat) -> some SwiftUI.View {
        let drag = !base.modal && base.scopeKey == edgeScope ? min(size.width,translation) : 0
        let layers = model.layers(for:base).filter { !$0.shorts }
        return ZStack {
            ForEach(layers,id:\.depth) { layer in
                let front = layer.depth == base.depth
                browsing(layer,size,top,bottom)
                    .background(Color(uiColor:.systemBackground))
                    .snakeCorners(layer.depth > 0)
                    .offset(x:sign*(front ? drag : (drag-size.width)*0.27))
                    .zIndex(Double(layer.depth))
                    .allowsHitTesting(front && edgeScope == nil)
                    .accessibilityHidden(!front)
                    .transition(reduceMotion ? .identity : .move(edge:.trailing))
            }
        }
        .animation(pageTurn,value:base.depth)
    }

    private func browsing(_ page: ApplePage, _ size: CGSize, _ top: CGFloat, _ bottom: CGFloat) -> some SwiftUI.View {
        let back = page.action("BACK") != nil
        let chrome = page.context.hasPrefix("CHANNEL:") || ["HOME","SUBSCRIPTIONS","NOTIFICATIONS","LIBRARY"].contains(page.context)
        return ZStack {
            content(page,size.width,top:top,bottom:bottom)
            VStack(spacing:0) {
                if chrome {
                    Color.clear.frame(height:page.context == "HOME" || page.context == "SUBSCRIPTIONS" ? 102 : 56)
                        .allowsHitTesting(false).accessibilityHidden(true)
                } else if back {
                    navigation(page).frame(height:50)
                } else if page.context == "SETTINGS" {
                    Text("Настройки").font(.largeTitle.bold()).frame(maxWidth:.infinity,alignment:.leading)
                        .padding(.horizontal,20).padding(.top,12)
                } else if page.context == "SEARCH" { searchField(page) }
                status(page)
                Spacer(minLength:0)
            }.padding(.top,top).padding(.bottom,bottom)
        }.frame(width:size.width,height:size.height)
    }

    private func expandMini(_ page:ApplePage,from rect:CGRect) {
        guard !scrub.busy, let latest = model.page, latest.scopeKey == page.scopeKey,
              let action = latest.action("EXPAND") else { return }
        let key = latest.pendingKey.isEmpty ? latest.activeKey : latest.pendingKey
        model.tappedVideo = VideoOrigin(key:key,image:"",rect:rect)
        model.perform(action)
    }

    private func minimize(_ page:ApplePage,velocity:CGFloat = 0,limit:CGFloat = 0) {
        guard finishing == nil else { return }
        guard page.canMinimize && !reduceMotion && !fullscreen else {
            fullscreen = false
            model.perform(page.action("BACK"))
            return
        }
        let owner = page.scopeKey
        finishing = owner
        let end = max(translation,limit > 0 ? limit : 1600)
        if #available(iOS 17.0,*) {
            let animation = NavigationMotion.release(velocity,remaining:end-translation)
            withAnimation(animation,completionCriteria:.logicallyComplete) {
                translation = end
            } completion: {
                finishMinimize(owner)
            }
        } else {
            finishMinimize(owner)
        }
    }

    private func finishMinimize(_ owner:String) {
        guard finishing == owner else { return }
        guard let current = model.page, current.watch && current.scopeKey == owner,
              let back = current.action("BACK") else {
            finishing = nil
            model.channelTarget = nil
            withAnimation(motion) { translation = 0 }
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
                // Move with the finger. Cancellation only drops the anchor.
                var transaction = Transaction(animation:nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    pocket = CGPoint(
                        x:travel.width > 0 ? min(1,max(0,start.x + gesture.translation.width/travel.width)) : start.x,
                        y:travel.height > 0 ? min(1,max(0,start.y + gesture.translation.height/travel.height)) : start.y)
                }
            }
            .onEnded { gesture in
                guard !gestureBlocked else { return }
                let corner = CGPoint(x:pocket.x < 0.5 ? 0 : 1,y:pocket.y < 0.5 ? 0 : 1)
                let dx = (corner.x-pocket.x)*travel.width, dy = (corner.y-pocket.y)*travel.height
                let speed = abs(dx) > abs(dy) ? gesture.velocity.width : gesture.velocity.height
                let distance = abs(dx) > abs(dy) ? dx : dy
                withAnimation(reduceMotion ? nil : NavigationMotion.release(speed,remaining:distance)) { pocket = corner }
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
        swipeSettled = false
        slide = 0
        leavingKey = ""
        landing = false
        withAnimation(reduceMotion ? nil : NavigationMotion.selection) { landingImage = nil }
    }

    private func finishSwipe() async {
        guard departing != 0 else { return }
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
        DragGesture(minimumDistance:10,coordinateSpace:page.modal ? .local : .global)
            .updating($edgeDragging) { _,active,_ in active = true }
            .onChanged { g in
                guard edgeScope != nil || page.modal || sectionStrips[page.scopeKey]?.contains(g.startLocation) != true else { return }
                guard edgeScope == page.scopeKey || !gestureBlocked, finishing == nil, page.action("BACK") != nil, !page.atRoot, !fullscreen, !typing, size.width < size.height else { return }
                let source = sign > 0 ? g.startLocation.x : size.width-g.startLocation.x
                let delta = page.modal ? g.translation.height : sign * g.translation.width
                let cross = page.modal ? g.translation.width : g.translation.height
                let limit = top + (page.watch && page.canMinimize ? max(120,size.width * 9 / 16 - 52) : 46)
                guard (page.modal ? g.startLocation.y < limit : source < 20),
                      (edgeScope == page.scopeKey || delta > abs(cross)), edgeScope == nil || edgeScope == page.scopeKey else { return }
                if edgeScope == nil { InteractionWindow.current?.freezeForBackGesture() }
                edgeScope = page.scopeKey
                translation = reduceMotion ? 0 : max(0,delta)
            }.onEnded { g in
                guard edgeScope == page.scopeKey else { return }
                let predicted = page.modal ? g.predictedEndTranslation.height : sign * g.predictedEndTranslation.width
                let distance = page.modal ? g.translation.height : sign * g.translation.width
                let commit = edgeScope == page.scopeKey && distance > 36 &&
                    predicted > (page.watch && page.canMinimize ? 100 : (page.modal ? size.height : size.width) * 0.34)
                if commit && page.watch && page.canMinimize {
                    edgeScope = nil
                    minimize(page,velocity:g.velocity.height,limit:max(180,size.height*0.42))
                } else if commit && !page.modal {
                    model.perform(page.action("BACK"))
                } else {
                    let rebound = page.watch && !reduceMotion ? NavigationMotion.release(g.velocity.height,remaining:-translation) : motion
                    withAnimation(rebound) { translation = 0; edgeScope = nil }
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
                if page.showsShortPanel && expanded { expanded = false }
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
                if #available(iOS 17.0,*), !reduceMotion {
                    let destination = departing * height
                    let release = NavigationMotion.release(g.velocity.height,remaining:destination-slide)
                    withAnimation(release,completionCriteria:.logicallyComplete) {
                        slide = destination
                    } completion: {
                        guard departing != 0 && leavingKey == page.viewedKey else { return }
                        swipeSettled = true
                    }
                } else {
                    withAnimation(pageTurn) { slide = departing * height }
                    swipeSettled = true
                }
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
            if page.buffering || page.loading { LoadingGlass(side:40).padding(.horizontal) }
        }.padding(.horizontal,12).padding(.vertical,3)
    }
    private var settingsButton: some SwiftUI.View {
        PlayerSettings(model:model,presenting:$playerOptions)
            .frame(width:44,height:44).controlGlass(Circle()).disabled(scrub.busy)
    }
    private func shortHeader(_ page: ApplePage) -> some SwiftUI.View {
        HStack {
            if let back = page.action("BACK") {
                Glyph(name:"chevron.backward",title:"Назад") { model.perform(back) }
                    .accessibilityIdentifier("shorts.close")
            }
            VStack(alignment:.leading,spacing:0) {
                Text("Shorts").font(.title3.bold())
                if page.signedIn && page.showsShortPanel { Text("Для вас").font(.caption2).lineLimit(1) }
            }.padding(.horizontal,15).frame(height:44).controlGlass(Capsule())
                .matchedGeometryEffect(id:"topicStrip",in:headerSpace,properties:.position)
            Spacer()
            if page.modal {
                Glyph(name:"info.circle",title:"Описание Shorts") { panel = .shortDetails }
                    .modifier(DescriptionSource(namespace:detailsZoom))
            }
            settingsButton.matchedGeometryEffect(id:"primaryControl",in:headerSpace,properties:.position)
        }.padding(.horizontal,16).frame(height:46)
    }
    private func timeline(_ page: ApplePage) -> some SwiftUI.View {
        let menu = page.playerMenu
        let end = menu.live ? menu.windowEnd : page.duration
        let preview = page.live ? nil : page.action("MEDIA.PREVIEW")
        return Timeline(clock:model.clock,duration:end,compact:false,buffered:Double(menu.bufferedMs)/1000,
                        lower:menu.live ? menu.windowStart : 0,live:page.live,fps:menu.fps,
                        frames:preview == nil ? nil : model.frames,
                        preview:preview.map { command in { input in model.perform(command,text:input) } },
                        precise:page.action("MEDIA.FRAME_SEEK").map { command in { time in
                            model.perform(command,text:String(time),seconds:time)
                        } },
                        seek:page.action("SEEK").map { command in { value in model.perform(command,seconds:value) } })
            .padding(.horizontal,12).controlGlass(Capsule()).id(page.sessionKey)
    }
    private func mediaButton(_ item: AppleItem, compact: Bool = false) -> some SwiftUI.View {
        UIRenderTracker.active?.record(.controls)
        let primary = item.action == "PAUSE" || item.action == "RESUME"
        let side: CGFloat = primary && !compact ? 64 : 44
        return Button { model.perform(item) } label: {
            Image(systemName:symbols[item.action] ?? "play.circle")
                .font(.system(size:primary ? side * 0.45 : 18,weight:.semibold))
                .frame(width:side,height:side)
                .contentShape(Circle())
        }.buttonStyle(RCButton(.circle)).accessibilityLabel(Text(labels[item.action] ?? item.action))
    }

    private func screenSizeButton(_ wide:Bool) -> some SwiftUI.View {
        Glyph(name:fullscreen || wide ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
              title:fullscreen || wide ? "Свернуть" : "На весь экран") {
            if wide {
                fullscreen = false
                model.returnToPortrait?()
            } else { withAnimation(motion) { fullscreen.toggle() } }
        }
    }

    private func watchTop(_ page:ApplePage,wide:Bool) -> some SwiftUI.View {
        HStack(spacing:5) {
            if let back = page.action("BACK") {
                Glyph(name:"chevron.down",title:page.canMinimize ? "Свернуть в мини-плеер" : "Назад") {
                    if page.canMinimize { minimize(page) }
                    else { fullscreen = false; model.perform(back) }
                }
            }
            if wide, let card = page.current {
                VStack(alignment:.leading,spacing:3) {
                    Text(card.title).font(.headline).lineLimit(1)
                    Text(card.author).font(.caption).foregroundColor(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength:0)
            if fullscreen || wide { Glyph(name:"lock",title:"Блокировать касания") { locked = true } }
            if let auto = page.action("AUTOPLAY") {
                Button { model.perform(auto) } label: {
                    Image(systemName:auto.checked ? "play.circle.fill" : "pause.circle")
                        .font(.title3).frame(width:46,height:36)
                }.buttonStyle(RCButton()).accessibilityLabel("Автовоспроизведение")
                    .accessibilityValue(auto.checked ? "Вкл." : "Выкл.")
            }
            if !model.emulating {
                OutputPicker(presenting:$choosingOutput).frame(width:44,height:44).controlGlass(Circle())
            }
            let captions = page.action("MEDIA.CAPTIONS")
            Button {
                let target = page.playerMenu.subtitles.isEmpty ? page.playerMenu.captionTracks.first ?? "" : ""
                model.perform(captions,text:target)
            } label: {
                Image(systemName:page.playerMenu.subtitles.isEmpty ? "captions.bubble" : "captions.bubble.fill")
                    .font(.headline).frame(width:44,height:44)
            }.buttonStyle(RCButton(.circle)).disabled(captions == nil || page.playerMenu.captionTracks.isEmpty)
                .accessibilityLabel("Субтитры")
            settingsButton
        }
    }

    private func relatedVideos(_ page:ApplePage) -> some SwiftUI.View {
        GeometryReader { size in
            let width = max(140,min(size.size.width*0.41,(size.size.height-146)*16/9))
            VStack(alignment:.leading,spacing:10) {
                HStack {
                    Text("Ещё видео").font(.headline)
                    Spacer()
                    Glyph(name:"xmark",title:"Закрыть") { relatedOpen = false }
                }
                ScrollView(.horizontal,showsIndicators:false) {
                    LazyHStack(alignment:.top,spacing:16) {
                        ForEach(page.rows,id:\.key) { row in
                            FeedCard(row:row,page:page,model:model,width:width,narrow:false,carousel:true)
                                .frame(width:width,alignment:.topLeading)
                        }
                        if let more = page.action("LOAD_MORE") {
                            Button("Показать ещё") { model.perform(more) }.padding(12).controlGlass(Capsule())
                        }
                    }
                }
            }.padding(.horizontal,12).padding(.vertical,6)
            .frame(width:size.size.width,height:size.size.height,alignment:.topLeading)
        }.padding(.top).environment(\.colorScheme,.dark)
    }

    private func movieControls(_ page: ApplePage, short: Bool, mini: Bool, wide: Bool, miniRect:CGRect) -> some SwiftUI.View {
        let center = page.action("RETRY_PLAYBACK") ?? page.action("RESUME") ?? page.action("PAUSE")
        let full = page.watch && (fullscreen || wide) && !watchComments
        return ZStack {
            VStack(spacing:0) {
                if page.watch && !mini {
                    watchTop(page,wide:wide).padding(.horizontal,8).padding(.top,5)
                        .allowsHitTesting(!scrub.busy)
                } else if mini {
                    HStack {
                        if let close = page.action("STOP") { mediaButton(close,compact:true) }
                        Spacer()
                        if page.action("EXPAND") != nil {
                            Glyph(name:"arrow.up.left.and.arrow.down.right",title:"Развернуть") {
                                expandMini(page,from:miniRect)
                            }
                        }
                    }.padding(.horizontal,6)
                } else if short, let restore = page.action("RESTORE") {
                    HStack { Spacer(); mediaButton(restore,compact:true) }.padding(.horizontal,10)
                }
                Spacer(minLength:0)
                if !mini && !short && page.watch {
                    VStack(spacing:6) {
                        if full {
                            HStack(spacing:8) {
                                Menu {
                                    Button(page.rating == "like" ? "Убрать лайк" : "Нравится") {
                                        model.social("RATE_VIDEO",on:page,value:page.rating == "like" ? "none" : "like")
                                    }
                                    Button(page.rating == "dislike" ? "Убрать дизлайк" : "Не нравится") {
                                        model.social("RATE_VIDEO",on:page,value:page.rating == "dislike" ? "none" : "dislike")
                                    }
                                    if page.live && page.action("FEED.OPEN_CHAT") != nil {
                                        Button("Чат трансляции") { openChat(page) }
                                    }
                                    Button("Комментарии") { openComments(page) }
                                    Button("Сохранить в плейлист") { model.social("SAVE_VIDEO",on:page) }
                                    Button("Поделиться") { panel = .share }
                                } label: {
                                    Image(systemName:"ellipsis").frame(width:44,height:44).controlGlass(Circle())
                                }.accessibilityLabel("Действия с видео")
                                Spacer(minLength:0)
                                if !page.rows.isEmpty {
                                    Button { relatedOpen = true } label: {
                                        HStack(spacing:8) {
                                            Text("Другие видео").font(.subheadline.bold()).lineLimit(1)
                                            if let next = page.rows.first, wide {
                                                Artwork(demoKey:next.key,source:next.imageURL)
                                                    .frame(width:48,height:28).snakeCorners()
                                            }
                                        }.padding(.horizontal,12).frame(height:44)
                                    }.buttonStyle(RCButton())
                                }
                                screenSizeButton(wide)
                            }.opacity(scrub.busy ? 0 : 1).allowsHitTesting(!scrub.busy)
                        }
                        HStack(spacing:6) {
                            if page.playerMenu.live && page.playerMenu.windowEnd <= page.playerMenu.windowStart {
                                HStack {
                                    Circle().fill(.red).frame(width:8,height:8)
                                    Text("В эфире").font(.subheadline.bold())
                                    Capsule().fill(.red).frame(height:3)
                                }.padding(.horizontal,12).frame(height:44).controlGlass(Capsule())
                                    .accessibilityLabel("В эфире. Перемотка недоступна")
                            } else if page.duration > 0 || page.playerMenu.windowEnd > 0 { timeline(page) }
                            if !full {
                                Spacer(minLength:0).frame(width:0)
                                screenSizeButton(wide)
                            }
                        }.frame(maxWidth:.infinity,alignment:.trailing)
                    }.padding(.horizontal,12).padding(.bottom,full ? 2 : 6)
                } else if (mini || page.modal) && page.duration > 0 {
                    Timeline(clock:model.clock,duration:page.duration,compact:true,
                             seek:page.action("SEEK").map { item in { t in model.perform(item,seconds:t) } })
                        .padding(.horizontal,9).padding(.vertical,2).controlGlass(Capsule()).padding(.horizontal,7)
                }
            }
            HStack(spacing:mini ? 12 : 26) {
                if !short, let previous = page.action("PREVIOUS") { mediaButton(previous,compact:true) }
                else if !short && !mini { Image(systemName:"backward.end.fill").frame(width:44,height:44).controlGlass(Circle()).opacity(0.46).allowsHitTesting(false).accessibilityHidden(true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false).accessibilityHidden(true) }
                ZStack {
                    if page.buffering {
                        LoadingGlass(side:mini ? 40 : 56).accessibilityIdentifier("player.loading")
                    } else if let center, !short || center.action != "PAUSE" {
                        mediaButton(center,compact:mini).accessibilityIdentifier("player."+center.action)
                    }
                }.frame(width:mini ? 44 : 64,height:mini ? 44 : 64)
                if !short, let next = page.action("NEXT") { mediaButton(next,compact:true) }
                else if !short && !mini { Image(systemName:"forward.end.fill").frame(width:44,height:44).controlGlass(Circle()).opacity(0.46).allowsHitTesting(false).accessibilityHidden(true) }
                else { Color.clear.frame(width:44,height:44).allowsHitTesting(false).accessibilityHidden(true) }
            }.opacity(scrub.busy ? 0 : 1).allowsHitTesting(!scrub.busy)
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
        if page.context == "NOTIFICATIONS" {
            PublicationList(page:page,model:model,width:width,bottom:bottom,locked:edgeScope != nil)
            .modifier(ContextualActionsLayer(page:page,model:model,width:width,top:top,headerSpace:headerSpace))
            .id(page.accountEpoch)
        } else if page.context == "SETTINGS" {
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
        FeedContentLayer(page:page,model:model,width:width,top:top,bottom:bottom,searchFilter:searchFilter,
                         locked:edgeScope != nil,sign:sign,memory:feedMemory,
            header:{
                if page.watch { watchDetails(page) }
                else if page.context.hasPrefix("CHANNEL:") {
                    channelHeader(page,width,top)
                } else if page.context == "HOME" || page.context == "SUBSCRIPTIONS" {
                    Color.clear.frame(height:2).accessibilityHidden(true)
                } else {
                    Color.clear.frame(height:top+(page.context == "SEARCH" ? 66 : 104)).accessibilityHidden(true)
                }
                if page.loading && page.rows.isEmpty {
                    ProgressView("Загрузка ленты").frame(maxWidth:.infinity).padding().transition(.opacity)
                }
                if page.fromLastVideo {
                    Text("По последнему видео").font(.headline).padding(.horizontal,18).padding(.vertical,12)
                }
                if page.context == "HOME" && !page.replayKey.isEmpty && page.activeKey.isEmpty,
                   let restart = page.action("PLAY",page.replayKey) {
                    Button { model.perform(restart) } label: {
                        Label("Запустить последнее видео заново",systemImage:"play.circle").padding(12)
                    }.buttonStyle(RCButton()).padding(.horizontal,16)
                }
            }, grid:{ key in channelGrid(page,width,key) },
            row:{ block,key in blockContent(block,page,width,key) },
            footer:{ footer(page) })
            .modifier(ContextualActionsLayer(page:page,model:model,width:width,top:top,headerSpace:headerSpace))
    }

    private func channelHeader(_ page:ApplePage,_ width:CGFloat,_ top:CGFloat) -> some SwiftUI.View {
        let layout = ChannelHeaderLayout(width:width,top:top,hasBanner:!page.channelBanner.isEmpty,scroll:0,reduced:false)
        return VStack(alignment:.leading,spacing:0) {
            if !page.channelBanner.isEmpty {
                Artwork(source:page.channelBanner).frame(width:width,height:layout.cover).clipped()
            } else { Color.clear.frame(height:layout.cover) }
            VStack(alignment:.leading,spacing:5) {
                Text(page.channelName).font(.title2.bold()).lineLimit(1)
                Text([page.channelHandle,page.channelStats].filter { !$0.isEmpty }.joined(separator:" · "))
                    .font(.footnote).foregroundColor(.secondary).lineLimit(2)
                if !page.signedIn || page.action("NET.SUBSCRIBE") != nil || page.action("NET.UNSUBSCRIBE") != nil {
                    SubscriptionButton(page:page,model:model) {
                        Text(page.subscribed ? "Вы подписаны" : "Подписаться").font(.subheadline.bold())
                            .padding(.horizontal,14).frame(minHeight:44)
                    }.buttonStyle(RCButton())
                }
            }.padding(.leading,134).padding(.trailing,12).frame(width:width,height:136,alignment:.leading)
            if !page.sections.isEmpty { Color.clear.frame(height:48) }
        }
    }

    private func channelGrid(_ page: ApplePage, _ width: CGFloat, _ key:String) -> some SwiftUI.View {
        let count = max(2,Int(width / 120))
        let cell = max(1,(width - 3 * CGFloat(count-1)) / CGFloat(count))
        return LazyVGrid(columns:Array(repeating:GridItem(.fixed(cell),spacing:3,alignment:.top),count:count),spacing:10) {
            ForEach(page.rows,id:\.key) { row in
                card(row,page,cell,narrow:true)
                    .background(GeometryReader { geo in
                        Color.clear.preference(key:ScrollMarker.self,value:[row.key:geo.frame(in:.named(key)).minY])
                    }).id(row.key)
            }
        }.padding(.vertical,8)
    }

    private func card(_ row: AppleCard, _ page: ApplePage, _ width: CGFloat, narrow: Bool) -> some SwiftUI.View {
        FeedCard(row:row,page:page,model:model,width:width,narrow:narrow)
            .frame(width:width,alignment:.topLeading)
            .onAppear { model.metrics.appeared(row, in:page) }
    }

    @ViewBuilder private func blockContent(_ block: FeedBlock, _ page: ApplePage, _ width: CGFloat, _ key:String) -> some SwiftUI.View {
        if block.shorts && (page.context == "HOME" || page.context == "SUBSCRIPTIONS") {
            let cell = (width-4)/2
            LazyVGrid(columns:Array(repeating:GridItem(.fixed(cell),spacing:4),count:2),spacing:4) {
                ForEach(block.cards,id:\.key) { row in
                    card(row,page,cell,narrow:true)
                }
            }.padding(.bottom,14)
        } else if block.shorts {
            VStack(alignment:.leading,spacing:10) {
                let shelf = key + "/" + block.id
                Text(page.publicShelf ? (page.signedIn ? "Shorts · Для вас" : "Shorts · Публичная подборка") : "Shorts")
                    .font(.title3.bold()).padding(.horizontal,18)
                ScrollViewReader { proxy in
                    ScrollView(.horizontal,showsIndicators:false) {
                        LazyHStack(alignment:.top,spacing:10) {
                            ForEach(block.cards,id:\.key) { row in
                                card(row,page,width * 0.415,narrow:true)
                                    .background(GeometryReader { geo in
                                        Color.clear.preference(key:ShelfMarker.self,value:[row.key:geo.frame(in:.named(shelf)).minX])
                                    }).id(row.key)
                            }
                        }.padding(.horizontal,18)
                    }.coordinateSpace(name:shelf)
                        .onPreferenceChange(ShelfMarker.self) { x in
                            if let id = x.min(by:{ abs($0.value-18) < abs($1.value-18) })?.key {
                                shelfBookmarks[shelf] = id
                            }
                        }
                        .onAppear {
                            if let id = shelfBookmarks[shelf] { proxy.scrollTo(id,anchor:.leading) }
                        }
                }
            }.padding(.vertical,12)
        } else if let row = block.cards.first {
            card(row,page,width,narrow:false)
        }
    }

    private func watchDetails(_ page: ApplePage) -> some SwiftUI.View {
        VStack(alignment:.leading,spacing:9) {
            if let card = page.current {
                let channel = page.action("OPEN_CHANNEL",card.channelKey)
                Button { withAnimation(motion) { descriptionExpanded.toggle() } } label: {
                    VStack(alignment:.leading,spacing:6) {
                        Text(card.title).font(.system(.headline,design:.default)).lineLimit(descriptionExpanded ? nil : 2)
                        HStack(spacing:6) {
                            Text(card.author).fontWeight(.semibold).lineLimit(1)
                            Text(CardText.detail(card.subtitle)).foregroundColor(.secondary).lineLimit(1)
                            if let likes = Int64(page.likeCount) {
                                Text(likes.formatted(.number.notation(.compactName).locale(Locale(identifier:"ru_RU")))+" отметок")
                                    .foregroundColor(.secondary).lineLimit(1)
                            }
                            Spacer(minLength:0)
                            Text(descriptionExpanded ? "свернуть" : "ещё").fontWeight(.bold).fixedSize()
                        }.font(.caption)
                    }.multilineTextAlignment(.leading).frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                }.buttonStyle(RCButton(.shared)).accessibilityIdentifier("watch.description")
                    .accessibilityHint(descriptionExpanded ? "Свернуть описание" : "Показать описание")
                if descriptionExpanded {
                    DescriptionText(card.bodyText.isEmpty ? (page.detailsLoading ? "Загрузка…" : "Описание отсутствует") : card.bodyText)
                        .textSelection(.enabled).lineSpacing(3)
                        .frame(maxWidth:.infinity,alignment:.leading)
                        .padding(.vertical,4)
                        .accessibilityIdentifier("watch.description.body")
                }
                HStack(spacing:5) {
                    Button { model.perform(channel) } label: {
                        Artwork(source:card.avatarURL,avatar:true,fallback:card.author)
                            .frame(width:32,height:32).clipShape(Circle()).frame(width:44,height:44)
                    }.buttonStyle(RCButton(.circle)).disabled(channel == nil)
                        .accessibilityLabel("Канал "+card.author).accessibilityIdentifier("watch.author")
                    if !card.channelKey.isEmpty && (!page.signedIn || page.action("NET.SUBSCRIBE") != nil || page.action("NET.UNSUBSCRIBE") != nil) {
                        SubscriptionButton(page:page,model:model) {
                            if page.subscribed {
                                HStack(spacing:4) {
                                    Image(systemName:"checkmark")
                                    Image(systemName:"chevron.down").font(.caption2)
                                }.frame(width:53,height:44)
                            } else {
                                Text("Подписаться").font(.footnote.bold()).lineLimit(1).minimumScaleFactor(0.65)
                                    .padding(.horizontal,8).frame(minWidth:44,minHeight:44)
                            }
                        }.buttonStyle(RCButton()).accessibilityIdentifier("watch.subscribe")
                            .accessibilityLabel(page.subscribed ? "Вы подписаны" : "Подписаться")
                            .accessibilityHint(page.subscribed ? "Отписаться" : "")
                    }
                    Spacer(minLength:0)
                    ClipActions(page:page,model:model,comments:{ openComments(page) },share:{ panel = .share },
                                inline:true,pitch:44,compactWatch:true)
                        .fixedSize().controlGlass(Capsule())
                }
            }
            if page.live && page.action("FEED.OPEN_CHAT") != nil {
                Button { openChat(page) } label: {
                    Label("Чат трансляции",systemImage:"bubble.left.and.bubble.right.fill")
                        .frame(maxWidth:.infinity,minHeight:44)
                }.buttonStyle(RCButton())
            }
            if !page.viewedKey.isEmpty {
                Button { openComments(page) } label: {
                    VStack(alignment:.leading,spacing:7) {
                        HStack(spacing:5) {
                            Text("Комментарии").font(.subheadline.bold())
                            Text(page.commentCount).font(.subheadline).foregroundColor(.secondary)
                        }
                        if !page.commentPreview.isEmpty {
                            HStack(alignment:.top,spacing:8) {
                                Artwork(source:page.commentAvatar,avatar:true,fallback:page.commentAuthor)
                                    .frame(width:24,height:24).clipShape(Circle())
                                Text(page.commentPreview).lineLimit(2).font(.subheadline).multilineTextAlignment(.leading)
                            }
                        }
                    }.padding(.vertical,11).padding(.horizontal,12)
                        .frame(maxWidth:.infinity,minHeight:48,alignment:.leading)
                        .contentShape(Rectangle())
                }.buttonStyle(RCButton()).accessibilityIdentifier("watch.comments")
                    .opacity(watchComments ? 0 : 1)
            }
        }.padding(.horizontal,11).padding(.vertical,12)
    }

    private func shortActions(_ page:ApplePage) -> some SwiftUI.View {
        ClipActions(page:page,model:model,comments:{ openComments(page) },share:{ panel = .share })
            .foregroundColor(.white)
    }

    private func footer(_ page: ApplePage) -> some SwiftUI.View {
        VStack(spacing:12) {
            if page.usingSubscriptions && page.context == "HOME" {
                Text("Показаны публикации из подписок").font(.footnote).foregroundStyle(.secondary)
            }
            if page.loading && !page.rows.isEmpty { LoadingGlass() }
            if page.context == "HOME", page.suggestSearch, !page.signedIn, page.accountState != "BUSY",
               !page.loading, page.rows.isEmpty,
               let search = page.action("SELECT_ROOT","SEARCH") {
                VStack(spacing:12) {
                    Text("Найдите первое видео").font(.title3.weight(.semibold))
                    Text("Попробуйте поиск по названию, теме или каналу.")
                        .font(.subheadline).foregroundStyle(.secondary)
                    Button { model.perform(search) } label: {
                        Label("Начать поиск",systemImage:"magnifyingglass")
                            .padding(.horizontal,18).frame(minHeight:44)
                    }.buttonStyle(RCButton()).accessibilityIdentifier("home.startSearch")
                }.multilineTextAlignment(.center).padding(.vertical,32)
            } else if !page.loading && page.rows.isEmpty && !page.watch && page.message.isEmpty && model.problem.isEmpty && page.context != "SEARCH" {
                Text(page.signedIn && (page.context == "SUBSCRIPTIONS" || (page.context == "HOME" && page.usingSubscriptions)) ? "В подписках пока нет доступных публикаций" : "Пока нет видео")
                    .font(.headline).foregroundColor(.secondary)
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
