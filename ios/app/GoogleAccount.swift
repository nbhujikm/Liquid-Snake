import AuthenticationServices
import CryptoKit
import Security
import UIKit

// All credentials stay in this NET adapter. The bridge receives only the outcome and HTTP status.
@MainActor final class GoogleAccount: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let client = OAuthRegistration.client(Bundle.main.bundleIdentifier,info:Bundle.main.infoDictionary ?? [:]) ?? ""
    private var scheme: String { client.split(separator:".").reversed().joined(separator:".") }
    private var callback: String { scheme + ":/oauth2redirect" }
    var configured: Bool { !client.isEmpty }
    private var channelID: String?
    var signedIn: Bool { readBearer != nil }
    private var readUntil = Date.distantPast
    private var renewal: Task<String,Error>?
    private var libraryEpoch = 0
    private var readRevoked = false
    private var readBearer: String?
    private struct WriteAccess: Codable {
        let channel: String
        let bearer: String
        let until: Date
        func usable(for owner:String) -> Bool { channel == owner && !bearer.isEmpty && until > Date() }
    }
    private var writeAccess: WriteAccess?
    // A short-lived access token is persisted only when no refresh token
    // was issued. Use the same device-only Keychain protection for both.
    private func rememberAccess(_ access:WriteAccess?, account:String) async throws {
        let encoded = try access.map { try JSONEncoder().encode($0).base64EncodedString() }
        try await KeychainToken.replace(encoded,account:account + ".access")
    }
    private func existingAccess(for channel:String) async throws -> WriteAccess? {
        if let saved = writeAccess, saved.usable(for:channel) { return saved }
        let key = writeKey(channel)
        guard let raw = try await KeychainToken.read(key + ".access"),
              let data = Data(base64Encoded:raw),
              let saved = try? JSONDecoder().decode(WriteAccess.self,from:data),
              saved.usable(for:channel) else { return nil }
        return saved
    }
    private func writeKey(_ channel:String) -> String { client + ".write." + channel }
    private var reading = [Int32:Task<Void,Never>]()

    func cancelLibrary(_ ticket:Int32) { reading.removeValue(forKey:ticket)?.cancel() }

    private func replaceLibrary(_ bearer:String?, lifetime:Double = 0) {
        libraryEpoch += 1
        renewal?.cancel()
        renewal = nil
        reading.values.forEach { $0.cancel() }
        reading.removeAll()
        readRevoked = false
        readBearer = bearer
        readUntil = Date().addingTimeInterval(max(0,lifetime-90))
    }

    // One renewal per identity, shared by metadata, subscriptions and chat.
    private func readCredential(rejected:String? = nil) async throws -> String {
        guard !readRevoked, let bearer = readBearer else { throw Failure(outcome:"EXPIRED",status:401) }
        if let renewal { return try await renewal.value }
        if readUntil > Date(), rejected != bearer { return bearer }
        let epoch = libraryEpoch
        let task = Task<String,Error> { @MainActor [self] in
            guard let refresh = try await KeychainToken.read(client) else {
                throw Failure(outcome:"EXPIRED",status:401)
            }
            let tokens = try await exchange(["client_id":client,"refresh_token":refresh,"grant_type":"refresh_token"])
            try Task.checkCancellation()
            guard epoch == libraryEpoch, let token = tokens["access_token"] as? String else { throw CancellationError() }
            if let updated = tokens["refresh_token"] as? String, !updated.isEmpty, updated != refresh {
                try await KeychainToken.replace(updated,account:client)
            }
            try Task.checkCancellation()
            guard epoch == libraryEpoch else { throw CancellationError() }
            readBearer = token
            readUntil = Date().addingTimeInterval(max(0,lifetime(tokens)-90))
            return token
        }
        renewal = task
        defer { if libraryEpoch == epoch { renewal = nil } }
        return try await task.value
    }

    func library(_ ticket:Int32, _ operation:String, _ ids:String, _ token:String,
                 result:@escaping (Int32,String) -> Void) {
        guard signedIn else { result(401,""); return }
        let epoch = libraryEpoch
        let method: String
        var args: [String:String]
        switch operation {
        case "subscriptions":
            method = "subscriptions"
            args = ["mine":"true","part":"snippet","maxResults":"50",
                    "fields":"nextPageToken,items(snippet(resourceId/channelId,thumbnails/default/url))"]
        case "channels":
            method = "channels"
            args = ["id":ids,"part":"contentDetails","maxResults":"50",
                    "fields":"items(id,contentDetails/relatedPlaylists/uploads)"]
        case "uploads":
            method = "playlistItems"
            args = ["playlistId":ids,"part":"contentDetails","maxResults":"5",
                    "fields":"nextPageToken,items(contentDetails/videoId)"]
        case "live":
            method = "videos"
            args = ["id":ids,"part":"liveStreamingDetails","fields":"items(id,liveStreamingDetails/activeLiveChatId)"]
        case "chat":
            method = "liveChat/messages"
            args = ["liveChatId":ids,"part":"snippet,authorDetails","maxResults":"200",
                    "fields":"nextPageToken,pollingIntervalMillis,items(id,snippet/displayMessage,authorDetails/displayName)"]
        case "videos":
            method = "videos"
            args = ["id":ids,"part":"snippet,statistics,contentDetails",
                    "fields":"items(id,snippet(title,channelTitle,channelId,categoryId,liveBroadcastContent,publishedAt,thumbnails),statistics(viewCount,likeCount),contentDetails/duration)"]
        case "ratings":
            method = "videos/getRating"
            args = ["id":ids,"fields":"items(videoId,rating)"]
        default: result(400,""); return
        }
        if !token.isEmpty { args["pageToken"] = token }
        var target = URLComponents(string:"https://www.googleapis.com/youtube/v3/" + method)
        target?.queryItems = args.map { URLQueryItem(name:$0.key,value:$0.value) }
        guard let url = target?.url else { result(400,""); return }
        reading[ticket] = Task { [weak self] in
            guard let self else { return }
            defer { self.reading.removeValue(forKey:ticket) }
            do {
                var credential = try await self.readCredential()
                for attempt in 0...1 {
                    guard !Task.isCancelled, self.libraryEpoch == epoch else { return }
                    var request = URLRequest(url:url)
                    request.setValue("Bearer " + credential,forHTTPHeaderField:"Authorization")
                    let (data,response) = try await self.api.data(for:request)
                    guard !Task.isCancelled, self.libraryEpoch == epoch else { return }
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    if status == 401 && attempt == 0 {
                        credential = try await self.readCredential(rejected:credential)
                        continue
                    }
                    result(Int32(status),String(decoding:data,as:UTF8.self))
                    return
                }
            } catch {
                guard !Task.isCancelled, self.libraryEpoch == epoch else { return }
                let failure = error as? Failure
                if failure?.outcome == "EXPIRED" { self.readRevoked = true }
                let status = failure?.outcome == "EXPIRED" ? 401 : (failure?.status ?? 0)
                result(Int32(status),"")
            }
        }
    }
    private static let writeScope = "https://www.googleapis.com/auth/youtube.force-ssl"
    struct Write {
        let operation: String
        let video: String
        let channel: String
        let value: String
        let valid: () -> Bool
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

    func run(_ id:Int32, _ action:String, write:Write? = nil, result:@escaping (String,Int32,Bool) -> Void) {
        guard configured, ticket == nil else { result("FAILED",0,false); return }
        ticket = id
        active = Task { [weak self] in
            guard let self else { return }
            let output: Failure
            do { output = try await self.perform(action,write) }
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
    private func authorize(_ verifier:String, writing:Bool) async throws -> String {
        let state = try random()
        let challenge = base64url(Data(SHA256.hash(data:Data(verifier.utf8))))
        var url = URLComponents(string:"https://accounts.google.com/o/oauth2/v2/auth")!
        var values = ["client_id":client,"redirect_uri":callback,"response_type":"code","state":state,
                      "scope":writing ? Self.writeScope : "https://www.googleapis.com/auth/youtube.readonly","code_challenge":challenge,
                      "code_challenge_method":"S256"]
        // Only an explicit account selection asks for the chooser. Google
        // asks for the separate write scope when it has not been granted.
        if !writing && signedIn { values["prompt"] = "select_account" }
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
            session.prefersEphemeralWebBrowserSession = false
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

    private func lifetime(_ tokens:[String:Any]) -> Double {
        (tokens["expires_in"] as? NSNumber)?.doubleValue ??
            (tokens["expires_in"] as? String).flatMap { Double($0) } ?? 0
    }

    private func exchange(_ fields:[String:String]) async throws -> [String:Any] {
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
        guard http.statusCode == 200, let tokens, let bearer = tokens["access_token"] as? String,
              !bearer.isEmpty else {
            let expired = tokens?["error"] as? String == "invalid_grant"
            throw Failure(outcome:expired ? "EXPIRED" : "DENIED",status:http.statusCode,tokenEndpoint:true)
        }
        return tokens
    }

    private func perform(_ action:String, _ write:Write?) async throws -> Failure {
        let account = write.flatMap { _ in channelID.map(writeKey) } ?? client
        if action == "SIGN_OUT" {
            renewal?.cancel()
            if let channelID {
                try await rememberAccess(nil,account:writeKey(channelID))
                try await KeychainToken.replace(nil,account:writeKey(channelID))
            }
            writeAccess = nil
            try await KeychainToken.replace(nil,account:client)
            replaceLibrary(nil)
            UserDefaults.standard.removeObject(forKey:"liquid-snake.NET.options")
            channelID = nil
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
        case "SIGN_IN","WRITE":
            if let write {
                guard write.valid(), let channelID else { throw CancellationError() }
                if let saved = try await existingAccess(for:channelID) {
                    try Task.checkCancellation()
                    guard channelID == self.channelID, write.valid() else { throw CancellationError() }
                    writeAccess = saved
                    do { return try await submit(write,bearer:saved.bearer) }
                    catch let failure as Failure where failure.status == 401 {
                        try await rememberAccess(nil,account:account)
                        throw failure
                    }
                }
                if let token = try await KeychainToken.read(account) {
                    existing = token
                    fields["grant_type"] = "refresh_token"
                    fields["refresh_token"] = token
                    break
                }
                guard write.valid() else { throw CancellationError() }
            }
            let verifier = try random()
            fields["code"] = try await authorize(verifier,writing:write != nil)
            fields["code_verifier"] = verifier
            fields["redirect_uri"] = callback
            fields["grant_type"] = "authorization_code"
        default: throw Failure(outcome:"FAILED")
        }
        try Task.checkCancellation()
        let response: [String:Any]
        do { response = try await exchange(fields) }
        catch let error as Failure {
            if error.outcome == "EXPIRED" && existing != nil { try await KeychainToken.replace(nil,account:account) }
            throw error
        }
        guard let bearer = response["access_token"] as? String else { throw Failure(outcome:"DENIED") }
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
        let channel = items.first?["id"] as? String
        if let write {
            let granted = (response["scope"] as? String)?.components(separatedBy:" ").contains(Self.writeScope)
            // A refresh response may omit an unchanged scope. Only a verified
            // write grant for this exact client and YouTube channel lives here.
            guard let channel, channel == channelID, account == writeKey(channel),
                  granted ?? (existing != nil) else {
                if existing != nil { try await KeychainToken.replace(nil,account:account) }
                throw Failure(outcome:"DENIED")
            }
            // The grant belongs to this channel even if the original video
            // has changed while the consent dialog was on screen. Never apply
            // the original action unless its exact binding is still current.
            let ttl = lifetime(response)
            let access = WriteAccess(channel:channel,bearer:bearer,until:Date().addingTimeInterval(max(0,ttl-90)))
            writeAccess = access
            if let renewal = response["refresh_token"] as? String, !renewal.isEmpty {
                if renewal != existing { try await KeychainToken.replace(renewal,account:account) }
                if existing == nil { try await rememberAccess(nil,account:account) }
            } else if existing == nil && access.usable(for:channel) {
                try await rememberAccess(access,account:account)
            }
            try Task.checkCancellation()
            guard write.valid() else { throw CancellationError() }
            return try await submit(write,bearer:bearer)
        }
        guard let refresh = (response["refresh_token"] as? String) ?? existing, !refresh.isEmpty
            else { throw Failure(outcome:"DENIED",tokenEndpoint:true) }
        renewal?.cancel()
        if refresh != existing { try await KeychainToken.replace(refresh,account:account) }
        try Task.checkCancellation()
        writeAccess = nil
        replaceLibrary(bearer,lifetime:lifetime(response))
        channelID = channel
        UserDefaults.standard.removeObject(forKey:"liquid-snake.NET.options")
        return Failure(outcome:items.isEmpty ? "NO_CHANNEL" : "CHANNEL",status:reply.statusCode)
    }

    // Read back idempotent actions before retrying them. A timeout never
    // resubmits a mutation and a subscription is deleted by its own ID only.
    private func checked(_ response:URLResponse,_ data:Data) throws -> Int {
        guard let reply = response as? HTTPURLResponse else { throw Failure(outcome:"NETWORK") }
        let status = reply.statusCode
        if (200...299).contains(status) { return status }
        if status == 401 { writeAccess = nil }
        let raw = try? JSONSerialization.jsonObject(with:data) as? [String:Any]
        let error = raw?["error"] as? [String:Any]
        let reason = (error?["errors"] as? [[String:Any]])?.first?["reason"] as? String
        let limit = status == 429 || ["dailyLimitExceeded","quotaExceeded","rateLimitExceeded"].contains(reason ?? "")
        throw Failure(outcome:limit ? "QUOTA" : status == 401 ? "EXPIRED" : "DENIED",status:status)
    }

    private func lookup(_ action:Write,_ bearer:String) async throws -> String? {
        var url = URLComponents(string:"https://youtube.googleapis.com/youtube/v3/")!
        var params:[String:String]
        switch action.operation {
        case "NET.SUBSCRIBE","NET.UNSUBSCRIBE":
            url.path += "subscriptions"
            params = ["part":"id","mine":"true","forChannelId":action.channel]
        case "NET.SAVE_VIDEO":
            url.path += "playlistItems"
            params = ["part":"id","playlistId":action.value,"videoId":action.video]
        case "NET.RATE_VIDEO":
            url.path += "videos/getRating"
            params = ["id":action.video]
        default: return nil
        }
        url.queryItems = params.map { URLQueryItem(name:$0.key,value:$0.value) }
        guard let endpoint = url.url, action.valid() else { throw CancellationError() }
        var request = URLRequest(url:endpoint,cachePolicy:.reloadIgnoringLocalCacheData)
        request.setValue("Bearer "+bearer,forHTTPHeaderField:"Authorization")
        let (data,reply) = try await api.data(for:request)
        try Task.checkCancellation()
        _ = try checked(reply,data)
        guard let json = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let rows = json["items"] as? [[String:Any]] else { throw Failure(outcome:"FAILED") }
        if action.operation == "NET.RATE_VIDEO" {
            return rows.first { ($0["videoId"] as? String) == action.video }?["rating"] as? String
        }
        guard let row = rows.first else { return nil }
        guard let id = row["id"] as? String, !id.isEmpty else { throw Failure(outcome:"FAILED") }
        return id
    }

    private func submit(_ action:Write, bearer:String) async throws -> Failure {
        let before = try await lookup(action,bearer)
        try Task.checkCancellation()
        guard action.valid() else { throw CancellationError() }
        var endpoint = URLComponents(string:"https://youtube.googleapis.com/youtube/v3/")!
        var snippet: [String:Any]?
        var method = "POST"
        switch action.operation {
        case "NET.RATE_VIDEO":
            if before == action.value { return Failure(outcome:"CHANNEL",status:200) }
            endpoint.path += "videos/rate"
            endpoint.queryItems = [URLQueryItem(name:"id",value:action.video),URLQueryItem(name:"rating",value:action.value)]
        case "NET.SUBSCRIBE":
            if before != nil { return Failure(outcome:"CHANNEL",status:200) }
            endpoint.path += "subscriptions"
            snippet = ["resourceId":["kind":"youtube#channel","channelId":action.channel]]
        case "NET.UNSUBSCRIBE":
            guard let id = before else { return Failure(outcome:"CHANNEL",status:200) }
            endpoint.path += "subscriptions"
            endpoint.queryItems = [URLQueryItem(name:"id",value:id)]
            method = "DELETE"
        case "NET.SAVE_VIDEO":
            if before != nil { return Failure(outcome:"CHANNEL",status:200) }
            endpoint.path += "playlistItems"
            snippet = ["playlistId":action.value,"resourceId":["kind":"youtube#video","videoId":action.video]]
        case "NET.CHAT_MESSAGE":
            endpoint.path += "liveChat/messages"
            snippet = ["liveChatId":action.channel,"type":"textMessageEvent",
                       "textMessageDetails":["messageText":action.value]]
        case "NET.COMMENT":
            endpoint.path += "commentThreads"
            snippet = ["videoId":action.video,"topLevelComment":["snippet":["textOriginal":action.value]]]
        default: throw Failure(outcome:"DENIED")
        }
        if snippet != nil { endpoint.queryItems = [URLQueryItem(name:"part",value:"snippet")] }
        guard let url = endpoint.url else { throw Failure(outcome:"FAILED") }
        var request = URLRequest(url:url)
        request.httpMethod = method
        request.setValue("Bearer "+bearer,forHTTPHeaderField:"Authorization")
        if let snippet {
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject:["snippet":snippet])
        }
        try Task.checkCancellation()
        guard action.valid() else { throw CancellationError() }
        let (data,response) = try await api.data(for:request)
        let status = try checked(response,data)
        try Task.checkCancellation()
        guard action.valid() else { throw CancellationError() }
        if action.operation == "NET.COMMENT" || action.operation == "NET.CHAT_MESSAGE" {
            guard let json = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
                  let id = json["id"] as? String, !id.isEmpty else { throw Failure(outcome:"FAILED") }
        } else {
            // YouTube can acknowledge a write before the read endpoint catches up.
            // Retry only the idempotent lookup, never the mutation.
            for delay: UInt64 in [0,350_000_000,950_000_000] {
                if delay > 0 { try await Task.sleep(nanoseconds:delay) }
                guard action.valid() else { throw CancellationError() }
                let after = try await lookup(action,bearer)
                guard action.valid() else { throw CancellationError() }
                let verified = action.operation == "NET.RATE_VIDEO" ? after == action.value :
                    action.operation == "NET.UNSUBSCRIBE" ? after == nil : after != nil
                if verified { return Failure(outcome:"CHANNEL",status:status) }
            }
            throw Failure(outcome:"NETWORK")
        }
        return Failure(outcome:"CHANNEL",status:status)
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
