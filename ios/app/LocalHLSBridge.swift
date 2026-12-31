import Foundation
import Network

// One origin per selected pair. Neither playlists nor incoming requests carry CDN credentials.
actor LocalHLSBridge {
    enum Mode: String, Sendable {
        case full = "master.m3u8"
        case audioOnly = "audio.m3u8"

        init(background: Bool, pip: Bool) {
            self = background && !pip ? .audioOnly : .full
        }
    }
    struct UpstreamError: Error { let status: Int }
    static let loopbackHost = IPv4Address.loopback.rawValue.map { String($0) }.joined(separator:".")
    // Clients need only the rendered playlists, not the parsed fragment tables.
    private struct Content: Sendable {
        let path: String
        let playlists: [String:Data]
        let media: [String:(track:AdaptiveTrack,size:Int64)]
        let remote: Remote
    }
    private let path = "/stream/\(UUID().uuidString)/"
    private let queue = DispatchQueue(label:"LiquidSnake.HLS")
    private let session: URLSession
    private let note: @Sendable (PlaybackMetric) -> Void
    private var listener: NWListener?
    private var ready: CheckedContinuation<URL,Error>?
    private var clients = [UUID:(NWConnection,Task<Void,Never>)]()
    private var videoClients = Set<UUID>()
    private var mode = Mode.full
    private var master: URL?
    private var content: Content?
    private var closed = false
    private var started = false

    init(configuration: URLSessionConfiguration = .ephemeral,
         sessionDelegate: URLSessionDelegate? = nil,
         note: @escaping @Sendable (PlaybackMetric) -> Void = { _ in }) {
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 15
        // All index and media requests use this pool. Leave HTTP connection
        // persistence and protocol negotiation to URLSession.
        session = URLSession(configuration:configuration,delegate:sessionDelegate,delegateQueue:nil)
        self.note = note
    }

    func open(video: AdaptiveTrack, audio: AdaptiveTrack, headers: [String:String]) async throws -> URL {
        guard !closed, !started else { throw URLError(.cancelled) }
        started = true
        do {
            try Task.checkCancellation()
            for track in [video,audio] {
                try PilotPlayback.validateDelivery(track.url,headers:headers)
            }
            let remote = Remote(headers:headers,note:note) { [weak self] request,delegate in
                guard let self else { throw CancellationError() }
                return try await self.begin(request,delegate:delegate)
            }
            async let picture = remote.index(video,.video)
            async let sound = remote.index(audio,.audio)
            let (v,a) = try await (picture,sound)
            try Task.checkCancellation()
            guard !closed else { throw CancellationError() }
            let target = max(v.targetDuration,a.targetDuration)
            content = Content(path:path,playlists:[
                Mode.full.rawValue:Data(HLSIndex.master(video:v,audio:a).utf8),
                "video.m3u8":Data(v.playlist(.video,target:target).utf8),
                Mode.audioOnly.rawValue:Data(a.playlist(.audio,target:target).utf8)
            ],media:["media/video":(video,v.size),"media/audio":(audio,a.size)],remote:remote)
            try Task.checkCancellation()
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host:.ipv4(.loopback),port:.any)
            let server = try NWListener(using:parameters)
            listener = server
            server.newConnectionHandler = { [weak self] client in
                Task {
                    guard let self else { client.cancel(); return }
                    await self.accept(client)
                }
            }
            server.stateUpdateHandler = { [weak self] state in
                Task { await self?.update(state) }
            }
            let url: URL = try await withTaskCancellationHandler(operation:{
                try await withCheckedThrowingContinuation { continuation in
                    ready = continuation
                    server.start(queue:queue)
                }
            },onCancel:{ Task { await self.close() } })
            try Task.checkCancellation()
            guard !closed else { throw CancellationError() }
            return url
        } catch {
            close()
            throw error
        }
    }

    // Keep the listener, audio ranges, indices and pool alive across a PiP
    // transition. A late request from the previous master cannot restart video.
    func playlist(for next: Mode) throws -> URL {
        try Task.checkCancellation()
        guard !closed, let master else { throw URLError(.cancelled) }
        mode = next
        if next == .audioOnly {
            for id in Array(videoClients) { finish(id) }
        }
        return master.deletingLastPathComponent().appendingPathComponent(next.rawValue)
    }

    // Serialize task creation with invalidation. A cancelled client must never
    // create a task on an already invalidated URLSession.
    private func begin(_ request: URLRequest, delegate: RangeTransfer) throws -> URLSessionDataTask {
        try Task.checkCancellation()
        guard !closed else { throw CancellationError() }
        let task = session.dataTask(with:request)
        task.delegate = delegate
        task.resume()
        return task
    }

    private func update(_ state: NWListener.State) {
        guard !closed else { return }
        switch state {
        case .ready:
            var parts = URLComponents()
            parts.scheme = "http"
            parts.host = Self.loopbackHost
            parts.port = listener?.port.map { Int($0.rawValue) }
            parts.path = path + Mode.full.rawValue
            guard parts.port != nil, let url = parts.url else {
                close()
                return
            }
            master = url
            ready?.resume(returning:url)
            ready = nil
        case .failed(let error), .waiting(let error):
            ready?.resume(throwing:error)
            ready = nil
            close()
        case .cancelled: close()
        default: break
        }
    }

    func close() {
        guard !closed else { return }
        closed = true
        ready?.resume(throwing:CancellationError())
        ready = nil
        listener?.newConnectionHandler = nil
        listener?.stateUpdateHandler = nil
        listener?.cancel()
        listener = nil
        for id in Array(clients.keys) { finish(id) }
        content = nil
        master = nil
        session.invalidateAndCancel()
    }

    deinit {
        guard !closed else { return }
        listener?.cancel()
        for (client,task) in clients.values { task.cancel(); client.cancel() }
        session.invalidateAndCancel()
    }

    private func accept(_ client: NWConnection) {
        guard !closed, let content, clients.count < 16 else { client.cancel(); return }
        let id = UUID()
        client.stateUpdateHandler = { [weak self] state in
            switch state {
            case .waiting, .failed, .cancelled: Task { await self?.finish(id) }
            default: break
            }
        }
        client.start(queue:queue)
        let task = Task { [weak self, queue] in
            // A paused reader can leave a send pending without ever sending FIN.
            // One reschedulable deadline covers both header and response stalls.
            let idle = DispatchSource.makeTimerSource(queue:queue)
            idle.setEventHandler { [weak self] in
                Task { await self?.finish(id) }
            }
            idle.schedule(deadline:.now()+10)
            idle.activate()
            defer { idle.cancel() }
            do {
                let lines = try await Self.request(client)
                try Task.checkCancellation()
                idle.schedule(deadline:.now()+30)
                // This endpoint accepts one GET/HEAD per socket. Keep a read
                // pending so FIN/RST cancels even a CDN request awaiting headers.
                client.receive(minimumIncompleteLength:1,maximumLength:1) { [weak self] _,_,_,_ in
                    Task { await self?.finish(id) }
                }
                try await Self.serve(client,lines:lines,content:content,idle:idle) { [weak self] in
                    await self?.beginVideo(id) == true
                }
            } catch {
                // A failed send cannot be followed by a second response.
            }
            await self?.finish(id)
        }
        clients[id] = (client,task)
    }

    private func beginVideo(_ id:UUID) -> Bool {
        guard mode == .full, clients[id] != nil else { return false }
        videoClients.insert(id)
        return true
    }

    private func finish(_ id: UUID) {
        guard let (client,task) = clients.removeValue(forKey:id) else { return }
        videoClients.remove(id)
        task.cancel()
        client.stateUpdateHandler = nil
        client.cancel()
    }

    private static func request(_ client: NWConnection) async throws -> [String] {
        var buffer = Data()
        while buffer.count < 16384 {
            let chunk: Data = try await withCheckedThrowingContinuation { continuation in
                client.receive(minimumIncompleteLength:1,maximumLength:4096) { bytes,_,complete,error in
                    if let error { continuation.resume(throwing:error) }
                    else if !complete, let bytes, !bytes.isEmpty { continuation.resume(returning:bytes) }
                    else { continuation.resume(throwing:URLError(.networkConnectionLost)) }
                }
            }
            buffer.append(chunk)
            if let end = buffer.range(of:Data("\r\n\r\n".utf8)), end.lowerBound <= 16384 {
                return String(decoding:buffer[..<end.lowerBound],as:UTF8.self).components(separatedBy:"\r\n")
            }
        }
        return []
    }

    private static func send(_ data: Data, to client: NWConnection) async throws {
        try Task.checkCancellation()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void,Error>) in
            client.send(content:data,completion:.contentProcessed { error in
                if let error { continuation.resume(throwing:error) }
                else { continuation.resume() }
            })
        }
    }

    private static func serve(_ client: NWConnection, lines: [String], content: Content, idle: DispatchSourceTimer,
                              beginVideo: () async -> Bool) async throws {
        func reply(_ status: Int, _ length: Int64 = 0, _ extra: String = "") async throws {
            let reason = status == 200 ? "OK" : status == 206 ? "Partial Content" : "Error"
            let head = "HTTP/1.1 \(status) \(reason)\r\nConnection: close\r\nCache-Control: no-store\r\n" +
                "Content-Length: \(length)\r\n\(extra)\r\n"
            try await Self.send(Data(head.utf8),to:client)
        }
        guard let first = lines.first else { return try await reply(431) }
        let parts = first.split(separator:" ")
        guard parts.count == 3, parts[2].hasPrefix("HTTP/1.") else { return try await reply(400) }
        let head = parts[0] == "HEAD"
        guard head || parts[0] == "GET" else { return try await reply(405,0,"Allow: GET, HEAD\r\n") }
        guard parts[1].hasPrefix(content.path) else { return try await reply(404) }
        let key = String(parts[1].dropFirst(content.path.count))
        let file = content.playlists[key]
        let index = content.media[key]
        guard let size = index?.size ?? file.map({ Int64($0.count) }) else { return try await reply(404) }
        let fields = lines.dropFirst().filter { $0.lowercased().hasPrefix("range:") }
        let field = fields.first.map { $0.dropFirst(6).trimmingCharacters(in:.whitespaces) }
        guard fields.count <= 1, let range = HLSIndex.range(field,size:size) else {
            return try await reply(416,0,"Content-Range: bytes */\(size)\r\n")
        }
        let length = range.upperBound - range.lowerBound + 1
        let video = key == "media/video"
        let mime = file != nil ? "application/vnd.apple.mpegurl" : (video ? "video/mp4" : "audio/mp4")
        var extra = "Accept-Ranges: bytes\r\nContent-Type: \(mime)\r\n"
        if field != nil { extra += "Content-Range: bytes \(range.lowerBound)-\(range.upperBound)/\(size)\r\n" }
        let status = field == nil ? 200 : 206
        if head || file != nil {
            try await reply(status,length,extra)
            if !head, let file {
                try await Self.send(file[Int(range.lowerBound)...Int(range.upperBound)],to:client)
            }
            return
        }
        guard let index else { return try await reply(404) }
        if video, !(await beginVideo()) { return try await reply(410) }
        var sent = false
        do {
            try await content.remote.fetch(index.track,video ? .video : .audio,range:range,size:size) { data in
                if !sent {
                    sent = true
                    try await reply(status,length,extra)
                }
                try await Self.send(data,to:client)
                idle.schedule(deadline:.now()+30)
            }
        } catch {
            // A truncated response is closed without appending another HTTP header.
            if !sent && !Task.isCancelled {
                let code = (error as? UpstreamError)?.status ?? 0
                try await reply((400...599).contains(code) ? code : 502)
            }
        }
    }
}

