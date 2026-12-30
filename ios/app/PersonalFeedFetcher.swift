import Foundation
import CryptoKit
import WebKit

@MainActor
final class PersonalFeedFetcher {
    // Only NET's feed endpoints may use the signed-in WebKit profile.
    func hasSession(in store: WKWebsiteDataStore) async -> Bool {
        let url = URL(string:"https://www.youtube.com/youtubei/v1/browse")!
        return await cookies(in:store,for:url).contains { isToken($0) }
    }

    private func isToken(_ cookie: HTTPCookie) -> Bool {
        cookie.name == "SAPISID" || cookie.name == "__Secure-3PAPISID"
    }

    private func cookies(in store:WKWebsiteDataStore,for url:URL) async -> [HTTPCookie] {
        await getCookies(from:store).filter { cookie in
            matchesDomain(cookie) && !cookie.value.isEmpty &&
                (cookie.expiresDate.map { $0 > Date() } ?? true) &&
                (url.path == cookie.path || url.path.hasPrefix(cookie.path.hasSuffix("/") ? cookie.path : cookie.path + "/"))
        }
    }

    func prepare(_ original:URLRequest,in store:WKWebsiteDataStore) async throws -> URLRequest {
        guard let url = original.url, WebFeedPolicy.allows(url,method:original.httpMethod) else {
            throw URLError(.unsupportedURL)
        }
        let active = await cookies(in:store,for:url)
        try Task.checkCancellation()
        guard let token = active.first(where:{ isToken($0) }) else { throw URLError(.userAuthenticationRequired) }
        var request = original
        request.httpShouldHandleCookies = false
        request.setValue(HTTPCookie.requestHeaderFields(with:active)["Cookie"],forHTTPHeaderField:"Cookie")
        if original.httpMethod == "POST" {
            let origin = "https://www.youtube.com"
            request.setValue(origin + "/",forHTTPHeaderField:"Referer")
            request.setValue(makeSapisidHash(sapisid:token.value,origin:origin),forHTTPHeaderField:"Authorization")
        }
        return request
    }

    func updates(_ http:HTTPURLResponse) -> [HTTPCookie] {
        guard (200...299).contains(http.statusCode), let url = http.url, GuestPolicy.accepts(url),
              let header = http.value(forHTTPHeaderField:"Set-Cookie") else { return [] }
        // Keep commas inside Expires dates.
        let fields = header.replacingOccurrences(
            of: #",\s*(?=[!#$%&'*+.^_~|`0-9A-Za-z-]+=)"#, with: "\n", options:.regularExpression
        ).components(separatedBy:.newlines)
        return fields.flatMap {
            HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":$0],for:url)
        }.filter { matchesDomain($0) }
    }

    private func matchesDomain(_ cookie: HTTPCookie) -> Bool {
        ["youtube.com", ".youtube.com", "www.youtube.com", ".www.youtube.com"].contains(cookie.domain.lowercased())
    }

    private func getCookies(from store: WKWebsiteDataStore) async -> [HTTPCookie] {
        await withCheckedContinuation { continuation in
            store.httpCookieStore.getAllCookies { continuation.resume(returning: $0) }
        }
    }

    private func makeSapisidHash(sapisid: String, origin: String) -> String {
        let timestamp = Int(Date().timeIntervalSince1970)
        let rawString = "\(timestamp) \(sapisid) \(origin)"
        let digest = Insecure.SHA1.hash(data: Data(rawString.utf8))
        let hexHash = digest.map { String(format: "%02x", $0) }.joined()
        return "SAPISIDHASH \(timestamp)_\(hexHash)"
    }
}
