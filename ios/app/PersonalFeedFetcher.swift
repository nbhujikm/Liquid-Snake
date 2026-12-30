import Foundation
import CryptoKit
import WebKit

@MainActor
final class PersonalFeedFetcher {
    
    enum FeedType: String {
        case home = "FEwhat_to_watch"
        case shorts = "FEshorts"
    }
    
    // MARK: - 1. Запрос за ID (авторизованный или гостевой fallback)
    
    func fetchVideoIDs(
        for type: FeedType,
        authStore: WKWebsiteDataStore,
        guestStore: WKWebsiteDataStore? = nil
    ) async -> (ids: [String], error: String, loggedIn: Bool) {
        
        let fullHost = "www.youtube.com"
        let origin = "https://\(fullHost)"
        var components = URLComponents()
        components.scheme = "https"
        components.host = fullHost
        components.path = "/youtubei/v1/browse"
        components.queryItems = [URLQueryItem(name: "prettyPrint", value: "false")]
        
        guard let url = components.url else {
            return ([], "Неверный URL", false)
        }
        
        let authCookies = await getCookies(from: authStore).filter { cookie in
            matchesDomain(cookie) && !cookie.value.isEmpty &&
                (cookie.expiresDate.map { $0 > Date() } ?? true) &&
                (url.path == cookie.path || url.path.hasPrefix(cookie.path.hasSuffix("/") ? cookie.path : cookie.path + "/"))
        }
        let token = authCookies.first { $0.name == "SAPISID" || $0.name == "__Secure-3PAPISID" }
        let isAuthorized = token != nil
        let targetStore: WKWebsiteDataStore
        let activeCookies: [HTTPCookie]
        if isAuthorized {
            targetStore = authStore
            activeCookies = authCookies
        } else if let guestStore {
            targetStore = guestStore
            activeCookies = GuestPolicy.select(await getCookies(from: guestStore), for: url)
        } else {
            return ([], "", false)
        }
        guard !activeCookies.isEmpty, !Task.isCancelled else { return ([], "", false) }

        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue(origin + "/", forHTTPHeaderField: "Referer")
        request.setValue("1", forHTTPHeaderField: "X-YouTube-Client-Name")
        request.setValue("2.20261201.01.00", forHTTPHeaderField: "X-YouTube-Client-Version")
        
        request.httpShouldHandleCookies = false
        let cookieHeader = activeCookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
        request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        if let sapisid = token?.value {
            request.setValue(makeSapisidHash(sapisid: sapisid, origin: origin), forHTTPHeaderField: "Authorization")
        }
        
        let payload: [String: Any] = [
            "context": [
                "client": [
                    "clientName": "WEB",
                    "clientVersion": "2.20261201.01.00",
                    "hl": "ru",
                    "gl": "RU"
                ]
            ],
            "browseId": type.rawValue
        ]
        
        do {
            request.httpBody = try JSONSerialization.data(withJSONObject: payload)
            let (data, response) = try await URLSession.shared.data(for: request)
            
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                return ([], "Ошибка сервера YouTube", isAuthorized)
            }
            
            if let responseURL = http.url, GuestPolicy.accepts(responseURL),
               let header = http.value(forHTTPHeaderField: "Set-Cookie") {
                // Split combined fields only before a cookie name, preserving commas in Expires.
                let fields = header.replacingOccurrences(
                    of: #",\s*(?=[!#$%&'*+.^_~|`0-9A-Za-z-]+=)"#, with: "\n", options: .regularExpression
                ).components(separatedBy: .newlines)
                let updates = fields.flatMap {
                    HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": $0], for: responseURL)
                }
                for cookie in updates where matchesDomain(cookie) {
                    guard !Task.isCancelled else { return ([], "", false) }
                    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                        targetStore.httpCookieStore.setCookie(cookie) { done.resume() }
                    }
                }
            }
            
            let ids = parseOrderedVideoIDs(from: data)
            if ids.isEmpty {
                return ([], "", false)
            }
            return (ids, "", isAuthorized)
            
        } catch {
            return ([], "Ошибка сети при загрузке ленты", isAuthorized)
        }
    }
    
    // MARK: - 2. Вспомогательные методы
    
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
    
    private func parseOrderedVideoIDs(from data: Data) -> [String] {
        guard let rawText = String(data: data, encoding: .utf8) else { return [] }
        let pattern = #""videoId"\s*:\s*"([a-zA-Z0-9_-]{11})""#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        
        let range = NSRange(rawText.startIndex..<rawText.endIndex, in: rawText)
        let matches = regex.matches(in: rawText, range: range)
        
        var seen = Set<String>()
        var orderedIDs: [String] = []
        
        for match in matches {
            if let idRange = Range(match.range(at: 1), in: rawText) {
                let id = String(rawText[idRange])
                if !seen.contains(id) {
                    seen.insert(id)
                    orderedIDs.append(id)
                }
            }
        }
        return orderedIDs
    }
}
