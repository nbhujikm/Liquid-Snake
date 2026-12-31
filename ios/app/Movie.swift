import UIKit
import AVFoundation
import WebKit
import LiquidSnakeCore

// WKUserContentController retains its message handlers until explicitly removed.
private final class PlaybackMessages: NSObject, WKScriptMessageHandler {
    weak var target: Movie?
    init(_ target:Movie) { self.target = target }
    func userContentController(_ userContentController:WKUserContentController, didReceive message:WKScriptMessage) {
        target?.userContentController(userContentController,didReceive:message)
    }
}

final class Movie: NSObject, WebSurface, Mount, WKScriptMessageHandler, WKNavigationDelegate {
    // Scope presentation rules to the embedded player. Keep video, captions, errors and ad UI intact.
    private static let inlineVideo = """
    (() => {
        if (location.origin !== "https://www.youtube.com" || !location.pathname.startsWith("/embed/")) return;
        const style = document.createElement("style");
        style.textContent = [
            "video::-webkit-media-controls,video::-webkit-media-controls-start-playback-button{display:none!important}",
            "body:not(:has(#movie_player:is(.ad-showing,.ad-interrupting))) > #player-controls.ytPlayerControlsContainerHost,",
            "#movie_player:not(.ad-showing):not(.ad-interrupting) > :is(",
            "#player-controls, .ytp-chrome-top, .ytp-chrome-bottom, .ytp-gradient-top, .ytp-gradient-bottom,",
            ".ytp-large-play-button, .ytp-pause-overlay, .ytp-endscreen-content, .ytp-ce-element",
            "){display:none!important}"
        ].join(" ");
        const mount = () => {
            if (!document.head) return false;
            document.head.appendChild(style);
            return true;
        };
        if (!mount()) {
            const pending = new MutationObserver(() => { if (mount()) pending.disconnect(); });
            pending.observe(document, {childList:true,subtree:true});
        }
        const prepare = video => {
            if (!video.hasAttribute("playsinline")) video.setAttribute("playsinline", "");
            if (!video.hasAttribute("webkit-playsinline")) video.setAttribute("webkit-playsinline", "");
            if (video.controls) video.controls = false;
        };
        const scan = node => {
            if (node.nodeType !== 1) return;
            if (node.localName === "video") prepare(node);
            else node.querySelectorAll("video").forEach(prepare);
        };
        if (document.documentElement) scan(document.documentElement);
        new MutationObserver(records => {
            for (const record of records) {
                if (record.type === "attributes") {
                    if (record.target.localName === "video") prepare(record.target);
                }
                else record.addedNodes.forEach(scan);
            }
        }).observe(document, {
            childList:true, subtree:true, attributeFilter:["playsinline","webkit-playsinline","controls"]
        });
    })();
    """

    // Only the playing embed sees a stable visibility state. No synthetic play or resume.
    private static let mediaPage = """
    (() => {
        if (location.origin !== "https://www.youtube.com" || !location.pathname.startsWith("/embed/")) return;
        let current = null;
        const live = () => current && !current.paused && !current.ended && current.isConnected;
        for (const name of ["hidden", "visibilityState", "webkitHidden", "webkitVisibilityState"]) {
            const getter = Object.getOwnPropertyDescriptor(Document.prototype, name)?.get;
            if (!getter) continue;
            Object.defineProperty(document, name, { configurable:true, get() {
                if (!live()) return getter.call(document);
                return name.toLowerCase().endsWith("hidden") ? false : "visible";
            }});
        }
        for (const name of ["visibilitychange", "webkitvisibilitychange"]) {
            document.addEventListener(name, event => {
                if (live()) event.stopImmediatePropagation();
            }, true);
        }
        const measure = event => {
            const video = event.target;
            if (!(video instanceof HTMLVideoElement)) return;
            if (event.type === "playing") {
                current = video;
                try {
                    if (navigator.audioSession) navigator.audioSession.type = "playback";
                } catch (_) {}
            }
            if (video !== current || !video.videoWidth || !video.videoHeight) return;
            window.webkit.messageHandlers.playback.postMessage({width:video.videoWidth, height:video.videoHeight});
        };
        document.addEventListener("playing",measure,true);
        document.addEventListener("resize",measure,true);
    })();
    """

    var aspectChanged: ((CGFloat) -> Void)?
    var diagnostic: ((String) -> Void)?
    private var reportedPause = false
    private var interruptedBySystem = false
    private let dataStore: WKWebsiteDataStore
    init(dataStore: WKWebsiteDataStore) {
        self.dataStore = dataStore.isPersistent ? .nonPersistent() : dataStore
        super.init()
        NotificationCenter.default.addObserver(self,selector:#selector(interrupted(_:)),
            name:AVAudioSession.interruptionNotification,object:AVAudioSession.sharedInstance())
        NotificationCenter.default.addObserver(self,selector:#selector(routeChanged(_:)),
            name:AVAudioSession.routeChangeNotification,object:AVAudioSession.sharedInstance())
    }
    @objc private func routeChanged(_ notification:Notification) {
        guard let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber,
              reason.uintValue == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
        DispatchQueue.main.async { [weak self] in self?.host?.cancelHandoff() }
    }
    @objc private func interrupted(_ notification:Notification) {
        guard browser != nil, let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber else { return }
        interruptedBySystem = type.uintValue == AVAudioSession.InterruptionType.began.rawValue
        guard interruptedBySystem else { return }
        host?.cancelHandoff()
        audioActive = false
        diagnostic?("iOS прервала аудиосессию.")
    }
    func remoteControls() -> Bool { browser != nil }
    weak var host: AppleHost?
    private var browser: WKWebView?
    private var token: Int32 = 0
    private var audioActive = false
    func backgroundReady() -> Bool { audioActive && browser != nil }

