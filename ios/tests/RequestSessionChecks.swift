import Foundation
import WebKit

private final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var seconds: TimeInterval = 0

    func read() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return seconds
    }

    func advance(_ amount: TimeInterval) {
        lock.lock()
        seconds += amount
        lock.unlock()
    }
}

@MainActor
private final class MockPage: PageEvaluating {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let script = UUID().uuidString
    var config: WebEvaluationConfig { WebEvaluationConfig(url: url, script: script) }
    var result: String?
    var suspend = false
    private(set) var calls = 0
    private(set) var timeout: TimeInterval?
    private var started: CheckedContinuation<Void, Never>?
    private var pending: CheckedContinuation<String?, Never>?
    private var returned: CheckedContinuation<Bool, Never>?

    func evaluate(url: URL, script: String, timeout: TimeInterval) async -> String? {
        precondition(url == self.url && script == self.script)
        calls += 1
        self.timeout = timeout
        guard suspend else { return result }
        let value: String? = await withCheckedContinuation { continuation in
            precondition(pending == nil)
            pending = continuation
            started?.resume()
            started = nil
        }
        returned?.resume(returning: Task.isCancelled)
        returned = nil
        return value
    }

    func waitForStart() async {
        if pending == nil {
            await withCheckedContinuation { started = $0 }
        }
    }

    // Resume even after cancellation to model a late page callback.
    func complete(_ value: String, expectingCancellation: Bool = false) async {
        precondition(pending != nil)
        let cancelled: Bool = await withCheckedContinuation { continuation in
            returned = continuation
            pending?.resume(returning: value)
            pending = nil
        }
        precondition(cancelled == expectingCancellation)
    }
}

@main
struct RequestSessionChecks {
    static let payload = Data(#"{"context":{"client":{"visitorData":"visitor"}},"videoId":"AAAAAAAAAAA"}"#.utf8)

    static func main() async throws {
        try await serialization()
        try await expiry()
        try await responses()
        try await refusalsWithoutToken()
        try await concurrentRefusals()
        try await refusalAfterReset()
        await concurrentEvaluations()
        await invalidResults()
        await cancelledEvaluations()
        await evaluationTimeout()
        await supersededEvaluation()
        try await webLifecycle()
        try await automaticToken()
        try await refreshAfterRefusal()
        try await emptyRefresh()
        try await noRefresh()
        print("Request session checks passed")
    }

    @MainActor
    static func supersededEvaluation() async {
        let store = RequestSessionStore()
        let page = MockPage()
        page.suspend = true
        let evaluator = HeadlessPageEvaluator(sessionStore:store,page:page)
        let request = Task { await evaluator.evaluate(url:page.url,script:page.script) }
        await page.waitForStart()
        await store.update(token:"newer")
        await page.complete("stale")
        let result = await request.value
        let saved = await store.currentToken()
        precondition(result == nil && saved == "newer")
    }

    @MainActor
    static func webLifecycle() async throws {
        // No network or account. Observe the actual WebKit object during didFinish.
        var owner: HeadlessPageEvaluator?
        weak var evaluator: HeadlessPageEvaluator?
        weak var view: WKWebView?
        var loaded = false
        owner = HeadlessPageEvaluator(sessionStore:RequestSessionStore()) { event in
            if case .loaded = event {
                view = evaluator?.webView
                precondition(view?.configuration.websiteDataStore.isPersistent == false)
                loaded = true
            }
        }
        evaluator = owner
        let value = await owner!.evaluate(url:URL(string:"about:blank")!,script:"'local-test'")
        precondition(loaded && value == "local-test" && owner?.webView == nil)
        precondition(view?.navigationDelegate == nil && view?.uiDelegate == nil)
        owner = nil
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        while (evaluator != nil || view != nil) && ProcessInfo.processInfo.systemUptime < deadline {
            try await Task.sleep(nanoseconds:10_000_000)
        }
        precondition(evaluator == nil && view == nil,"WebKit page retained after evaluation")
    }

    static func post(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = payload
        return request
    }

    static func reply(_ request: URLRequest, status: Int) -> (Data, HTTPURLResponse) {
        let http = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (Data(String(status).utf8), http)
    }

    static func checkBody(_ request: URLRequest, token: String) throws {
        let root = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String:Any]
        let dimensions = root["serviceIntegrityDimensions"] as! [String:String]
        let context = root["context"] as! [String:Any]
        let client = context["client"] as! [String:String]
        precondition(dimensions == ["poToken": token])
        precondition(client["visitorData"] == "visitor" && root["videoId"] as? String == "AAAAAAAAAAA")
    }

