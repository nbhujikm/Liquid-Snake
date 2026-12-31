import Foundation

struct WebEvaluationConfig: Sendable {
    let url: URL
    let script: String
}

struct RequestSessionContext: Sendable {
    let integrityToken: String
    var dimensions: [String:String] = [:]
}

// One store per guest transport. Only the request body carries the token.
actor RequestSessionStore {
    struct Prepared: Sendable {
        let body: Data?
        // Only a body carrying the token can invalidate its revision.
        fileprivate let tokenRevision: UInt64?
    }

    private let ttl: TimeInterval
    private let now: @Sendable () -> TimeInterval
    private var context: RequestSessionContext?
    private var updatedAt: TimeInterval = 0
    private(set) var revision: UInt64 = 0

    init(ttl: TimeInterval = 14_400,
         now: @escaping @Sendable () -> TimeInterval = { Date.timeIntervalSinceReferenceDate }) {
        self.ttl = ttl
        self.now = now
    }

    func update(token: String?) {
        update(token.map { RequestSessionContext(integrityToken: $0) })
    }

    func update(_ value: RequestSessionContext?) {
        guard let value, !value.integrityToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            clear()
            return
        }
        revision += 1
        context = value
        updatedAt = now()
    }

    func currentToken() -> String? {
        guard let context else { return nil }
        let age = now() - updatedAt
        guard age >= 0, age < ttl else {
            clear()
            return nil
        }
        return context.integrityToken
    }

    func clear() {
        revision += 1
        context = nil
    }

    fileprivate func missingTokenRevision() -> UInt64? {
        currentToken() == nil ? revision : nil
    }

    // HeadlessPageEvaluator already writes to this store. A result-only evaluator
    // may fill the original miss, but must never replace a newer revision.
    @discardableResult
    func fill(_ token: String, ifUnchanged expected: UInt64) -> Bool {
        guard !Task.isCancelled, revision == expected,
              !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        update(token: token)
        return true
    }

    // Take the token and its revision in one actor turn. With no token, keep
    // the original Kotlin payload byte-for-byte, including visitorData.
    func prepare(_ body: Data?) throws -> Prepared {
        guard let token = currentToken(), let body else {
            return Prepared(body: body, tokenRevision: nil)
        }
        guard var root = try JSONSerialization.jsonObject(with: body) as? [String:Any] else {
            throw CocoaError(.propertyListReadCorrupt)
        }
        var dimensions = context?.dimensions ?? [:]
        dimensions["poToken"] = token
        root["serviceIntegrityDimensions"] = dimensions
        return Prepared(body: try JSONSerialization.data(withJSONObject: root), tokenRevision: revision)
    }

    // A late refusal must not invalidate an update made while the request was in flight.
    func handleResponse(status: Int, for request: Prepared) -> Bool {
        guard status == 403, request.tokenRevision == revision, context != nil else { return false }
        clear()
        return true
    }
}

@MainActor
struct GuestJSONSession {
    let store: RequestSessionStore
    let pageEvaluator: (any PageEvaluating)?
    let config: WebEvaluationConfig?

    func send(_ original: URLRequest, using load: @MainActor (URLRequest) async throws -> (Data, HTTPURLResponse))
        async throws -> (data: Data, http: HTTPURLResponse, cleared: Bool) {
        @MainActor func attempt() async throws -> (data: Data, http: HTTPURLResponse, cleared: Bool) {
            try Task.checkCancellation()
            if let pageEvaluator, let config, let revision = await store.missingTokenRevision() {
                try Task.checkCancellation()
                let token = await pageEvaluator.evaluate(url: config.url, script: config.script)
                try Task.checkCancellation()
                if let token { await store.fill(token, ifUnchanged: revision) }
            }

            // Rebuild each attempt from the original payload, including visitorData.
            let prepared = try await store.prepare(original.httpBody)
            var request = original
            request.httpBody = prepared.body
            try Task.checkCancellation()
            let (data, http) = try await load(request)
            try Task.checkCancellation()
            var cleared = false
            if http.statusCode == 403 {
                cleared = await store.handleResponse(status: http.statusCode, for: prepared)
            }
            return (data, http, cleared)
        }

        let first = try await attempt()
        guard first.cleared, pageEvaluator != nil, config != nil else { return first }
        return try await attempt()
    }
}
