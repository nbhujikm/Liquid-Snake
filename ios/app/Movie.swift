import UIKit
import WebKit
import LiquidSnakeCore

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

    private let dataStore: WKWebsiteDataStore
    init(dataStore: WKWebsiteDataStore) {
        self.dataStore = dataStore
        super.init()
    }
    weak var host: AppleHost?
    private var browser: WKWebView?
    private var token: Int32 = 0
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
        guard let id = Bundle.main.bundleIdentifier?.lowercased(),
              let base = URL(string: "https://" + id),
              let file = Bundle.main.url(forResource: "Player", withExtension: "html"),
              let source = try? String(contentsOf: file, encoding: .utf8) else { fail(); return }
        let args: [String: Any] = ["video":video, "index":index, "list":listId,
            "seconds":seconds, "paused":paused, "origin":base.absoluteString]
        guard let data = try? JSONSerialization.data(withJSONObject: args),
              let json = String(data: data, encoding: .utf8) else { fail(); return }
        let options = WKWebViewConfiguration()
        options.websiteDataStore = dataStore
        options.allowsInlineMediaPlayback = true
        options.mediaTypesRequiringUserActionForPlayback = []
        options.allowsPictureInPictureMediaPlayback = false
        options.userContentController.addUserScript(WKUserScript(
            source: Self.inlineVideo, injectionTime: .atDocumentStart,
            forMainFrameOnly: false, in: .defaultClient))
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
        browser = web
        if let view = parent { attach(container:view) }
        let safe = json.replacingOccurrences(of: "<", with: "\u{005c}u003c")
        web.loadHTMLString(source.replacingOccurrences(of: "__CONFIG__", with: safe), baseURL: base)
    }

    func clear() {
        browser?.configuration.userContentController.removeScriptMessageHandler(forName: "playback")
        browser?.navigationDelegate = nil
        browser?.stopLoading()
        browser?.removeFromSuperview()
        browser = nil
        parent?.isHidden = true
    }

    func send(operation: String, seconds: Double) {
        guard seconds.isFinite else { return }
        browser?.callAsyncJavaScript("control(op, value)", arguments: ["op":operation, "value":seconds],
                                    in: nil, in: .page, completionHandler: nil)
    }
    private func fail() {
        host?.receive(token: token, video: "", code: -1001, time: 0, duration: 0, index: -1, length: 0)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === browser { fail() }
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
        guard let web = browser, message.webView === web, message.frameInfo.isMainFrame,
              let data = message.body as? [String:Any], let video = data["video"] as? String,
              let code = data["code"] as? NSNumber, let time = data["time"] as? NSNumber,
              let duration = data["duration"] as? NSNumber, let index = data["index"] as? NSNumber,
              let length = data["length"] as? NSNumber else { return }
        host?.receive(token: token, video: video, code: code.int32Value, time: time.doubleValue,
                      duration: duration.doubleValue, index: index.int32Value, length: length.int32Value)
    }
}
