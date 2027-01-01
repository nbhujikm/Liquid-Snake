import Foundation
import Security

enum OAuthRegistration {
    static func client(_ id:String?, info:[String:Any]) -> String? {
        guard let id, !id.isEmpty else { return nil }
        let extra = info["OAuthAdditionalClients"] as? [String:String]
        let selected = id == (info["OAuthBundleID"] as? String) ? info["GIDClientID"] as? String : extra?[id]
        guard let selected, selected.hasSuffix(".apps.googleusercontent.com"),
              let urls = info["CFBundleURLTypes"] as? [[String:Any]],
              urls.contains(where:{ ($0["CFBundleURLSchemes"] as? [String])?.contains(
                selected.split(separator:".").reversed().joined(separator:".")) == true }) else { return nil }
        return selected
    }
}

enum WebFeedPolicy {
    static func allows(_ url:URL,method:String?) -> Bool {
        guard GuestPolicy.accepts(url) else { return false }
        if method == "GET" { return url.path == "/" && url.query == nil }
        return method == "POST" && (GuestPolicy.nextEndpoint(url) || [
            "/youtubei/v1/browse", "/youtubei/v1/navigation/resolve_url",
            "/youtubei/v1/notification/get_notification_menu",
            "/youtubei/v1/reel/reel_item_watch", "/youtubei/v1/reel/reel_watch_sequence"
        ].contains(url.path))
    }
}

/// Same guest-only allowlist as the Android host. No login cookies or redirects.
enum GuestPolicy {
    private static let allowed: Set<String> = [
        "VISITOR_INFO1_LIVE", "VISITOR_PRIVACY_METADATA", "YSC",
        "__Secure-YNID", "GPS", "__Secure-ROLLOUT_TOKEN"
    ]
    private enum MediaEndpoint { case visitor, player }
    private static func mediaEndpoint(_ url: URL) -> MediaEndpoint? {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
              url.fragment == nil else { return nil }
        switch (url.host, url.path) {
        case ("www.youtube.com", "/youtubei/v1/visitor_id"): return .visitor
        case ("youtubei.googleapis.com", "/youtubei/v1/player"): return .player
        default: return nil
        }
    }
    static func publicMediaRequest(_ url:URL) -> Bool { mediaEndpoint(url) != nil }
    static func playerRequest(_ url:URL) -> Bool { mediaEndpoint(url) == .player }
    static func nextEndpoint(_ url:URL) -> Bool {
        accepts(url) && url.fragment == nil && url.path == "/youtubei/v1/next"
    }
    static func playlistRequest(_ request:URLRequest) -> Bool {
        guard let url = request.url, nextEndpoint(url), request.httpMethod == "POST",
              let body = request.httpBody,
              let json = try? JSONSerialization.jsonObject(with:body) as? [String:Any],
              let id = json["playlistId"] as? String, !id.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              json["continuation"] == nil else { return false }
        return true
    }
    static func mediaPost(_ endpoint:URL, headers:[String:String], body:String) -> URLRequest {
        var request = URLRequest(url:endpoint,timeoutInterval:10)
        request.httpShouldHandleCookies = false
        request.allHTTPHeaderFields = headers.filter {
            !["authorization","cookie","proxy-authorization"].contains($0.key.lowercased())
        }
        request.httpMethod = "POST"
        request.httpBody = Data(body.utf8)
        return request
    }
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
    private struct Entry: Codable {
        let name, domain, value: String
        let expires: Date
        let secure, httpOnly: Bool
    }

    // Never promote a session cookie to a persistent identity.
    static func archive(_ cookies: [HTTPCookie]) throws -> Data {
        let entries = select(cookies, for: URL(string:"https://www.youtube.com/")!).compactMap { c -> Entry? in
            guard !c.isSessionOnly, let expiry = c.expiresDate else { return nil }
            return Entry(name:c.name,domain:c.domain,value:c.value,expires:expiry,
                         secure:c.isSecure,httpOnly:c.isHTTPOnly)
        }
        return try PropertyListEncoder().encode(entries)
    }
    static func restore(_ data: Data) -> [HTTPCookie] {
        guard let items = try? PropertyListDecoder().decode([Entry].self,from:data) else { return [] }
        let cookies = items.compactMap { e -> HTTPCookie? in
            var props: [HTTPCookiePropertyKey:Any] = [.name:e.name,.value:e.value,.domain:e.domain,
                                                      .path:"/",.expires:e.expires]
            if e.secure { props[.secure] = "TRUE" }
            if e.httpOnly { props[HTTPCookiePropertyKey(rawValue:"HttpOnly")] = "TRUE" }
            return HTTPCookie(properties:props)
        }
        return select(cookies,for:URL(string:"https://www.youtube.com/")!)
    }

    static func responseCookies(_ response: HTTPURLResponse) -> [HTTPCookie] {
        guard (200..<300).contains(response.statusCode), let url = response.url, accepts(url),
              url.path == "/" || url.path.hasPrefix("/youtubei/v1/"),
              let value = response.value(forHTTPHeaderField:"Set-Cookie") else { return [] }
        // Foundation may combine Set-Cookie fields. Never split a date such as "Wed, 09 Jun ...".
        let fields = value.replacingOccurrences(of:#",\s*(?=[A-Za-z0-9_-]+=)"#,
            with:"\n",options:.regularExpression).components(separatedBy:"\n")
        return fields.flatMap { field in
            HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":field],for:url)
        }.filter { cookie in
            allowed.contains(cookie.name) && cookie.path == "/" &&
                [".youtube.com",".www.youtube.com","www.youtube.com"].contains(cookie.domain.lowercased())
        }
    }
}

enum GuestVault {
    private static func key(_ account: String) -> [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:(Bundle.main.bundleIdentifier ?? "LiquidSnake") + ".guest",
         kSecAttrAccount as String:account]
    }
    static func load() -> [HTTPCookie] {
        guard let data = read("youtube.visitor") else { return [] }
        return GuestPolicy.restore(data)
    }
    static func lastVideo() -> String? {
        read("youtube.last").flatMap { String(data:$0,encoding:.utf8) }
    }
    static func saveVideo(_ id:String) {
        guard id.range(of:"^[A-Za-z0-9_-]{11}$",options:.regularExpression) != nil else { return }
        write(Data(id.utf8),"youtube.last")
    }
    private static func read(_ account:String) -> Data? {
        var query = key(account)
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary,&value) == errSecSuccess else { return nil }
        return value as? Data
    }
    static func save(_ cookies: [HTTPCookie]) {
        guard let data = try? GuestPolicy.archive(cookies) else { return }
        write(data,"youtube.visitor")
    }
    private static func write(_ data: Data, _ account: String) {
        let item = key(account)
        let fields: [String:Any] = [kSecValueData as String:data,
            kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(item as CFDictionary,fields as CFDictionary) == errSecItemNotFound {
            SecItemAdd(item.merging(fields) { _,new in new } as CFDictionary,nil)
        }
    }
}

final class RedirectGuard: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
