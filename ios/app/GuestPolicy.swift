import Foundation
import Security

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

    static func initialCookies(_ response: HTTPURLResponse) -> [HTTPCookie] {
        guard (200..<300).contains(response.statusCode),
              let url = response.url, url.absoluteString == "https://www.youtube.com/",
              let value = response.value(forHTTPHeaderField:"Set-Cookie") else { return [] }
        return select(HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":value],for:url),for:url)
    }
}

enum GuestVault {
    private static var item: [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:(Bundle.main.bundleIdentifier ?? "LiquidSnake") + ".guest",
         kSecAttrAccount as String:"youtube.visitor"]
    }
    static func load() -> [HTTPCookie] {
        var query = item
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary,&value) == errSecSuccess,
              let data = value as? Data else { return [] }
        return GuestPolicy.restore(data)
    }
    static func save(_ cookies: [HTTPCookie]) {
        guard let data = try? GuestPolicy.archive(cookies) else { return }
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
