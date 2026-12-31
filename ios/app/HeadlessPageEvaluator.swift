import Dispatch
import Foundation
import WebKit

@MainActor
protocol PageEvaluating {
    func evaluate(url: URL, script: String, timeout: TimeInterval) async -> String?
}

extension PageEvaluating {
    func evaluate(url: URL, script: String) async -> String? {
        await evaluate(url: url, script: script, timeout: 8.0)
    }
}

@MainActor
final class HeadlessPageEvaluator: NSObject, WKNavigationDelegate, PageEvaluating {
    enum Event {
        case started, loaded, saved, empty, cancelled, timedOut, processTerminated, superseded
        case failed(Error)
    }

    private let sessionStore: RequestSessionStore
    private let page: (any PageEvaluating)?
    private let report: (Event) -> Void

    private var inFlight: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var waiters: [UUID: CheckedContinuation<String?, Never>] = [:]
    private(set) var webView: WKWebView?
    private var pendingScript: String?
    private var pageResult: CheckedContinuation<String?, Never>?

    init(sessionStore: RequestSessionStore, page: (any PageEvaluating)? = nil,
         report: @escaping (Event) -> Void = { _ in }) {
        self.sessionStore = sessionStore
        self.page = page
        self.report = report
        super.init()
    }

    // Concurrent callers share the first request and deadline. Only the last
    // cancellation stops the underlying page.
    func evaluate(url: URL, script: String, timeout: TimeInterval = 8.0) async -> String? {
        guard !Task.isCancelled else { return nil }
        let id = UUID()
        let result: String? = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                waiters[id] = continuation
                if inFlight == nil { start(url: url, script: script, timeout: timeout) }
            }
        } onCancel: {
            Task { @MainActor in self.cancel(id) }
        }
        return Task.isCancelled ? nil : result
    }

    private func start(url: URL, script: String, timeout: TimeInterval) {
        guard timeout.isFinite, timeout > 0 else {
            finish(nil, event: .timedOut)
            return
        }
        let deadline = DispatchTime.now() + timeout
        timer = Task { [weak self] in
            let now = DispatchTime.now().uptimeNanoseconds
            if deadline.uptimeNanoseconds > now {
                try? await Task.sleep(nanoseconds: deadline.uptimeNanoseconds - now)
            }
            guard !Task.isCancelled else { return }
            self?.finish(nil, event: .timedOut)
        }
        inFlight = Task { [page, sessionStore, weak self] in
            let revision = await sessionStore.revision
            guard !Task.isCancelled else { return }
            let value: String?
            if let page {
                value = await page.evaluate(url: url, script: script, timeout: timeout)
            } else {
                value = await self?.load(url: url, script: script)
            }
            guard let self, !Task.isCancelled else { return }
            guard DispatchTime.now() < deadline else {
                self.finish(nil, event: .timedOut)
                return
            }
            guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                self.finish(nil, event: .empty)
                return
            }
            let saved = await sessionStore.fill(value, ifUnchanged: revision)
            guard !Task.isCancelled else { return }
            self.finish(saved ? value : nil, event: saved ? .saved : .superseded)
        }
        report(.started)
    }

    private func cancel(_ id: UUID) {
        guard let waiter = waiters.removeValue(forKey: id) else { return }
        if waiters.isEmpty { finish(nil, event: .cancelled) }
        waiter.resume(returning: nil)
    }

    private func finish(_ value: String?, event: Event) {
        timer?.cancel()
        timer = nil
        if value == nil { inFlight?.cancel() }
        inFlight = nil
        releasePage(returning: nil)
        let pending = waiters
        waiters.removeAll()
        report(event)
        for waiter in pending.values { waiter.resume(returning: value) }
    }

    private func load(url: URL, script: String) async -> String? {
        await withCheckedContinuation { continuation in
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: configuration)
            view.isHidden = true
            view.navigationDelegate = self
            webView = view
            pendingScript = script
            pageResult = continuation
            if view.load(URLRequest(url: url)) == nil {
                finish(nil, event: .failed(URLError(.badURL)))
            }
        }
    }

    private func releasePage(returning value: String?) {
        let view = webView
        webView = nil
        view?.navigationDelegate = nil
        view?.uiDelegate = nil
        view?.stopLoading()
        view?.removeFromSuperview()
        pendingScript = nil
        let result = pageResult
        pageResult = nil
        result?.resume(returning: value)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView, let script = pendingScript else { return }
        pendingScript = nil
        report(.loaded)
        webView.evaluateJavaScript(script) { [weak self, weak webView] result, error in
            guard let self, let webView, webView === self.webView else { return }
            if let error {
                self.finish(nil, event: .failed(error))
            } else {
                self.releasePage(returning: result as? String)
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView else { return }
        finish(nil, event: .failed(error))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView else { return }
        finish(nil, event: .failed(error))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView else { return }
        finish(nil, event: .processTerminated)
    }
}
