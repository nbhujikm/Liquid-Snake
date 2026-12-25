import UIKit
import AVFoundation
import WebKit
import AVKit
import LiquidSnakeCore

final class MovieContainer: UIView {
    var showControls = false {
        didSet { if oldValue != showControls { changed?() } }
    }
    var changed: (() -> Void)?
}

final class Movie: NSObject, WebSurface, Mount, WKScriptMessageHandler, WKNavigationDelegate {
    private static let presentation = """
    (() => {
        if (location.origin !== "https://www.youtube.com" || !location.pathname.startsWith("/embed/")) return;
        const mount = () => {
            if (!document.head) return false;
            const style = document.createElement("style");
            style.textContent = [
                "html:not([data-ls-controls]) body:not(:has(.ad-showing,.ad-interrupting)) video::-webkit-media-controls,",
                "html:not([data-ls-controls]) body:not(:has(.ad-showing,.ad-interrupting)) > #player-controls,",
                "html:not([data-ls-controls]) #movie_player:not(.ad-showing):not(.ad-interrupting) :is(",
                "#player-controls,.ytp-chrome-top,.ytp-chrome-bottom,.ytp-gradient-top,.ytp-gradient-bottom,",
                ".ytp-large-play-button,.ytp-pause-overlay,.ytp-endscreen-content,.ytp-ce-element,",
                ".ytp-settings-menu,.ytp-tooltip,.ytp-bezel,.ytp-mobile-controls,.ytp-touch-response",
                "){display:none!important}"
            ].join(" ");
            document.head.appendChild(style);
            return true;
        };
        if (!mount()) {
            const pending = new MutationObserver(() => { if (mount()) pending.disconnect(); });
            pending.observe(document,{childList:true,subtree:true});
        }
    })();
    """

    private func updateControls() {
        guard let browser else { return }
        let shown = (parent as? MovieContainer)?.showControls == true
        browser.isUserInteractionEnabled = shown
        browser.accessibilityElementsHidden = !shown
        guard let frame = playbackFrame else { return }
        browser.callAsyncJavaScript("document.documentElement.toggleAttribute('data-ls-controls',shown)",
            arguments:["shown":shown],in:frame,in:.defaultClient,completionHandler:nil)
    }

    // Only observe video layout and actual system presentation in the embed.
    private static let mediaPage = """
    (() => {
        if (location.origin !== "https://www.youtube.com" || !location.pathname.startsWith("/embed/")) return;
        let current;
        const measure = event => {
            const video = event.target;
            if (!(video instanceof HTMLVideoElement)) return;
            if (event.type === "playing") current = video;
            if (video !== current) return;
            const pip = video.webkitPresentationMode === "picture-in-picture" ||
                document.pictureInPictureElement === video;
            window.webkit.messageHandlers.playback.postMessage({
                width:video.videoWidth, height:video.videoHeight, pip
            });
        };
        for (const type of ["playing","resize","webkitpresentationmodechanged","enterpictureinpicture","leavepictureinpicture"])
            document.addEventListener(type,measure,true);
    })();
    """

    private var playbackFrame: WKFrameInfo?
    private var inPip = false
    func pipSupported() -> Bool { AVPictureInPictureController.isPictureInPictureSupported() }
    func pipVisible() -> Bool { inPip }
    func openPip() -> Bool {
        guard pipSupported(), let web = browser, let frame = playbackFrame else { return false }
        let ticket = token
        let request = """
        const video = Array.from(document.querySelectorAll('video')).find(v => !v.paused && !v.ended);
        if (!video || video.disablePictureInPicture) return false;
        if (video.webkitSupportsPresentationMode?.('picture-in-picture')) {
            video.webkitSetPresentationMode('picture-in-picture');
            return true;
        }
        if (!document.pictureInPictureEnabled || !video.requestPictureInPicture) return false;
        await video.requestPictureInPicture();
        return true;
        """
        web.callAsyncJavaScript(request,arguments:[:],in:frame,in:.page) { [weak self, weak web] result in
            guard let self, self.token == ticket, self.browser === web else { return }
            if case .success(let value) = result, value as? Bool == true { return }
            self.diagnostic?("Системный PiP недоступен для этого видео.")
        }
        return true
    }