    @MainActor
    static func automaticToken() async throws {
        let store = RequestSessionStore()
        let page = MockPage()
        page.result = "first"
        let session = GuestJSONSession(store: store, pageEvaluator: page, config: page.config)
        var sends = 0
        for _ in 0..<2 {
            let response = try await session.send(post(page.url)) { request in
                sends += 1
                try checkBody(request, token: "first")
                return reply(request, status: 200)
            }
            let saved = await store.currentToken()
            precondition(response.http.statusCode == 200 && saved == "first")
        }
        precondition(sends == 2 && page.calls == 1)
    }

    @MainActor
    static func refreshAfterRefusal() async throws {
        for finalStatus in [200, 403] {
            let store = RequestSessionStore()
            await store.update(RequestSessionContext(integrityToken: "old", dimensions: ["extra": "old"]))
            let page = MockPage()
            page.result = "new"
            let evaluator = HeadlessPageEvaluator(sessionStore: store, page: page)
            let session = GuestJSONSession(store: store, pageEvaluator: evaluator, config: page.config)
            let original = post(page.url)
            var sends = 0
            let response = try await session.send(original) { request in
                sends += 1
                precondition(sends <= 2 && request.url == original.url && request.httpMethod == "POST")
                precondition(request.allHTTPHeaderFields == original.allHTTPHeaderFields)
                if sends == 1 {
                    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String:Any]
                    let dimensions = body["serviceIntegrityDimensions"] as! [String:String]
                    precondition(dimensions == ["poToken": "old", "extra": "old"] && page.calls == 0)
                    return reply(request, status: 403)
                }
                try checkBody(request, token: "new")
                return reply(request, status: finalStatus)
            }
            let saved = await store.currentToken()
            precondition(sends == 2 && page.calls == 1)
            precondition(response.http.statusCode == finalStatus && response.data == Data(String(finalStatus).utf8))
            precondition(response.cleared == (finalStatus == 403) && saved == (finalStatus == 403 ? nil : "new"))
        }
    }

    @MainActor
    static func emptyRefresh() async throws {
        let store = RequestSessionStore()
        await store.update(token: "old")
        let page = MockPage()
        let session = GuestJSONSession(store: store, pageEvaluator: page, config: page.config)
        var sends = 0
        let response = try await session.send(post(page.url)) { request in
            sends += 1
            if sends == 1 {
                try checkBody(request, token: "old")
            } else {
                precondition(sends == 2 && request.httpBody == payload)
            }
            return reply(request, status: 403)
        }
        let saved = await store.currentToken()
        precondition(sends == 2 && page.calls == 1 && saved == nil)
        precondition(response.http.statusCode == 403 && !response.cleared)
    }

    @MainActor
    static func noRefresh() async throws {
        let store = RequestSessionStore()
        let page = MockPage()
        let disabled = GuestJSONSession(store: store, pageEvaluator: page, config: nil)
        let session = GuestJSONSession(store: store, pageEvaluator: page, config: page.config)
        var sends = 0
        for transport in [disabled, session] {
            let response = try await transport.send(post(page.url)) { request in
                sends += 1
                precondition(request.httpBody == payload)
                return reply(request, status: 403)
            }
            precondition(!response.cleared && response.http.statusCode == 403)
        }
        precondition(sends == 2 && page.calls == 1)

        await store.update(token: "previous")
        let stale = try await session.send(post(page.url)) { request in
            sends += 1
            try checkBody(request, token: "previous")
            await store.update(token: "current")
            return reply(request, status: 403)
        }
        let current = await store.currentToken()
        precondition(!stale.cleared && current == "current" && sends == 3 && page.calls == 1)
    }

    @MainActor
    static func concurrentEvaluations() async {
        let store = RequestSessionStore()
        let page = MockPage()
        page.suspend = true
        let evaluator = HeadlessPageEvaluator(sessionStore: store, page: page)
        let first = Task { await evaluator.evaluate(url: page.url, script: page.script) }
        await page.waitForStart()
        let token = UUID().uuidString
        // The second call joins on MainActor before the queued completion can run.
        let completion = Task { @MainActor in await page.complete(token) }
        let second = await evaluator.evaluate(url: page.url, script: page.script)
        let firstResult = await first.value
        await completion.value
        let saved = await store.currentToken()
        precondition(page.calls == 1 && page.timeout == 8.0)
        precondition(firstResult == token && second == token && saved == token)

        page.suspend = false
        page.result = UUID().uuidString
        let next = await evaluator.evaluate(url: page.url, script: page.script, timeout: 3)
        let updated = await store.currentToken()
        precondition(page.calls == 2 && page.timeout == 3 && next == page.result && updated == next)
    }

    @MainActor
    static func invalidResults() async {
        let store = RequestSessionStore()
        let page = MockPage()
        let evaluator = HeadlessPageEvaluator(sessionStore: store, page: page)
        await store.update(token: "existing")
        for value in [nil, "", " \n"] as [String?] {
            page.result = value
            let result = await evaluator.evaluate(url: page.url, script: page.script)
            let saved = await store.currentToken()
            precondition(result == nil && saved == "existing")
        }
    }

    @MainActor
    static func cancelledEvaluations() async {
        let store = RequestSessionStore()
        let page = MockPage()
        page.suspend = true
        let evaluator = HeadlessPageEvaluator(sessionStore: store, page: page)
        let first = Task { await evaluator.evaluate(url: page.url, script: page.script) }
        await page.waitForStart()
        let completion = Task { @MainActor in
            first.cancel()
            let cancelled = await first.value
            precondition(cancelled == nil)
            await page.complete("remaining")
        }
        let remaining = await evaluator.evaluate(url: page.url, script: page.script)
        await completion.value
        precondition(remaining == "remaining" && page.calls == 1)

        let last = Task { await evaluator.evaluate(url: page.url, script: page.script) }
        await page.waitForStart()
        last.cancel()
        let cancelled = await last.value
        precondition(cancelled == nil)
        await page.complete("late", expectingCancellation: true)
        page.suspend = false
        let retry = await evaluator.evaluate(url: page.url, script: page.script)
        let saved = await store.currentToken()
        precondition(retry == nil && page.calls == 3 && saved == "remaining")
    }

    @MainActor
    static func evaluationTimeout() async {
        let store = RequestSessionStore()
        let page = MockPage()
        page.suspend = true
        let evaluator = HeadlessPageEvaluator(sessionStore: store, page: page)
        let expired = await evaluator.evaluate(url: page.url, script: page.script, timeout: 0)
        precondition(expired == nil && page.calls == 0)
        // A page that ignores cancellation must not hold up the caller or a retry.
        let result = await evaluator.evaluate(url: page.url, script: page.script, timeout: 0.1)
        precondition(result == nil && page.calls == 1)
        page.suspend = false
        page.result = "retry"
        let retry = await evaluator.evaluate(url: page.url, script: page.script)
        await page.complete("late", expectingCancellation: true)
        let saved = await store.currentToken()
        precondition(retry == "retry" && saved == retry)
    }

    static func serialization() async throws {
        let store = RequestSessionStore()
        let original = try await store.prepare(payload)
        precondition(original.body == payload)

        let token = "test\"token\\value"
        await store.update(token: token)
        let filled = try await store.prepare(payload)
        let root = try JSONSerialization.jsonObject(with: filled.body!) as! [String:Any]
        let context = root["context"] as! [String:Any]
        let client = context["client"] as! [String:String]
        precondition(client["visitorData"] == "visitor" && root["videoId"] as? String == "AAAAAAAAAAA")
        precondition(root["serviceIntegrityDimensions"] as? [String:String] == ["poToken":token])
        precondition(context["serviceIntegrityDimensions"] == nil)
        let get = try await store.prepare(nil)
        precondition(get.body == nil)

        await store.update(RequestSessionContext(integrityToken: token, dimensions: ["extra":"test"]))
        let custom = try await store.prepare(payload)
        let json = try JSONSerialization.jsonObject(with: custom.body!) as! [String:Any]
        precondition(json["serviceIntegrityDimensions"] as? [String:String] == ["poToken":token, "extra":"test"])

        for empty in [nil, "", " \n"] as [String?] {
            await store.update(token: token)
            await store.update(token: empty)
            let plain = try await store.prepare(payload)
            precondition(plain.body == payload)
        }
    }

    static func expiry() async throws {
        let clock = TestClock()
        let store = RequestSessionStore(now: { clock.read() })
        await store.update(token: "initial")
        clock.advance(14_399)
        let fresh = await store.currentToken()
        precondition(fresh == "initial")
        clock.advance(1)
        let expired = try await store.prepare(payload)
        let token = await store.currentToken()
        precondition(expired.body == payload && token == nil)

        let short = RequestSessionStore(ttl: 10, now: { clock.read() })
        await short.update(token: "old")
        clock.advance(9)
        await short.update(token: "new")
        clock.advance(1)
        let renewed = await short.currentToken()
        precondition(renewed == "new")
        await short.clear()
        let cleared = await short.currentToken()
        precondition(cleared == nil)
    }

    static func responses() async throws {
        let store = RequestSessionStore()
        await store.update(token: "old")
        let first = try await store.prepare(payload)
        await store.update(token: "new")
        let second = try await store.prepare(payload)
        let late = await store.handleResponse(status: 403, for: first)
        let other = await store.handleResponse(status: 503, for: second)
        let current = await store.currentToken()
        precondition(!late && !other && current == "new")
        let cleared = await store.handleResponse(status: 403, for: second)
        let next = try await store.prepare(payload)
        precondition(cleared && next.body == payload)
    }

    static func refusalsWithoutToken() async throws {
        let store = RequestSessionStore()
        let plain = try await store.prepare(payload)
        await store.update(token: "active")
        let get = try await store.prepare(nil)
        let late = await store.handleResponse(status: 403, for: plain)
        let cleared = await store.handleResponse(status: 403, for: get)
        let current = await store.currentToken()
        precondition(!late && !cleared && current == "active")
    }

    static func concurrentRefusals() async throws {
        let store = RequestSessionStore()
        await store.update(token: "initial")
        let first = try await store.prepare(payload)
        let second = try await store.prepare(payload)

        async let a = store.handleResponse(status: 403, for: first)
        async let b = store.handleResponse(status: 403, for: second)
        let (firstCleared, secondCleared) = await (a, b)
        let current = await store.currentToken()
        precondition(firstCleared != secondCleared && current == nil)
    }

    static func refusalAfterReset() async throws {
        let store = RequestSessionStore()
        await store.update(token: "same-value")
        let pending = try await store.prepare(payload)
        await store.clear()
        // The token string alone cannot distinguish two revisions.
        await store.update(token: "same-value")
        let cleared = await store.handleResponse(status: 403, for: pending)
        let current = await store.currentToken()
        precondition(!cleared && current == "same-value")
    }
}
