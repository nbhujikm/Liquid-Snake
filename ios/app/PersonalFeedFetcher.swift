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
        
        let authCookies = await getCookies(from: authStore)
        let sapisidCookie = authCookies.first(where: { $0.name == "SAPISID" || $0.name == "__Secure-3PAPISID" })
        
        // Определяем режим: авторизованный (есть SAPISID) или гостевой (берём куки из guestStore)
        let isAuthorized = sapisidCookie != nil
        let targetStore: WKWebsiteDataStore
        let activeCookies: [HTTPCookie]
        
        if isAuthorized {
            targetStore = authStore
            activeCookies = authCookies
        } else if let guestStore {
            targetStore = guestStore
            activeCookies = await getCookies(from: guestStore)
        } else {
            return ([], "", false)
        }
        
        let cookieHeader = activeCookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
        
        var components = URLComponents()
        components.scheme = "https"
        components.host = "https://youtube.com"
        components.path = "/youtubei/v1/browse"
        components.queryItems = [URLQueryItem(name: "prettyPrint", value: "false")]
        
        guard let url = components.url else {
            return ([], "Неверный URL", isAuthorized)
        }
        
        let origin = "https://youtube.com"
        
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue(origin + "/", forHTTPHeaderField: "Referer")
        request.setValue("1", forHTTPHeaderField: "X-YouTube-Client-Name")
        request.setValue("2.20261201.01.00", forHTTPHeaderField: "X-YouTube-Client-Version")
        
        if !cookieHeader.isEmpty {
            request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        }
        
        if let sapisid = sapisidCookie?.value {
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
            
            // Сохраняем свежие куки (включая гостевой VISITOR_INFO1_LIVE) обратно в активное хранилище
            if let headerFields = http.allHeaderFields as? [String: String], let respURL = http.url {
                let updatedCookies = HTTPCookie.cookies(withResponseHeaderFields: headerFields, for: respURL)
                for cookie in updatedCookies {
                    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                        targetStore.httpCookieStore.setCookie(cookie) { done.resume() }
                    }
                }
            }
            
            let ids = parseOrderedVideoIDs(from: data)
            if ids.isEmpty {
                return ([], "", false)
            }
            // В гостевом режиме отдаём loggedIn = true, чтобы ядро не кидало алерт о разлогине, пока пользователь сам не входил
            return (ids, "", true)
            
        } catch {
            return ([], "Ошибка сети при загрузке ленты", isAuthorized)
        }
    }
    
    // MARK: - 2. Вспомогательные методы
    
    private func getCookies(from store: WKWebsiteDataStore) async -> [HTTPCookie] {
        let all = await withCheckedContinuation { continuation in
            store.httpCookieStore.getAllCookies { continuation.resume(returning: $0) }
        }
        return all.filter { $0.domain.contains("youtube.com") }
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
