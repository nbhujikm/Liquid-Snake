import UIKit
import WebKit
import LiquidSnakeCore

// Called serially on the diagnostic worker. Files contain only allowlisted events.
private final class LogFiles: DiagnosticDisk, DiagnosticDiskStatus {
    private(set) var lastErrorCode: Int32 = 0
    private let directory = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)
        .first?.appendingPathComponent("Diagnostics",isDirectory:true)

    func segments() -> [String] {
        guard let directory else { return [] }
        return (try? FileManager.default.contentsOfDirectory(atPath:directory.path)) ?? []
    }
    private func file(_ key:String) -> URL? {
        guard key.range(of:"^[0-9]{13}-[0-9]{6}-[0-9]+$",options:.regularExpression) != nil else { return nil }
        return directory?.appendingPathComponent(key)
    }
    func readSegment(key:String) -> String? {
        guard let url = file(key), let size = try? url.resourceValues(forKeys:[.fileSizeKey]).fileSize,
              size <= 256*1024 else { return nil }
        return try? String(contentsOf:url,encoding:.utf8)
    }
    func appendSegment(key:String, lines:String) -> Bool {
        guard let url = file(key), var folder = directory else { return false }
        do {
            let fm = FileManager.default
            if !fm.fileExists(atPath:folder.path) {
                try fm.createDirectory(at:folder,withIntermediateDirectories:true)
                var flags = URLResourceValues()
                flags.isExcludedFromBackup = true
                try folder.setResourceValues(flags)
            }
            let data = Data(lines.utf8)
            if !fm.fileExists(atPath:url.path) {
                try Data().write(to:url,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
            }
            let handle = try FileHandle(forWritingTo:url)
            do {
                guard try handle.seekToEnd() + UInt64(data.count) <= 256*1024 else {
                    throw CocoaError(.fileWriteOutOfSpace)
                }
                try handle.write(contentsOf:data)
                try handle.synchronize()
                try handle.close()
            } catch {
                try? handle.close()
                throw error
            }
            lastErrorCode = 0
            return true
        } catch {
            lastErrorCode = Int32(clamping:(error as NSError).code)
            return false
        }
    }
    func removeSegment(key:String) -> Bool {
        guard let url = file(key) else { return false }
        do {
            try FileManager.default.removeItem(at:url)
            return true
        } catch {
            lastErrorCode = Int32(clamping:(error as NSError).code)
            return false
        }
    }
}

@main
final class Delegate: UIResponder, UIApplicationDelegate, AppleHistoryServices, AppleServices, ApplePlayerServices, AppleLogServices, AppleAccountServices, AppleLibraryServices, AppleWebFeedServices, AppleSourceSettings, AppleWriteServices, WKHTTPCookieStoreObserver {
    private let history = PlaybackHistoryCoordinator()
    func eraseHistory(ticket:Int32,videoId:String?) {
        history.erase(videoId,ticket:ticket)
    }
    private let google = GoogleAccount()
    private lazy var sources = FeedSource()
    var sharedWebSession: Bool { true }
    func sourceConfiguration(shorts:Bool) -> String { sources.address }
    func editSource(ticket:Int32, shorts:Bool, operation:String, draft:String) {
        sources.edit(ticket,operation,draft,over:screen) { [weak self] message in
            if operation == "clear", message.isEmpty {
                self?.host.sourceLoggedOut(ticket:ticket,noGuestCookies:GuestVault.lastVideo() == nil)
                return
            }
            self?.host.videoIdsReply(ticket:ticket,videoIds:[],nextPageToken:"",failure:message)
        }
    }
    func requestWebProfile(ticket:Int32) {
#if SABR_UI_TEST && targetEnvironment(simulator)
        host.webProfileReply(ticket:ticket,signedIn:false,
                             hasHistory:ProcessInfo.processInfo.arguments.contains("-home-pages"),failure:"")
#else
        sources.inspectProfile(ticket) { [weak self] error,signedIn in
            self?.host.webProfileReply(ticket:ticket,signedIn:signedIn,
                                       hasHistory:GuestVault.lastVideo() != nil,failure:error)
        }
#endif
    }
    func cancelWebProfile(ticket:Int32) { sources.cancel(ticket) }
    var configured: Bool { google.configured }
    func accountRequest(ticket:Int32, operation:String) {
        let switching = google.signedIn
        google.run(ticket,operation) { [weak self] result,status,token in
            if (operation == "SIGN_OUT" && result == "GUEST") ||
                (operation == "SIGN_IN" && (result == "CHANNEL" || result == "NO_CHANNEL") && switching) {
                self?.sources.clearSession { [weak self] in
                    self?.host.accountReply(ticket:ticket,outcome:result,status:status,tokenEndpoint:token)
                }
                return
            }
            self?.host.accountReply(ticket:ticket,outcome:result,status:status,tokenEndpoint:token)
        }
    }
    func accountWrite(ticket:Int32, operation:String, video:String, channel:String, value:String) {
        let request = GoogleAccount.Write(operation:operation,video:video,channel:channel,value:value) { [weak self] in
            self?.host.currentWrite(ticket:ticket) == true
        }
        google.run(ticket,"WRITE",write:request) { [weak self] result,status,token in
            self?.host.accountReply(ticket:ticket,outcome:result,status:status,tokenEndpoint:token)
        }
    }
    func libraryRequest(ticket:Int32, operation:String, ids:String, token:String) {
        google.library(ticket,operation,ids,token) { [weak self] status,body in
            self?.host.libraryReply(ticket:ticket,status:status,json:body)
        }
    }
    func cancelLibrary(ticket:Int32) { google.cancelLibrary(ticket) }
    func cancelAccount(ticket:Int32) { google.cancel(ticket) }

