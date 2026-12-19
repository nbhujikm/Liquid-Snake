import Foundation

/// Same guest-only allowlist as the Android host. No login cookies or redirects.
enum GuestPolicy {
    private static let allowed: Set<String> = [
        "VISITOR_INFO1_LIVE", "VISITOR_PRIVACY_METADATA", "YSC",
        "__Secure-YNID", "GPS", "__Secure-ROLLOUT_TOKEN"
    ]
    static func accepts(_ url: URL) -> Bool {
        url.scheme == "https" && url.host?.lowercased() == "www.youtube.com" &&
        url.user == nil && url.password == nil && (url.port == nil || url.port == 443)
    }
    static func select(_ entries: [HTTPCookie], for url: URL) -> [HTTPCookie] {
        guard accepts(url) else { return [] }
        let domains = [".youtube.com", ".www.youtube.com", "www.youtube.com"]
        return entries.filter { cookie in
            allowed.contains(cookie.name) && domains.contains(cookie.domain.lowercased()) &&
            cookie.path == "/" && !cookie.value.isEmpty &&
            (cookie.expiresDate.map { $0 > Date() } ?? true)
        }
    }
    static func initialCookies(_ response: HTTPURLResponse) -> [HTTPCookie] {
        guard (200..<300).contains(response.statusCode),
              let url = response.url, url.absoluteString == "https://www.youtube.com/",
              let value = response.value(forHTTPHeaderField:"Set-Cookie") else { return [] }
        return select(HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":value],for:url),for:url)
    }
}

final class RedirectGuard: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
