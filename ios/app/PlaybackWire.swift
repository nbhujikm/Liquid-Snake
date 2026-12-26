import Foundation

struct PlaybackMetric: Sendable {
    let stage: String
    var result = "OK"
    var request = 0
    var http = 0
    var declared: Int64 = -1
    var received: Int64 = -1
    var body = ""
    var chunks = -1
    var position: Int64 = -1
    var processed: Int64 = -1
    var domain: String?
    var code: Int?
    var cause: Int?

    mutating func capture(_ error:NSError?) {
        guard let error else { return }
        domain = error.domain
        code = error.code
        cause = (error.userInfo[NSUnderlyingErrorKey] as? NSError)?.code
    }
}

struct StreamError: Error, CustomStringConvertible {
    let description: String
    let metric: PlaybackMetric?
    init(_ message: String, metric:PlaybackMetric? = nil) {
        description = message
        self.metric = metric
    }
}

// URLSession still refuses automatic redirects. Only the native player's
// initial GET may move between YouTube pages for the very same content.
enum WatchPage {
    enum Refusal: String, Error {
        case consent = "нужно согласие YouTube"
        case login = "требуется вход в YouTube"
        case challenge = "требуется проверка YouTube"
        case missing = "нет адреса перехода"
        case target = "переход вне страницы ролика"
        case different = "изменился идентификатор ролика"
        case loop = "цикл перенаправлений"
        case limit = "слишком много перенаправлений"
    }

    private static func videoIDs(_ url: URL) -> [String] {
        let items = URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems ?? []
        return items.filter { $0.name == "v" }.map { $0.value ?? "" }
    }

    private static func destination(_ response: HTTPURLResponse, from: URL, id: String) throws -> URL {
        guard let location = response.value(forHTTPHeaderField:"Location"), !location.isEmpty,
              let url = URL(string:location,relativeTo:from)?.absoluteURL else { throw Refusal.missing }
        guard url.scheme == "https", let host = url.host?.lowercased(),
              url.user == nil, url.password == nil, url.port == nil || url.port == 443,
              url.fragment == nil else { throw Refusal.target }
        switch host {
        case "consent.youtube.com","consent.google.com": throw Refusal.consent
        case "accounts.google.com","accounts.youtube.com": throw Refusal.login
        case "www.google.com","sorry.google.com":
            if url.path.hasPrefix("/sorry") { throw Refusal.challenge }
            throw Refusal.target
        case "www.youtube.com","m.youtube.com","youtube.com": break
        default: throw Refusal.target
        }
        let ids = videoIDs(url)
        switch url.path {
        case "/watch":
            guard ids == [id] else { throw Refusal.different }
        case "/shorts/" + id:
            guard ids.isEmpty || ids == [id] else { throw Refusal.different }
        case "/signin", "/login": throw Refusal.login
        case "/sorry", "/verify": throw Refusal.challenge
        default: throw Refusal.target
        }
        return url
    }

    static func load(_ initial: URLRequest, get: (URLRequest) async throws -> (Data,URLResponse)) async throws -> (Data,URLResponse) {
        guard initial.httpMethod == "GET", initial.httpBody == nil, let url = initial.url,
              url.scheme == "https", url.host == "www.youtube.com", url.path == "/watch",
              let id = videoIDs(url).first, videoIDs(url) == [id],
              id.range(of:"^[A-Za-z0-9_-]{11}$",options:.regularExpression) != nil
        else { return try await get(initial) }

        var current = url
        var request = initial
        var visited: Set<URL> = [url]
        while true {
            try Task.checkCancellation()
            let result = try await get(request)
            try Task.checkCancellation()
            guard let http = result.1 as? HTTPURLResponse,
                  [301,302,303,307,308].contains(http.statusCode) else { return result }
            do {
                let next = try destination(http,from:current,id:id)
                guard visited.count < 4 else { throw Refusal.limit }
                guard visited.insert(next).inserted else { throw Refusal.loop }
                if next.host == url.host {
                    request = initial
                    request.url = next
                } else {
                    // Never forward guest cookies or other credentials across origins.
                    request = URLRequest(url:next,timeoutInterval:initial.timeoutInterval)
                    request.httpShouldHandleCookies = false
                    request.setValue("text/html",forHTTPHeaderField:"Accept")
                }
                current = next
            } catch let error as Refusal {
                // Only fixed local diagnostics cross the bridge, never Location or HTML.
                return (Data(error.rawValue.utf8),http)
            }
        }
    }
}