struct HLSRedirect: Sendable {
    private let original: URLRequest
    init(_ request: URLRequest) { original = request }

    func redirected(to url: URL) -> URLRequest? {
        guard let source = original.url, let host = source.host else { return nil }
        var next = original
        if PilotPlayback.validated(url.absoluteString,manifest:false,cdnHost:host) == nil {
            guard PilotPlayback.validated(source.absoluteString,manifest:false) != nil,
                  PilotPlayback.validated(url.absoluteString,manifest:false) != nil else { return nil }
            // Only the provider's non-secret delivery fields may cross CDN hosts.
            let allowed = ["range","accept-encoding","referer","user-agent"]
            next = URLRequest(url:url)
            next.allHTTPHeaderFields = original.allHTTPHeaderFields?.filter { allowed.contains($0.key.lowercased()) }
        }
        next.url = url
        return next
    }
}

// One delegate per task, one connection pool per bridge. Only URLSession's
// serial delegate queue touches pending. Never iterate a media file byte by byte.
private final class RangeTransfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    enum Event: Sendable {
        case response(HTTPURLResponse)
        case block(Data, suspended: Bool)
    }
    let events: AsyncThrowingStream<Event,Error>
    private let output: AsyncThrowingStream<Event,Error>.Continuation
    private let redirects: HLSRedirect
    private let note: @Sendable (PlaybackMetric) -> Void
    private var pending = Data()

    init(_ request: URLRequest, note: @escaping @Sendable (PlaybackMetric) -> Void) {
        let stream = AsyncThrowingStream<Event,Error>.makeStream()
        events = stream.stream
        output = stream.continuation
        redirects = HLSRedirect(request)
        self.note = note
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        let next = request.url.flatMap { redirects.redirected(to:$0) }
        note(PlaybackMetric(stage:"REDIRECT",result:next == nil ? "REJECTED" : "OK",http:response.statusCode))
        completionHandler(next)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            output.finish(throwing:URLError(.badServerResponse))
            completionHandler(.cancel)
            return
        }
        output.yield(.response(http))
        completionHandler(http.statusCode == 206 ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        pending.append(data)
        guard pending.count >= 128*1024 else { return }
        // Backpressure from the loopback socket must reach the origin.
        dataTask.suspend()
        output.yield(.block(pending,suspended:true))
        pending = Data()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if !pending.isEmpty { output.yield(.block(pending,suspended:false)) }
        output.finish(throwing:error)
    }
}

