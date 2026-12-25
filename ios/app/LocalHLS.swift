import Foundation
import Network

// Per-attempt loopback origin. No files on disk or route to the LAN.
// All mutable server state is owned by the same serial queue.
final class LocalHLS: @unchecked Sendable {
    private let queue = DispatchQueue(label:"LiquidSnake.LocalHLS")
    private let listener: NWListener
    private let path = "/"+UUID().uuidString+"/"
    private var clients = [ObjectIdentifier:NWConnection]()
    private var files = [String:Data]()
    private var stopped = false
    private var published = false
    private var playhead = 0.0
    private let ready: (URL) -> Void
    private let error: (StreamError) -> Void

    init(ready: @escaping (URL) -> Void, error: @escaping (StreamError) -> Void) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host:"127.0.0.1",port:.any)
        listener = try NWListener(using:parameters)
        self.ready = ready
        self.error = error
        listener.newConnectionHandler = { [weak self] c in self?.accept(c) }
        listener.stateUpdateHandler = { [weak self] state in
            guard let self, !self.stopped else { return }
            switch state {
            case .ready: self.notify()
            case .failed: self.error(StreamError("HLS: localhost unavailable"))
            default: break
            }
        }
        listener.start(queue:queue)
    }
    func setPosition(_ t: Double) { queue.async { self.playhead = t } }
    var position: Double { queue.sync { playhead } }
    func update(_ next: [String:Data]) {
        queue.sync {
            if !stopped { files = next; notify() }
        }
    }
    func stop() {
        queue.async {
            self.stopped = true
            self.listener.cancel()
            for client in self.clients.values { client.cancel() }
            self.clients.removeAll()
            self.files.removeAll()
        }
    }
    private func notify() {
        guard !published, let port = listener.port, !files.isEmpty,
              let url = URL(string:"http://127.0.0.1:\(port.rawValue)\(path)master.m3u8") else { return }
        published = true
        ready(url)
    }
    private func accept(_ client: NWConnection) {
        guard !stopped, clients.count < 16 else { client.cancel(); return }
        clients[ObjectIdentifier(client)] = client
        client.start(queue:queue)
        queue.asyncAfter(deadline:.now()+12) { [weak self,weak client] in
            if let client { self?.close(client) }
        }
        receive(client,Data())
    }
    private func close(_ client: NWConnection) {
        clients[ObjectIdentifier(client)] = nil
        client.cancel()
    }
    private func receive(_ client: NWConnection, _ prefix: Data) {
        client.receive(minimumIncompleteLength:1,maximumLength:8192) { [weak self,weak client] bytes,_,done,failure in
            guard let self, let client else { return }
            guard let bytes, failure == nil, !self.stopped, prefix.count+bytes.count <= 16384 else { self.close(client); return }
            let data = prefix+bytes
            if let end = data.range(of:Data("\r\n\r\n".utf8)) {
                let header = String(decoding:data[..<end.lowerBound],as:UTF8.self)
                self.reply(client,header)
            } else if done { self.close(client) }
            else { self.receive(client,data) }
        }
    }
    private func reply(_ client: NWConnection, _ headers: String) {
        let lines = headers.components(separatedBy:"\r\n")
        let request = lines[0].split(separator:" ")
        guard request.count == 3, ["GET","HEAD"].contains(String(request[0])), request[1].hasPrefix(path) else {
            close(client); return
        }
        let key = String(request[1].dropFirst(path.count))
        let file = files[key]
        let size = file?.count ?? 0
        let mime = key.hasSuffix(".m3u8") ? "application/vnd.apple.mpegurl" : key.hasPrefix("a") ? "audio/mp4" : "video/mp4"
        var range = 0..<size
        var status = file == nil ? "404 Not Found" : "200 OK"
        var extra = ""
        if size > 0, let line = lines.first(where:{ $0.lowercased().hasPrefix("range:") }) {
            let pair = line.lowercased().replacingOccurrences(of:" ",with:"").dropFirst("range:bytes=".count)
                .split(separator:"-",omittingEmptySubsequences:false)
            if pair.count == 2, let first = Int(pair[0]), first >= 0, first < size,
               let last = pair[1].isEmpty ? size-1 : Int(pair[1]), last >= first {
                range = first..<(min(last,size-1)+1)
                status = "206 Partial Content"
                extra = "Content-Range: bytes \(first)-\(range.upperBound-1)/\(size)\r\n"
            } else {
                range = 0..<0
                status = "416 Range Not Satisfiable"
                extra = "Content-Range: bytes */\(size)\r\n"
            }
        }
        let header = "HTTP/1.1 \(status)\r\nContent-Type: \(mime)\r\nContent-Length: \(range.count)\r\n" +
            extra+"Cache-Control: no-store\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n"
        var body = Data(header.utf8)
        if let file, request[0] == "GET" { body.append(file[range]) }
        client.send(content:body,completion:.contentProcessed { [weak self,weak client] _ in
            if let client { self?.close(client) }
        })
    }
}

