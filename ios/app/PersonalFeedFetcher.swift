import Foundation
import CryptoKit
import WebKit

@MainActor
final class PersonalFeedFetcher {
    
    enum FeedType: String {
        case home = "FEwhat_to_watch"
        case shorts = "FEshorts"
    }
    
    // MARK: - 1. Запрос за персональными ID напрямую через URLSession
    
    func fetchVideoIDs(for type: FeedType, from dataStore: WKWebsiteDataStore) async -> (ids: [String], error: String, loggedIn: Bool) {
        let cookies = await withCheckedContinuation { continuation in
            dataStore.httpCookieStore.getAllCookies { continuation.resume(returning: $0) }
        }
        
        let ytCookies = cookies.filter { $0.domain.contains("youtube.com") || $0.domain.contains("google.com") }
        guard let sapisidCookie = ytCookies.first(where: { $0.name == "SAPISID" || $0.name == "__Secure-3PAPISID" }) else {
            return ([], "", false)
        }
        
        let cookieHeader = ytCookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
        
        var components = URLComponents()
        components.scheme = "https"
        components.host = "www.youtube.com"
        components.path = "/youtubei/v1/browse"
        components.queryItems = [URLQueryItem(name: "prettyPrint", value: "false")]
        
        guard let url = components.url else {
            return ([], "Неверный URL", true)
        }
        
        let origin = "https://youtube.com"
        
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue(origin + "/", forHTTPHeaderField: "Referer")
        request.setValue("1", forHTTPHeaderField: "X-YouTube-Client-Name")
        request.setValue("2.20261201.01.00", forHTTPHeaderField: "X-YouTube-Client-Version")
        request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        request.setValue(makeSapisidHash(sapisid: sapisidCookie.value, origin: origin), forHTTPHeaderField: "Authorization")
        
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
                return ([], "Ошибка сервера YouTube", true)
            }
            
            // Сохраняем обновленные сервером куки обратно в dataStore
            if let headerFields = http.allHeaderFields as? [String: String], let respURL = http.url {
                let updatedCookies = HTTPCookie.cookies(withResponseHeaderFields: headerFields, for: respURL)
                for cookie in updatedCookies {
                    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                        dataStore.httpCookieStore.setCookie(cookie) { done.resume() }
                    }
                }
            }
            
            let ids = parseOrderedVideoIDs(from: data)
            if ids.isEmpty {
                return ([], "", false)
            }
            return (ids, "", true)
            
        } catch {
            return ([], "Ошибка сети при загрузке ленты", true)
        }
    }
    
    // MARK: - 2. Генерация подписи SAPISIDHASH (SHA-1)
    
    private func makeSapisidHash(sapisid: String, origin: String) -> String {
        let timestamp = Int(Date().timeIntervalSince1970)
        let rawString = "\(timestamp) \(sapisid) \(origin)"
        let digest = Insecure.SHA1.hash(data: Data(rawString.utf8))
        let hexHash = digest.map { String(format: "%02x", $0) }.joined()
        return "SAPISIDHASH \(timestamp)_\(hexHash)"
    }
    
    // MARK: - 3. Извлечение упорядоченных ID из ответа InnerTube
    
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