private struct Remote: Sendable {
    let headers: [String:String]
    let note: @Sendable (PlaybackMetric) -> Void
    let begin: @Sendable (URLRequest,RangeTransfer) async throws -> URLSessionDataTask

    func index(_ track: AdaptiveTrack, _ kind: HLSIndex.Kind) async throws -> HLSIndex {
        let range = track.indexRange
        guard range.lowerBound >= 0, range.upperBound < Int64.max,
              range.upperBound - range.lowerBound < 1024*1024 else { throw URLError(.badURL) }
        var data = Data()
        let size = try await fetch(track,kind,range:range,size:nil) { data.append($0) }
        return try HLSIndex(track,data:data,size:size)
    }

    @discardableResult
    func fetch(_ track: AdaptiveTrack, _ kind: HLSIndex.Kind, range: ClosedRange<Int64>,
               size: Int64?, consume: (Data) async throws -> Void) async throws -> Int64 {
        let span = "\(range.lowerBound)-\(range.upperBound)"
        var request = URLRequest(url:track.url)
        request.httpShouldHandleCookies = false
        request.allHTTPHeaderFields = headers
        request.setValue("bytes="+span,forHTTPHeaderField:"Range")
        request.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        var metric = PlaybackMetric(stage:kind == .video ? "VIDEO_RANGE" : "AUDIO_RANGE",result:"STARTED")
        note(metric)
        defer { note(metric) }
        let transfer = RangeTransfer(request,note:note)
        let task: URLSessionDataTask
        do {
            task = try await begin(request,transfer)
        } catch {
            metric.result = "CANCELLED"
            metric.capture(error as NSError)
            throw error
        }
        do {
            return try await withTaskCancellationHandler(operation:{
                try Task.checkCancellation()
                let prefix = "bytes \(span)/"
                let length = range.upperBound - range.lowerBound + 1
                var total: Int64?
                for try await event in transfer.events {
                    try Task.checkCancellation()
                    switch event {
                    case .response(let http):
                        metric.http = http.statusCode
                        metric.declared = http.expectedContentLength
                        metric.body = "UNREAD"
                        guard (200...299).contains(http.statusCode) else {
                            throw LocalHLSBridge.UpstreamError(status:http.statusCode)
                        }
                        guard http.statusCode == 206, total == nil,
                              let field = http.value(forHTTPHeaderField:"Content-Range"), field.hasPrefix(prefix),
                              let bytes = Int64(field.dropFirst(prefix.count)), bytes > range.upperBound,
                              size == nil || size == bytes, metric.declared < 0 || metric.declared == length
                        else { throw URLError(.badServerResponse) }
                        total = bytes
                        metric.received = 0
                        metric.chunks = 0
                        metric.body = "PARTIAL"
                    case let .block(data,suspended):
                        guard total != nil, data.count <= length - metric.received else {
                            throw URLError(.badServerResponse)
                        }
                        metric.received += Int64(data.count)
                        metric.chunks += 1
                        try await consume(data)
                        if suspended { task.resume() }
                    }
                }
                try Task.checkCancellation()
                guard let total, metric.received == length else { throw URLError(.networkConnectionLost) }
                metric.body = "COMPLETE"
                metric.result = "OK"
                return total
            },onCancel:{ task.cancel() })
        } catch {
            task.cancel()
            metric.result = Task.isCancelled ? "CANCELLED" : "FAILED"
            metric.capture(error as NSError)
            throw error
        }
    }
}
