import AuthenticationServices
import CryptoKit
import Security
import UIKit

// All credentials stay in this NET adapter. The bridge receives only the outcome and HTTP status.
@MainActor final class GoogleAccount: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let client = Bundle.main.object(forInfoDictionaryKey:"GIDClientID") as? String ?? ""
    private var scheme: String { client.split(separator:".").reversed().joined(separator:".") }
    private var callback: String { scheme + ":/oauth2redirect" }
    var configured: Bool {
        let registered = Bundle.main.object(forInfoDictionaryKey:"OAuthBundleID") as? String
        return client.hasSuffix(".apps.googleusercontent.com") && registered != nil && registered == Bundle.main.bundleIdentifier
    }
    private var browser: ASWebAuthenticationSession?
    private var pending: CheckedContinuation<URL,Error>?
    private var active: Task<Void,Never>?
    private var ticket: Int32?
    private var window: UIWindow?
    private let api: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForResource = 30
        return URLSession(configuration:config,delegate:RedirectGuard(),delegateQueue:nil)
    }()
    private struct Failure: Error {
        let outcome: String
        var status = 0
        var tokenEndpoint = false
    }
    func presentationAnchor(for session:ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }
    private func finishBrowser(_ url:URL?, _ error:Error?) {
        let wait = pending
        pending = nil
        browser = nil
        window = nil
        if let url { wait?.resume(returning:url) }
        else if let error { wait?.resume(throwing:error) }
        else { wait?.resume(throwing:CancellationError()) }
    }
    func cancel(_ id:Int32) {
        guard ticket == id else { return }
        ticket = nil
        active?.cancel()
        active = nil
        browser?.cancel()
        finishBrowser(nil,nil)
    }

    func run(_ id:Int32, _ action:String, result:@escaping (String,Int32,Bool) -> Void) {
        guard configured, ticket == nil else { result("FAILED",0,false); return }
        ticket = id
        active = Task { [weak self] in
            guard let self else { return }
            let output: Failure
            do { output = try await self.perform(action) }
            catch let failure as Failure { output = failure }
            catch is CancellationError { output = Failure(outcome:"CANCELLED") }
            catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
                output = Failure(outcome:"CANCELLED")
            } catch is URLError { output = Failure(outcome:"NETWORK") }
            catch { output = Failure(outcome:"FAILED") }
            guard self.ticket == id && !Task.isCancelled else { return }
            self.active = nil
            self.ticket = nil
            result(output.outcome,Int32(output.status),output.tokenEndpoint)
        }
    }

    private func base64url(_ bytes:Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of:"+",with:"-")
            .replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
    }
    private func random() throws -> String {
        var bytes = [UInt8](repeating:0,count:32)
        guard SecRandomCopyBytes(kSecRandomDefault,32,&bytes) == errSecSuccess else { throw Failure(outcome:"FAILED") }
        return base64url(Data(bytes))
    }
    private func authorize(_ verifier:String) async throws -> String {
        let state = try random()
        let challenge = base64url(Data(SHA256.hash(data:Data(verifier.utf8))))
        var url = URLComponents(string:"https://accounts.google.com/o/oauth2/v2/auth")!
        let values = ["client_id":client,"redirect_uri":callback,"response_type":"code","state":state,
                      "scope":"https://www.googleapis.com/auth/youtube.readonly","code_challenge":challenge,
                      "code_challenge_method":"S256","prompt":"select_account consent"]
        url.queryItems = values.map { URLQueryItem(name:$0.key,value:$0.value) }
        guard let endpoint = url.url, let parent = InteractionWindow.current else { throw Failure(outcome:"FAILED") }
        let id = ticket
        let returned: URL = try await withCheckedThrowingContinuation { wait in
            pending = wait
            window = parent
            let session = ASWebAuthenticationSession(url:endpoint,callbackURLScheme:scheme) { [weak self] url,error in
                Task { @MainActor in
                    guard let self, self.ticket == id else { return }
                    self.finishBrowser(url,error)
                }
            }
            session.prefersEphemeralWebBrowserSession = true
            session.presentationContextProvider = self
            browser = session
            if !session.start() { finishBrowser(nil,Failure(outcome:"FAILED")) }
        }
        try Task.checkCancellation()
        guard let parts = URLComponents(url:returned,resolvingAgainstBaseURL:false),
              parts.scheme == scheme, parts.host == nil, parts.path == "/oauth2redirect", parts.fragment == nil,
              let fields = parts.queryItems, fields.filter({ $0.name == "state" }).count == 1,
              fields.first(where:{ $0.name == "state" })?.value == state else { throw Failure(outcome:"FAILED") }
        guard !fields.contains(where:{ $0.name == "error" }) else { throw Failure(outcome:"DENIED") }
        let codes = fields.filter { $0.name == "code" }
        guard codes.count == 1, let code = codes[0].value, !code.isEmpty else { throw Failure(outcome:"FAILED") }
        return code
    }

    private func perform(_ action:String) async throws -> Failure {
        let account = client
        if action == "SIGN_OUT" {
            try await KeychainToken.replace(nil,account:account)
            return Failure(outcome:"GUEST")
        }
        var fields = ["client_id":client]
        var existing: String?
        switch action {
        case "RESTORE":
            guard let stored = try await KeychainToken.read(account) else { return Failure(outcome:"GUEST") }
            existing = stored
            fields["grant_type"] = "refresh_token"
            fields["refresh_token"] = stored
        case "SIGN_IN":
            let verifier = try random()
            fields["code"] = try await authorize(verifier)
            fields["code_verifier"] = verifier
            fields["redirect_uri"] = callback
            fields["grant_type"] = "authorization_code"
        default: throw Failure(outcome:"FAILED")
        }
        try Task.checkCancellation()
        var request = URLRequest(url:URL(string:"https://oauth2.googleapis.com/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded",forHTTPHeaderField:"Content-Type")
        var body = URLComponents()
        body.queryItems = fields.map { URLQueryItem(name:$0.key,value:$0.value) }
        request.httpBody = body.percentEncodedQuery?.replacingOccurrences(of:"+",with:"%2B").data(using:.utf8)
        let (data,response) = try await api.data(for:request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw Failure(outcome:"NETWORK") }
        let tokens = try? JSONSerialization.jsonObject(with:data) as? [String:Any]
        guard http.statusCode == 200, let bearer = tokens?["access_token"] as? String,
              !bearer.isEmpty, let refresh = (tokens?["refresh_token"] as? String) ?? existing, !refresh.isEmpty else {
            let expired = tokens?["error"] as? String == "invalid_grant"
            if expired && existing != nil { try await KeychainToken.replace(nil,account:account) }
            throw Failure(outcome:expired ? "EXPIRED" : "DENIED",status:http.statusCode,tokenEndpoint:true)
        }
        var check = URLRequest(url:URL(string:"https://www.googleapis.com/youtube/v3/channels?part=id&mine=true&maxResults=1")!)
        check.setValue("Bearer " + bearer,forHTTPHeaderField:"Authorization")
        let (payload,answer) = try await api.data(for:check)
        try Task.checkCancellation()
        guard let reply = answer as? HTTPURLResponse else { throw Failure(outcome:"NETWORK") }
        let json = try? JSONSerialization.jsonObject(with:payload) as? [String:Any]
        guard reply.statusCode == 200, let items = json?["items"] as? [[String:Any]],
              items.isEmpty || items.first?["id"] is String else {
            let error = json?["error"] as? [String:Any]
            let reason = (error?["errors"] as? [[String:Any]])?.first?["reason"] as? String
            let quota = reply.statusCode == 429 || ["quotaExceeded","dailyLimitExceeded"].contains(reason ?? "")
            throw Failure(outcome:quota ? "QUOTA" : reply.statusCode == 401 ? "EXPIRED" : "DENIED",status:reply.statusCode)
        }
        if refresh != existing { try await KeychainToken.replace(refresh,account:account) }
        return Failure(outcome:items.isEmpty ? "NO_CHANNEL" : "CHANNEL",status:reply.statusCode)
    }

    private actor KeychainToken {
        private static let store = KeychainToken()
        static func read(_ account:String) async throws -> String? { try await store.load(account) }
        static func replace(_ value:String?, account:String) async throws { try await store.save(value,account) }
        private func query(_ key:String) -> [String:Any] {
            [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"LiquidSnake.Google",
             kSecAttrAccount as String:key]
        }
        private func load(_ key:String) throws -> String? {
            var attributes = query(key)
            attributes[kSecReturnData as String] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(attributes as CFDictionary,&result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = result as? Data, let value = String(data:data,encoding:.utf8)
                else { throw Failure(outcome:"STORAGE") }
            return value
        }
        private func save(_ value:String?, _ key:String) throws {
            try Task.checkCancellation()
            let match = query(key)
            guard let value else {
                let status = SecItemDelete(match as CFDictionary)
                if status != errSecSuccess && status != errSecItemNotFound { throw Failure(outcome:"STORAGE") }
                return
            }
            let attributes = [kSecValueData as String:Data(value.utf8)] as [String:Any]
            var status = SecItemUpdate(match as CFDictionary,attributes as CFDictionary)
            if status == errSecItemNotFound {
                var item = match.merging(attributes) { _,new in new }
                item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                status = SecItemAdd(item as CFDictionary,nil)
            }
            guard status == errSecSuccess else { throw Failure(outcome:"STORAGE") }
        }
    }
}