    var aspectChanged: ((CGFloat) -> Void)?
    var diagnostic: ((String) -> Void)?
    private var reportedPause = false
    private var interruptedBySystem = false
    private let dataStore: WKWebsiteDataStore
    init(dataStore: WKWebsiteDataStore) {
        self.dataStore = dataStore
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
    func backgroundReady() -> Bool { inPip && audioActive && browser != nil }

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
        (view as? MovieContainer)?.changed = { [weak self] in self?.updateControls() }
        view.isHidden = browser == nil
        if let web = browser {
            // The active slot limits interaction to the embedded controls mode.
            updateControls()
            web.frame = view.bounds
            view.addSubview(web)
        }
    }
    func detach(container: Any) {
        guard let view = container as? UIView, view === parent else { return }
        (view as? MovieContainer)?.changed = nil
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
        if listId.isEmpty && !paused && seconds == 0, let ready = staged.removeValue(forKey:video) {
            let canActivate = cued.remove(video) != nil
            if video == preparedID {
                preparedID = ""
                previewChanged?("")
            }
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
    private var staged: [String:WKWebView] = [:]
    private var cued = Set<String>()
    private var preparedID = ""
    private var cover: URLSessionDataTask?
    private lazy var covers: URLSession = {
        let c = URLSessionConfiguration.default
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.requestCachePolicy = .returnCacheDataElseLoad
        c.timeoutIntervalForRequest = 8
        return URLSession(configuration:c,delegate:RedirectGuard(),delegateQueue:nil)
    }()

    func prepare(video: String, image: String) {
        stageShorts(video:video,image:image,following:"")
    }
    func stageShorts(video: String, image: String, following: String) {
        guard !video.isEmpty, !ProcessInfo.processInfo.isLowPowerModeEnabled else {
            discardPrepared()
            return
        }
        let second = following != video && ProcessInfo.processInfo.thermalState.rawValue < ProcessInfo.ThermalState.serious.rawValue
            ? following : ""
        for id in Array(staged.keys) where id != video && id != second { removeStaged(id) }
        if preparedID != video {
            cover?.cancel()
            if let url = URL(string:image), url.scheme == "https", let host = url.host?.lowercased(),
               host.hasSuffix(".ytimg.com") && url.user == nil && url.password == nil {
                cover = covers.dataTask(with:url) { _,_,_ in }
                cover?.resume()
            }
            preparedID = video
            previewChanged?(cued.contains(video) ? video : "")
        }
        for id in [video,second] where !id.isEmpty && staged[id] == nil {
            guard let web = makeWeb(video:id,listId:"",index:0,seconds:0,paused:false,preparing:true) else { continue }
            staged[id] = web
            web.accessibilityElementsHidden = true
            if let slot = preview {
                if slot.bounds.isEmpty, let size = parent?.window?.bounds.size {
                    slot.bounds = CGRect(origin:.zero,size:size)
                }
                web.frame = slot.bounds
                slot.insertSubview(web,at:0)
            }
        }
        if let web = staged[video] { preview?.bringSubviewToFront(web) }
    }
    private func removeStaged(_ id: String) {
        guard let web = staged.removeValue(forKey:id) else { return }
        cued.remove(id)
        web.configuration.userContentController.removeScriptMessageHandler(forName:"playback")
        web.navigationDelegate = nil
        web.stopLoading()
        web.removeFromSuperview()
        if id == preparedID {
            preparedID = ""
            previewChanged?("")
        }
    }
    func discardPrepared() {
        cover?.cancel()
        cover = nil
        for id in Array(staged.keys) { removeStaged(id) }
        preparedID = ""
    }

    private static let template = Bundle.main.url(forResource:"Player",withExtension:"html").flatMap {
        try? String(contentsOf:$0,encoding:.utf8)
    }

    private func makeWeb(video:String, listId:String, index:Int32, seconds:Double,
                         paused:Bool, preparing:Bool) -> WKWebView? {
        guard let id = Bundle.main.bundleIdentifier?.lowercased(),
              let base = URL(string: "https://" + id),
              let source = Self.template else { return nil }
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
            source:Self.presentation,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
        options.userContentController.addUserScript(WKUserScript(
            source:Self.mediaPage,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.page))
        options.userContentController.add(self, name: "playback")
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
        inPip = false
        playbackFrame = nil
        promoting = ""
        browser?.configuration.userContentController.removeScriptMessageHandler(forName: "playback")
        browser?.navigationDelegate = nil
        browser?.stopLoading()
        browser?.removeFromSuperview()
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
        if let id = staged.first(where:{ $0.value === webView })?.key { removeStaged(id) }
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
        if let id = staged.first(where:{ $0.value === message.webView })?.key {
            guard message.frameInfo.isMainFrame, let payload = message.body as? [String:Any] else { return }
            if payload["prepared"] as? String == id {
                cued.insert(id)
                if id == preparedID { previewChanged?(id) }
            } else if payload["code"] != nil { removeStaged(id) }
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
           let pip = frame["pip"]?.boolValue {
            playbackFrame = message.frameInfo
            updateControls()
            if inPip != pip {
                inPip = pip
                diagnostic?(pip ? "Системный PiP включён" : "Системный PiP закрыт")
                if !pip { host?.pipClosed() }
            }
            if let w = frame["width"]?.doubleValue, let h = frame["height"]?.doubleValue,
               w.isFinite, h.isFinite, w > 0, h > 0, (0.25...4).contains(w / h) {
                aspectChanged?(CGFloat(w/h))
            }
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