// One streaming HTTP transaction at a time. A bounded queue terminates on
// overload rather than dropping part of an UMP message.
private final class StreamHTTP: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    typealias Stream = AsyncThrowingStream<Data,Error>
    private let sink: Stream.Continuation
    init(_ sink: Stream.Continuation) { self.sink = sink }
    static func chunks(_ request: URLRequest) -> (Stream, URLSession) {
        var connection: URLSession!
        let stream = Stream(bufferingPolicy:.bufferingOldest(128)) { sink in
            let config = URLSessionConfiguration.ephemeral
            config.urlCache = nil
            config.httpCookieStorage = nil
            config.httpShouldSetCookies = false
            config.timeoutIntervalForResource = 40
            let session = URLSession(configuration:config,delegate:StreamHTTP(sink),delegateQueue:nil)
            connection = session
            let task = session.dataTask(with:request)
            sink.onTermination = { _ in task.cancel(); session.invalidateAndCancel() }
            task.resume()
        }
        return (stream,connection)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200, response.mimeType?.lowercased() == "application/vnd.yt-ump" else {
            let reason = status == 200 ? "SABR: expected application/vnd.yt-ump" : "SABR: HTTP \(status)"
            sink.finish(throwing:StreamError(reason))
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if case .dropped = sink.yield(data) {
            sink.finish(throwing:StreamError("UMP: consumer overrun"))
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error { sink.finish(throwing:StreamError("SABR: network \((error as NSError).code)")) }
        else { sink.finish() }
        session.finishTasksAndInvalidate()
    }
}

extension Delivery {
    func stream(to origin: LocalHLS, note: @escaping (String) -> Void) async throws {
        var first = true
        while !finished {
            try Task.checkCancellation()
            while frontier-origin.position > target {
                try await Task.sleep(nanoseconds:250_000_000)
            }
            if backoff > 0 { try await Task.sleep(nanoseconds:UInt64(backoff)*1_000_000) }
            let position = origin.position
            for track in [audio,video] { track.trim(before:position-24) }
            let (url,body) = try request(position:position)
            var req = URLRequest(url:url,timeoutInterval:15)
            req.httpMethod = "POST"
            req.httpBody = body
            req.setValue("application/x-protobuf",forHTTPHeaderField:"Content-Type")
            req.setValue("application/vnd.yt-ump",forHTTPHeaderField:"Accept")
            req.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
            var ump = UMPReader()
            var length = 0
            let (chunks, connection) = StreamHTTP.chunks(req)
            defer { connection.invalidateAndCancel() }
            for try await bytes in chunks {
                try Task.checkCancellation()
                length += bytes.count
                guard length <= 64*1024*1024 else { throw StreamError("SABR: oversized response") }
                try ump.feed(bytes) { type, payload in
                    try self.consume(type,payload)
                    if type == 22 && self.ready {
                        origin.update(self.files())
                        if first { first = false; note("UMP → fMP4 \(self.counts)") }
                    }
                }
            }
            try Task.checkCancellation()
            try ump.finish()
            try finishResponse()
            note("UMP \(counts)")
        }
        note("UMP complete \(counts)")
    }
}