    private func activateAudio() {
        guard !audioActive, !interruptedBySystem else { return }
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.playback, mode:.default)
            try audio.setActive(true)
            audioActive = true
        } catch {
            // Keep foreground playback available. MEDIA pauses on background if activation failed.
            audioActive = false
            diagnostic?("iOS не удалось активировать аудиосессию для фона.")
        }
    }
    private weak var parent: UIView?

    func attach(container: Any) {
        guard let view = container as? UIView else { return }
        if view !== parent { parent?.isHidden = true }
        parent = view
        view.isHidden = browser == nil
        if let web = browser {
            // A reattach must never hand touch or accessibility focus back to WebKit.
            web.isUserInteractionEnabled = false
            web.accessibilityElementsHidden = true
            web.frame = view.bounds
            view.addSubview(web)
        }
    }
    func detach(container: Any) {
        guard let view = container as? UIView, view === parent else { return }
        browser?.isUserInteractionEnabled = false
        browser?.removeFromSuperview()
        view.isHidden = true
        parent = nil
    }

    func present(token: Int32, video: String, listId: String, index: Int32, seconds: Double, paused: Bool) {
        clear()
        self.token = token
        aspectChanged?(16/9)
        reportedPause = false
        interruptedBySystem = false
        if !paused { activateAudio() }
        if listId.isEmpty && !paused && seconds == 0 && video == preparedID, let ready = prepared {
            let canActivate = preparedReady
            prepared = nil
            discardPrepared()
            browser = ready
            if let view = parent { attach(container:view) }
            if canActivate { send(operation:"activate",seconds:0) }
            else { promoting = video }
            return
        }
        discardPrepared()
        guard let web = makeWeb(video:video,listId:listId,index:index,seconds:seconds,paused:paused,preparing:false)
            else { fail(); return }
        browser = web
        if let view = parent { attach(container:view) }
    }

    weak var preview: UIView?
    var previewChanged: ((String) -> Void)?
    private var promoting = ""
    private var prepared: WKWebView?
    private var preparedID = ""
    private var preparedReady = false
    private var cover: URLSessionDataTask?
    private var covers: URLSession?
    private func coverSession() -> URLSession {
        if let covers { return covers }
        let c = URLSessionConfiguration.default
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.requestCachePolicy = .returnCacheDataElseLoad
        c.timeoutIntervalForRequest = 8
        let session = URLSession(configuration:c,delegate:RedirectGuard(),delegateQueue:nil)
        covers = session
        return session
    }

    func prepare(video: String, image: String) {
        guard video != preparedID else { return }
        discardPrepared()
        guard !video.isEmpty, !ProcessInfo.processInfo.isLowPowerModeEnabled else { return }
        if let url = URL(string:image), url.scheme == "https", let host = url.host?.lowercased(),
           host.hasSuffix(".ytimg.com") && url.user == nil && url.password == nil {
            cover = coverSession().dataTask(with:url) { _,_,_ in }
            cover?.resume()
        }
        preparedID = video
        prepared = makeWeb(video:video,listId:"",index:0,seconds:0,paused:false,preparing:true)
        if let web = prepared, let slot = preview {
            // The initial Shorts slot has not yet been laid out on a cold HOME.
            if slot.bounds.isEmpty, let size = parent?.window?.bounds.size {
                slot.bounds = CGRect(origin:.zero,size:size)
            }
            web.frame = slot.bounds
            web.accessibilityElementsHidden = true
            slot.addSubview(web)
        }
    }

    func discardPrepared() {
        cover?.cancel()
        cover = nil
        Self.releasePage(prepared)
        if preparedReady { previewChanged?("") }
        prepared = nil
        preparedID = ""
        preparedReady = false
    }

    private static func releasePage(_ web:WKWebView?) {
        web?.configuration.userContentController.removeScriptMessageHandler(forName:"playback")
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.stopLoading()
        web?.removeFromSuperview()
    }

    deinit {
        cover?.cancel()
        covers?.invalidateAndCancel()
        DispatchQueue.main.async { [browser, prepared] in
            Movie.releasePage(browser)
            Movie.releasePage(prepared)
        }
    }

    private func makeWeb(video:String, listId:String, index:Int32, seconds:Double,
                         paused:Bool, preparing:Bool) -> WKWebView? {
        guard let id = Bundle.main.bundleIdentifier?.lowercased(),
              let base = URL(string: "https://" + id),
              let file = Bundle.main.url(forResource: "Player", withExtension: "html"),
              let source = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        let args: [String: Any] = ["video":video, "index":index, "list":listId,
            "seconds":seconds, "paused":paused, "prepare":preparing, "origin":base.absoluteString]
        guard let data = try? JSONSerialization.data(withJSONObject: args),
              let json = String(data: data, encoding: .utf8) else { return nil }
        let options = WKWebViewConfiguration()
        options.websiteDataStore = dataStore
        options.allowsInlineMediaPlayback = true
        options.mediaTypesRequiringUserActionForPlayback = []
        options.allowsPictureInPictureMediaPlayback = true
        options.userContentController.addUserScript(WKUserScript(
            source: Self.inlineVideo, injectionTime: .atDocumentStart,
            forMainFrameOnly: false, in: .defaultClient))
        options.userContentController.addUserScript(WKUserScript(
            source:Self.mediaPage,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.page))
        options.userContentController.add(PlaybackMessages(self), name: "playback")
        let web = WKWebView(frame: parent?.bounds ?? .zero, configuration: options)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        web.allowsBackForwardNavigationGestures = false
        web.accessibilityIgnoresInvertColors = true
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.backgroundColor = .black
        web.isUserInteractionEnabled = false
        let safe = json.replacingOccurrences(of: "<", with: "\u{005c}u003c")
        web.loadHTMLString(source.replacingOccurrences(of: "__CONFIG__", with: safe), baseURL: base)
        return web
    }

    func clear() {
        promoting = ""
        Self.releasePage(browser)
        browser = nil
        if audioActive {
            audioActive = false
            try? AVAudioSession.sharedInstance().setActive(false, options:.notifyOthersOnDeactivation)
        }
        parent?.isHidden = true
    }

    func send(operation: String, seconds: Double) {
        guard seconds.isFinite else { return }
        if operation == "play" && browser != nil {
            guard !interruptedBySystem else { return }
            activateAudio()
            if UIApplication.shared.applicationState == .background {
                diagnostic?("В фоне запрошено продолжение текущего видео.")
            }
        }
        browser?.callAsyncJavaScript("control(op, value)", arguments: ["op":operation, "value":seconds],
                                    in: nil, in: .page, completionHandler: nil)
    }
    private func fail() {
        host?.receive(token: token, video: "", code: -1001, time: 0, duration: 0, index: -1, length: 0)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === prepared { discardPrepared() }
        else if webView === browser { fail() }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.navigationType == .linkActivated || action.targetFrame == nil {
            decisionHandler(.cancel)
        } else if action.targetFrame?.isMainFrame == true &&
                    action.request.url?.host?.lowercased() != Bundle.main.bundleIdentifier?.lowercased() &&
                    action.request.url?.absoluteString != "about:blank" {
            decisionHandler(.cancel)
        } else { decisionHandler(.allow) }
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if let next = prepared, message.webView === next {
            guard message.frameInfo.isMainFrame, let payload = message.body as? [String:Any] else { return }
            if payload["prepared"] as? String == preparedID {
                preparedReady = true
                previewChanged?(preparedID)
            }
            else if payload["code"] != nil { discardPrepared() }
            return
        }
        if !promoting.isEmpty, let web = browser, message.webView === web, message.frameInfo.isMainFrame,
           let payload = message.body as? [String:Any], payload["prepared"] as? String == promoting {
            promoting = ""
            send(operation:"activate",seconds:0)
            return
        }
        if let web = browser, message.webView === web, !message.frameInfo.isMainFrame,
           message.frameInfo.securityOrigin.host == "www.youtube.com",
           message.frameInfo.securityOrigin.protocol == "https",
           let frame = message.body as? [String:NSNumber],
           let w = frame["width"]?.doubleValue, let h = frame["height"]?.doubleValue,
           w.isFinite, h.isFinite, w > 0, h > 0, (0.25...4).contains(w / h) {
            aspectChanged?(CGFloat(w/h))
            return
        }
        guard let web = browser, message.webView === web, message.frameInfo.isMainFrame,
              let data = message.body as? [String:Any], let video = data["video"] as? String,
              let code = data["code"] as? NSNumber, let time = data["time"] as? NSNumber,
              let duration = data["duration"] as? NSNumber, let index = data["index"] as? NSNumber,
              let length = data["length"] as? NSNumber else { return }
        if code.intValue == 1 {
            if reportedPause && UIApplication.shared.applicationState == .background {
                diagnostic?("Плеер подтвердил воспроизведение после фоновой паузы.")
            }
            reportedPause = false
            // A cued or previously interrupted item may first acquire audio after load.
            if !audioActive && UIApplication.shared.applicationState == .active { activateAudio() }
        }
        if code.intValue == 2 && UIApplication.shared.applicationState != .active && !reportedPause {
            reportedPause = true
            diagnostic?("В фоне веб-плеер сообщил о паузе.")
        }
        host?.receive(token: token, video: video, code: code.int32Value, time: time.doubleValue,
                      duration: duration.doubleValue, index: index.int32Value, length: length.int32Value)
    }
}