    let diagnosticDisk: DiagnosticDisk = LogFiles()
    var traceEnvironment: TraceEnvironment {
        let info = Bundle.main.infoDictionary
        return TraceEnvironment(revision:info?["SourceRevision"] as? String ?? "",
                                version:info?["CFBundleVersion"] as? String ?? "",
                                platform:"iOS " + UIDevice.current.systemVersion,mode:"AVPlayer")
    }
    private var started = false
    private var background = false
    private let guest = WKWebsiteDataStore.nonPersistent()
#if SABR_UI_TEST && targetEnvironment(simulator)
    private lazy var movie = SimulatorMovie()
#else
    private lazy var movie = NativeMovie()
#endif
    private let screen = Screen()
    private var emulator: InterfaceEmulator?
    private func enterEmulator() {
        guard emulator == nil else { return }
        let demo = InterfaceEmulator()
        emulator = demo
        demo.open(over:screen) { [weak self] in
            self?.emulator?.close()
            self?.emulator = nil
        }
    }
    private lazy var host = AppleHost(services:self, surface:movie, mount:movie, display:screen)
    fileprivate func connect(_ window: InteractionWindow) {
        InteractionWindow.current = window
        if started {
            window.rootViewController = screen
            window.makeKeyAndVisible()
            return
        }
        started = true
#if SABR_UI_TEST && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-local-seek-check") {
            let fixture = SeekFixture()
            window.rootViewController = fixture
            window.makeKeyAndVisible()
            return
        }
#endif
        movie.host = host
        history.host = host
        history.report = { [weak self] in self?.screen.report(message:$0) }
#if !SABR_UI_TEST || !targetEnvironment(simulator)
        history.start()
        movie.lookupPosition = history.lookup
        movie.saveCheckpoint = history.record
#endif
        movie.previewChanged = { [weak self] id,seconds,images in
            self?.screen.seekFrames(id,seconds,images)
        }
        movie.aspectChanged = { [weak self] in self?.screen.videoAspect($0) }
        screen.setupEmulator(active:false) { [weak self] in self?.enterEmulator() }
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
    }
    fileprivate func becomeActive() { host.active() }
    fileprivate func enterBackground() {
        guard !background else { return }
        background = true
        #if !SABR_UI_TEST || !targetEnvironment(simulator)
        movie.setBackground(true)
        history.finishBackgroundWrite()
        #endif
        emulator?.foreground(false)
        screen.setBackground(true)
        host.foreground(active:false)
        sources.stop()
    }
    fileprivate func enterForeground() {
        guard background else { return }
        background = false
        #if !SABR_UI_TEST || !targetEnvironment(simulator)
        movie.setBackground(false)
        #endif
        emulator?.foreground(true)
        screen.setBackground(false)
        host.foreground(active:true)
    }
    func applicationWillTerminate(_ application: UIApplication) {
        emulator?.close()
        emulator = nil
        sources.shutdown()
        guest.httpCookieStore.remove(self)
        host.close()
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
        session.invalidateAndCancel()
    }
    private var tasks = [Int32:Task<Void,Never>]()
    let sessionStore = RequestSessionStore()
    lazy var pageEvaluator: (any PageEvaluating)? = HeadlessPageEvaluator(sessionStore: sessionStore)
    var webEvaluationConfig: WebEvaluationConfig?
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        return URLSession(configuration:config,delegate:RedirectGuard(),delegateQueue:nil)
    }()
    func read(key: String) -> String? {
        return key == "liquid-snake.FEED" ? GuestVault.lastVideo() : UserDefaults.standard.string(forKey:key)
    }
    func save(key: String, value: String) {
        if key == "liquid-snake.FEED" { GuestVault.saveVideo(value) }
        else { UserDefaults.standard.set(value,forKey:key) }
    }
    func cancel(ticket: Int32) { tasks.removeValue(forKey:ticket)?.cancel() }
    func fetchWebFeed(ticket:Int32, url:String, headers:[String:String], body:String?) {
        fetch(ticket:ticket,url:url,headers:headers,body:body,web:true)
    }
    func fetch(ticket: Int32, url: String, headers: [String:String], body: String?) {
        fetch(ticket:ticket,url:url,headers:headers,body:body,web:false)
    }
    func fetchPlayerIfSignedIn(ticket:Int32,url:String,headers:[String:String],body:String) -> Bool {
        guard let endpoint = URL(string:url) else { return false }
        let request = GuestPolicy.mediaPost(endpoint,headers:headers,body:body)
        guard GuestPolicy.playerRequest(endpoint) || GuestPolicy.playlistRequest(request),
              let epoch = google.playerEpoch else { return false }
        tasks[ticket] = Task { @MainActor [weak self, google] in
            do {
                let (data,http) = try await google.player(request,epoch:epoch)
                self?.finish(ticket,data,http,cleared:false)
            } catch { self?.fail(ticket,error) }
        }
        return true
    }
    private func finish(_ ticket:Int32,_ data:Data,_ http:HTTPURLResponse,cleared:Bool) {
        guard !Task.isCancelled, tasks.removeValue(forKey:ticket) != nil else { return }
        let declared = http.value(forHTTPHeaderField:"Content-Length").flatMap { Int64($0) }
        host.sessionResponse(ticket:ticket,status:Int32(http.statusCode),text:String(data:data,encoding:.utf8),
                             declared:declared ?? -1,received:Int64(data.count),cleared:cleared)
    }
    private func fail(_ ticket:Int32,_ error:Error) {
        guard !Task.isCancelled, tasks.removeValue(forKey:ticket) != nil else { return }
        let failure = error as NSError
        let cause = failure.userInfo[NSUnderlyingErrorKey] as? NSError
        host.failed(ticket:ticket,domain:failure.domain,code:Int32(clamping:failure.code),
                    cause:cause.map { KotlinInt(value:Int32(clamping:$0.code)) })
    }
    private func fetch(ticket:Int32,url:String,headers:[String:String],body:String?,web:Bool) {
#if SABR_UI_TEST && targetEnvironment(simulator)
        simulatorResponse(host,ticket:ticket,url:url,body:body)
#else
        guard let endpoint = URL(string:url) else { host.blocked(ticket:ticket); return }
        let media = body != nil && GuestPolicy.publicMediaRequest(endpoint)
        guard media ? !web : GuestPolicy.accepts(endpoint) else {
            host.blocked(ticket:ticket)
            return
        }
        var request: URLRequest
        if media, let body {
            request = GuestPolicy.mediaPost(endpoint,headers:headers,body:body)
        } else {
            request = URLRequest(url:endpoint,timeoutInterval:20)
            request.allHTTPHeaderFields = headers
            if let payload = body {
                request.httpMethod = "POST"
                request.httpBody = Data(payload.utf8)
            }
        }
        if web && GuestPolicy.nextEndpoint(endpoint) && !GuestPolicy.playlistRequest(request) {
            host.blocked(ticket:ticket)
            return
        }
        let profile = web ? sources.session() : guest
        let jar = media ? nil : profile.httpCookieStore
        tasks[ticket] = Task { @MainActor [weak self, session, sources, sessionStore] in
            guard !Task.isCancelled else { return }
            do {
                if web {
                    request = try await sources.nativeFetcher.prepare(request,in:profile)
                    try sources.validate(profile)
                } else if let jar {
                    let all: [HTTPCookie] = await withCheckedContinuation { continuation in
                        jar.getAllCookies { continuation.resume(returning:$0) }
                    }
                    try Task.checkCancellation()
                    let selected = GuestPolicy.select(all, for:endpoint)
                    let fields = HTTPCookie.requestHeaderFields(with:selected)
                    request.setValue(fields["Cookie"],forHTTPHeaderField:"Cookie")
                }
                @MainActor func load(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
                    try Task.checkCancellation()
                    let (data,response) = try await WatchPage.load(request) { next in
                        try await session.data(for:next)
                    }
                    try Task.checkCancellation()
                    if web { try sources.validate(profile) }
                    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
                    return (data,http)
                }

                // The signed-in web profile owns a separate request context.
                let type = request.value(forHTTPHeaderField:"Content-Type")?.split(separator:";").first
                let json = type?.lowercased() == "application/json" && endpoint.path.hasPrefix("/youtubei/v1/")
                let (data, http, cleared): (Data, HTTPURLResponse, Bool)
                if !web, json, request.httpBody != nil {
                    let config = self?.webEvaluationConfig
                    let guestSession = GuestJSONSession(store:sessionStore,
                        pageEvaluator:config == nil ? nil : self?.pageEvaluator,config:config)
                    (data, http, cleared) = try await guestSession.send(request, using: load)
                } else {
                    (data, http) = try await load(request)
                    cleared = false
                }
                try Task.checkCancellation()
                let updates = web ? sources.nativeFetcher.updates(http) :
                    (media ? [] : GuestPolicy.responseCookies(http))
                if let jar, !updates.isEmpty {
                    for cookie in updates {
                        try Task.checkCancellation()
                        if web { try sources.validate(profile) }
                        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                            if cookie.value.isEmpty || (cookie.expiresDate.map { $0 <= Date() } ?? false) {
                                jar.delete(cookie) { continuation.resume() }
                            } else {
                                jar.setCookie(cookie) { continuation.resume() }
                            }
                        }
                    }
                    if !web { self?.cookiesDidChange(in:jar) }
                }
                self?.finish(ticket,data,http,cleared:cleared)
            } catch { self?.fail(ticket,error) }
        }
#endif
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
