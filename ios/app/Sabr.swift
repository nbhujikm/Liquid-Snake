import Foundation

// Public wire fields from googlevideo 5.2.0. No script execution, credential
// generation, URL deciphering or fallback to another player.
struct PlaybackMetric: Sendable {
    let stage: String
    var result = "OK"
    var request = 0
    var http = 0
    var declared: Int64 = -1
    var received: Int64 = -1
    var body = ""
    var chunks = -1
    var position: Int64 = -1
    var processed: Int64 = -1
    var domain: String?
    var code: Int?
    var cause: Int?

    mutating func capture(_ error:NSError?) {
        guard let error else { return }
        domain = error.domain
        code = error.code
        cause = (error.userInfo[NSUnderlyingErrorKey] as? NSError)?.code
    }
}

struct StreamError: Error, CustomStringConvertible {
    let description: String
    let metric: PlaybackMetric?
    init(_ message: String, metric:PlaybackMetric? = nil) {
        description = message
        self.metric = metric
    }
}

// URLSession still refuses automatic redirects. Only the native player's
// initial GET may move between YouTube pages for the very same content.
enum WatchPage {
    enum Refusal: String, Error {
        case consent = "нужно согласие YouTube"
        case login = "требуется вход в YouTube"
        case challenge = "требуется проверка YouTube"
        case missing = "нет адреса перехода"
        case target = "переход вне страницы ролика"
        case different = "изменился идентификатор ролика"
        case loop = "цикл перенаправлений"
        case limit = "слишком много перенаправлений"
    }

    private static func videoIDs(_ url: URL) -> [String] {
        let items = URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems ?? []
        return items.filter { $0.name == "v" }.map { $0.value ?? "" }
    }

    private static func destination(_ response: HTTPURLResponse, from: URL, id: String) throws -> URL {
        guard let location = response.value(forHTTPHeaderField:"Location"), !location.isEmpty,
              let url = URL(string:location,relativeTo:from)?.absoluteURL else { throw Refusal.missing }
        guard url.scheme == "https", let host = url.host?.lowercased(),
              url.user == nil, url.password == nil, url.port == nil || url.port == 443,
              url.fragment == nil else { throw Refusal.target }
        switch host {
        case "consent.youtube.com","consent.google.com": throw Refusal.consent
        case "accounts.google.com","accounts.youtube.com": throw Refusal.login
        case "www.google.com","sorry.google.com":
            if url.path.hasPrefix("/sorry") { throw Refusal.challenge }
            throw Refusal.target
        case "www.youtube.com","m.youtube.com","youtube.com": break
        default: throw Refusal.target
        }
        let ids = videoIDs(url)
        switch url.path {
        case "/watch":
            guard ids == [id] else { throw Refusal.different }
        case "/shorts/" + id:
            guard ids.isEmpty || ids == [id] else { throw Refusal.different }
        case "/signin", "/login": throw Refusal.login
        case "/sorry", "/verify": throw Refusal.challenge
        default: throw Refusal.target
        }
        return url
    }

    static func load(_ initial: URLRequest, get: (URLRequest) async throws -> (Data,URLResponse)) async throws -> (Data,URLResponse) {
        guard initial.httpMethod == "GET", initial.httpBody == nil, let url = initial.url,
              url.scheme == "https", url.host == "www.youtube.com", url.path == "/watch",
              let id = videoIDs(url).first, videoIDs(url) == [id],
              id.range(of:"^[A-Za-z0-9_-]{11}$",options:.regularExpression) != nil
        else { return try await get(initial) }

        var current = url
        var request = initial
        var visited: Set<URL> = [url]
        while true {
            try Task.checkCancellation()
            let result = try await get(request)
            try Task.checkCancellation()
            guard let http = result.1 as? HTTPURLResponse,
                  [301,302,303,307,308].contains(http.statusCode) else { return result }
            do {
                let next = try destination(http,from:current,id:id)
                guard visited.count < 4 else { throw Refusal.limit }
                guard visited.insert(next).inserted else { throw Refusal.loop }
                if next.host == url.host {
                    request = initial
                    request.url = next
                } else {
                    // Never forward guest cookies or other credentials across origins.
                    request = URLRequest(url:next,timeoutInterval:initial.timeoutInterval)
                    request.httpShouldHandleCookies = false
                    request.setValue("text/html",forHTTPHeaderField:"Accept")
                }
                current = next
            } catch let error as Refusal {
                // Only fixed local diagnostics cross the bridge, never Location or HTML.
                return (Data(error.rawValue.utf8),http)
            }
        }
    }
}

struct UMPReader {
    private var buffer = Data()
    private var offset = 0
    private(set) var count = 0
    private func number(_ p: inout Int) -> Int? {
        guard p < buffer.count else { return nil }
        let first = Int(buffer[p])
        let n = first < 128 ? 0 : first < 192 ? 1 : first < 224 ? 2 : first < 240 ? 3 : 4
        guard p+n < buffer.count else { return nil }
        var v = n == 4 ? 0 : first & (127 >> n)
        for i in 0..<n {
            v |= Int(buffer[p+i+1]) << ((n == 4 ? 0 : 7-n)+8*i)
        }
        p += n+1
        return v
    }
    mutating func feed(_ data: Data, part: (Int,Data) throws -> Void) throws {
        buffer.append(data)
        while offset < buffer.count {
            var p = offset
            guard let kind = number(&p), let size = number(&p) else { break }
            guard kind > 0, size <= 8*1024*1024 else { throw StreamError("UMP: invalid part") }
            guard size <= buffer.count-p else { break }
            try Task.checkCancellation()
            try part(kind,buffer.subdata(in:p..<(p+size)))
            count += 1
            offset = p+size
        }
        if offset > 0 {
            buffer = Data(buffer.dropFirst(offset))
            offset = 0
        }
    }
    func finish() throws {
        guard buffer.isEmpty, count > 0 else { throw StreamError("UMP: truncated or empty response") }
    }
}

// Only the scalar and length-delimited fields needed for the VOD pair.
struct Proto {
    private(set) var ints = [Int:[Int]]()
    private(set) var blobs = [Int:Data]()
    static func varint(_ n: Int) -> Data {
        precondition(n >= 0)
        var result = Data(), n = n
        while n >= 128 { result.append(UInt8(n & 127) | 128); n >>= 7 }
        result.append(UInt8(n))
        return result
    }
    static func field(_ key: Int, _ value: Int) -> Data { varint(key*8)+varint(value) }
    static func field(_ key: Int, _ value: Data) -> Data { varint(key*8+2)+varint(value.count)+value }
    static func field(_ key: Int, _ text: String) -> Data { field(key,Data(text.utf8)) }
    private static func read(_ data: Data, _ p: inout Int) throws -> Int {
        var value = 0
        for shift in stride(from:0,through:56,by:7) {
            guard p < data.count else { break }
            let byte = Int(data[p]); p += 1
            value |= (byte & 127) << shift
            if byte < 128 { return value }
        }
        throw StreamError("UMP: bad protobuf integer")
    }
    init(_ data: Data) throws {
        var p = 0, fields = 0
        while p < data.count {
            let tag = try Self.read(data,&p), key = tag >> 3
            fields += 1
            guard key > 0, fields < 4096 else { throw StreamError("UMP: invalid field") }
            switch tag & 7 {
            case 0: ints[key,default:[]].append(try Self.read(data,&p))
            case 1: p += 8
            case 5: p += 4
            case 2:
                let n = try Self.read(data,&p)
                guard n <= data.count-p else { throw StreamError("UMP: incomplete field") }
                blobs[key] = data.subdata(in:p..<(p+n))
                p += n
            default: throw StreamError("UMP: unsupported wire field")
            }
        }
        if p != data.count { throw StreamError("UMP: incomplete fixed field") }
    }
    func int(_ key: Int) -> Int? { ints[key]?.last }
    func text(_ key: Int) -> String? { blobs[key].flatMap { String(data:$0,encoding:.utf8) } }
    func repeated(_ key: Int) throws -> [Int] {
        var result = ints[key] ?? []
        if let data = blobs[key] {
            var p = 0
            while p < data.count {
                guard result.count < 128 else { throw StreamError("SABR: context count") }
                result.append(try Self.read(data,&p))
            }
        }
        return result
    }
}

struct StreamFormat {
    let itag: Int
    let id: Data
    let codec: String
    let video: Bool
    let height: Int
    let bitrate: Int
    let duration: Double
    let track: String?
    init?(_ json: [String:Any]) {
        guard let mime = json["mimeType"] as? String,
              let codec = mime.split(separator:"\"").dropFirst().first.map(String.init),
              (mime.hasPrefix("video/mp4") && codec.hasPrefix("avc1.")) ||
              (mime.hasPrefix("audio/mp4") && codec == "mp4a.40.2"),
              codec.range(of:"^[a-zA-Z0-9.]+$",options:.regularExpression) != nil,
              let tag = json["itag"] as? Int, tag > 0,
              let modified = (json["lastModified"] as? String).flatMap(Int.init), modified > 0,
              let ms = (json["approxDurationMs"] as? String).flatMap(Double.init),
              ms > 0, ms < 604800000, json["initRange"] != nil,
              json["drmFamilies"] == nil, json["licenseInfos"] == nil,
              json["isDrc"] as? Bool != true, json["isVb"] as? Bool != true else { return nil }
        let audio = json["audioTrack"] as? [String:Any]
        guard audio?["audioIsDefault"] as? Bool != false else { return nil }
        track = audio?["id"] as? String
        video = mime.hasPrefix("video/")
        height = json["height"] as? Int ?? 0
        bitrate = min(100_000_000,max(1,json["bitrate"] as? Int ?? 1_000_000))
        duration = ms / 1000
        itag = tag
        self.codec = codec
        var raw = Proto.field(1,tag)+Proto.field(2,modified)
        if let tags = json["xtags"] as? String { raw += Proto.field(3,tags) }
        id = raw
    }
}

// A format listed on the watch page does not guarantee that the signed URL
// returns media. Check a bounded prefix before identifying it to AVFoundation.
enum MP4Header {
    static let size = 16
    static func request(_ url: URL) -> URLRequest {
        var req = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:8)
        req.httpShouldHandleCookies = false
        req.setValue("bytes=0-\(size-1)",forHTTPHeaderField:"Range")
        req.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        return req
    }
    static func status(_ response: URLResponse) throws -> Int {
        guard let http = response as? HTTPURLResponse else { throw StreamError("GET · нет HTTP-ответа") }
        let code = http.statusCode
        guard code == 200 || code == 206 else {
            throw StreamError("GET · HTTP \(code)" + (code == 403 ? " · доступ запрещён" : ""))
        }
        if code == 206 {
            let range = http.value(forHTTPHeaderField:"Content-Range") ?? ""
            let pieces = range.lowercased().split(separator:"/",omittingEmptySubsequences:false)
            guard pieces.count == 2, pieces[0] == "bytes 0-\(size-1)",
                  pieces[1] == "*" || (Int(pieces[1]) ?? 0) >= size else {
                throw StreamError("GET · HTTP 206 · неверный диапазон")
            }
        }
        let mime = http.mimeType?.lowercased() ?? ""
        if mime.hasPrefix("text/") || mime == "application/json" || mime == "application/xml" {
            throw StreamError("GET · HTTP \(code) · текст вместо MP4")
        }
        return code
    }
    static func validate(_ bytes: [UInt8], status: Int) throws {
        guard bytes.count == size else {
            throw StreamError("GET · HTTP \(status) · неполный заголовок (\(bytes.count) байт)")
        }
        let length = bytes.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        guard length >= UInt32(size), (length-16) % 4 == 0,
              bytes[4..<8].elementsEqual("ftyp".utf8) else {
            throw StreamError("GET · HTTP \(status) · нет заголовка MP4 (ftyp)")
        }
    }
}

// Pick a single transport before the first media request. Never switch
// transports in response to a server refusal.
enum PlaybackSource {
    case mp4(url: URL, height: Int, duration: Double)
    case sabr(SabrSession)

    private typealias Object = [String:Any]
    static func transport(_ text: String) throws -> URL {
        guard let url = URL(string:text), url.scheme == "https", url.port == nil || url.port == 443,
              url.user == nil, url.password == nil, url.fragment == nil,
              url.host?.lowercased().hasSuffix(".googlevideo.com") == true,
              url.path == "/videoplayback" else { throw StreamError("YouTube: unexpected endpoint") }
        return url
    }
    private static func direct(_ format: Object) -> (url: URL, height: Int)? {
        guard format["signatureCipher"] == nil, format["cipher"] == nil,
              format["drmFamilies"] == nil, format["licenseInfos"] == nil,
              format["isDrc"] as? Bool != true, format["isVb"] as? Bool != true,
              (format["audioTrack"] as? Object)?["audioIsDefault"] as? Bool != false,
              let mime = format["mimeType"] as? String,
              mime.range(of:#"^video/mp4\s*;\s*codecs\s*=\s*"avc1\.[0-9A-Fa-f]{6}\s*,\s*mp4a\.40\.2"$"#,
                         options:.regularExpression) != nil,
              let height = format["height"] as? Int, (1...720).contains(height),
              let text = format["url"] as? String, let url = try? transport(text),
              url.absoluteString == text else { return nil }
        return (url,height)
    }
    init(videoID: String, html: String) throws {
        guard let marker = html.range(of:#"ytInitialPlayerResponse\s*=\s*\{"#,options:.regularExpression)
        else { throw StreamError("YouTube: no player response (guest session)") }
        let start = html.index(before:marker.upperBound)
        var depth = 0, quoted = false, escaped = false, end: String.Index?
        for i in html[start...].indices {
            let c = html[i]
            if escaped { escaped = false }
            else if c == "\\" && quoted { escaped = true }
            else if c == "\"" { quoted.toggle() }
            else if !quoted && c == "{" { depth += 1 }
            else if !quoted && c == "}" {
                depth -= 1
                if depth == 0 { end = i; break }
            }
        }
        guard let end, let obj = try JSONSerialization.jsonObject(with:Data(html[start...end].utf8)) as? Object
        else { throw StreamError("YouTube: incomplete player response") }
        let status = obj["playabilityStatus"] as? Object
        let state = status?["status"] as? String ?? "UNKNOWN"
        guard state == "OK" else {
            let known = ["LOGIN_REQUIRED","UNPLAYABLE","LIVE_STREAM_OFFLINE","AGE_CHECK_REQUIRED","CONTENT_CHECK_REQUIRED","ERROR"]
            throw StreamError("YouTube: " + (known.contains(state) ? state : "playback not allowed"))
        }
        guard let details = obj["videoDetails"] as? Object, details["videoId"] as? String == videoID,
              details["isLive"] as? Bool != true else { throw StreamError("YouTube: different video or live stream") }
        let data = obj["streamingData"] as? Object ?? [:]
        guard data["licenseInfos"] == nil, data["drmFamilies"] == nil else {
            throw StreamError("YouTube: protected stream")
        }
        if let best = (data["formats"] as? [Object] ?? []).compactMap(Self.direct).max(by:{ $0.height < $1.height }) {
            let length = (details["lengthSeconds"] as? String).flatMap(Double.init) ?? 0
            self = .mp4(url:best.url,height:best.height,duration:length.isFinite && length > 0 && length <= 604800 ? length : 0)
            return
        }
        self = .sabr(try SabrSession(videoID:videoID,html:html,obj:obj,data:data))
    }
}

struct SabrSession {
    let videoID: String
    let endpoint: URL
    let config: Data
    let client: Data
    let video, audio: StreamFormat
    fileprivate init(videoID: String, html: String, obj: [String:Any], data: [String:Any]) throws {
        typealias Object = [String:Any]
        self.videoID = videoID
        guard let url = data["serverAbrStreamingUrl"] as? String else { throw StreamError("YouTube: no direct MP4 or SABR URL") }
        endpoint = try PlaybackSource.transport(url)
        let player = obj["playerConfig"] as? Object
        let common = player?["mediaCommonConfig"] as? Object
        let request = common?["mediaUstreamerRequestConfig"] as? Object
        guard var base64 = request?["videoPlaybackUstreamerConfig"] as? String else {
            throw StreamError("SABR: missing streaming config")
        }
        base64 = base64.replacingOccurrences(of:"-",with:"+").replacingOccurrences(of:"_",with:"/")
        while base64.utf8.count % 4 != 0 { base64 += "=" }
        guard let raw = Data(base64Encoded:base64), !raw.isEmpty else { throw StreamError("SABR: invalid config") }
        config = raw
        guard let match = html.range(of:#""INNERTUBE_CLIENT_VERSION"\s*:\s*"[^"]+""#,options:.regularExpression),
              let version = html[match].split(separator:"\"").last else { throw StreamError("YouTube: missing client version") }
        let mobile = html.range(of:#""INNERTUBE_CONTEXT_CLIENT_NAME"\s*:\s*"?2"?(?=\s*[,}])"#,options:.regularExpression) != nil
        client = Proto.field(16,mobile ? 2 : 1)+Proto.field(17,String(version))
        let formats = (data["adaptiveFormats"] as? [Object] ?? []).compactMap(StreamFormat.init)
        guard let v = formats.filter({ $0.video && $0.height <= 720 }).max(by: { $0.height < $1.height }),
              let a = formats.first(where: { !$0.video }), abs(v.duration-a.duration)<2
        else { throw StreamError("SABR: no compatible clear AVC/AAC fMP4 pair") }
        video = v; audio = a
    }
}

// Restrict the first implementation to single-track, unencrypted fragmented MP4.
// Keep the original decode timeline on both renditions. Never concatenate tracks.
private struct Box {
    let name: String
    let begin, end: Int
    var payload: Int { begin+8 }
    static func read(_ data: Data, _ range: Range<Int>) throws -> [Box] {
        var p = range.lowerBound, result = [Box]()
        guard p >= 0, range.upperBound <= data.count else { throw StreamError("fMP4: invalid container") }
        while p < range.upperBound {
            guard range.upperBound-p >= 8, result.count < 2048 else { throw StreamError("fMP4: broken box") }
            let size = try data.number(p)
            guard size >= 8, size <= range.upperBound-p else { throw StreamError("fMP4: invalid box length") }
            let name = String(decoding:data[(p+4)..<(p+8)],as:UTF8.self)
            guard !["pssh","senc","encv","enca","sinf"].contains(name) else { throw StreamError("fMP4: encrypted track") }
            result.append(Box(name:name,begin:p,end:p+size))
            p += size
        }
        return result
    }
    func children(_ data: Data) throws -> [Box] { try Box.read(data,payload..<end) }
    func child(_ name: String, _ data: Data) throws -> Box {
        let matches = try children(data).filter { $0.name == name }
        guard matches.count == 1 else { throw StreamError("fMP4: expected one \(name)") }
        return matches[0]
    }
}
private extension Data {
    func number(_ p: Int, _ size: Int = 4) throws -> Int {
        guard p >= 0, p+size <= count, size < 8 || self[p] < 128 else { throw StreamError("fMP4: invalid number") }
        return self[p..<(p+size)].reduce(0) { $0 << 8 | Int($1) }
    }
    mutating func put32(_ p: Int, _ n: Int) {
        for i in 0..<4 { self[p+i] = UInt8(truncatingIfNeeded:n >> (24-8*i)) }
    }
}

struct FragmentTrack {
    let id: Int
    let scale: Int
    init(_ data: Data, video: Bool) throws {
        let boxes = try Box.read(data,0..<data.count)
        guard boxes.first?.name == "ftyp", let moov = boxes.first(where:{ $0.name == "moov" }) else {
            throw StreamError("fMP4: missing ftyp/moov")
        }
        _ = try moov.child("mvex",data)
        let trak = try moov.child("trak",data)
        let tk = try trak.child("tkhd",data)
        let mdia = try trak.child("mdia",data)
        let md = try mdia.child("mdhd",data)
        let stsd = try mdia.child("minf",data).child("stbl",data).child("stsd",data)
        guard md.payload+24 <= md.end, tk.payload+24 <= tk.end, stsd.payload+16 <= stsd.end else {
            throw StreamError("fMP4: incomplete init")
        }
        id = try data.number(tk.payload+(data[tk.payload] == 1 ? 20 : 12))
        scale = try data.number(md.payload+(data[md.payload] == 1 ? 20 : 12))
        let entries = try Box.read(data,(stsd.payload+8)..<stsd.end)
        guard id > 0, scale > 0, entries.count == 1, entries.first?.name == (video ? "avc1" : "mp4a") else {
            throw StreamError("fMP4: unexpected track or codec")
        }
    }

    func fragment(_ bytes: Data, start: Double) throws -> Data {
        let boxes = try Box.read(bytes,0..<bytes.count)
        let fragments = boxes.filter { $0.name == "moof" }
        guard !fragments.isEmpty, boxes.filter({ $0.name == "mdat" }).count == fragments.count else {
            throw StreamError("fMP4: missing moof/mdat")
        }
        var result = bytes
        for moof in fragments {
            let traf = try moof.child("traf",bytes)
            let tfhd = try traf.child("tfhd",bytes)
            guard tfhd.payload+8 <= tfhd.end, try bytes.number(tfhd.payload+4) == id,
                  try bytes.number(tfhd.payload) & 1 == 0 else { throw StreamError("fMP4: incompatible track offset") }
            let children = try traf.children(bytes)
            guard children.contains(where:{ $0.name == "trun" }) else { throw StreamError("fMP4: missing trun") }
            if let dt = children.first(where:{ $0.name == "tfdt" }) {
                guard dt.payload+8 <= dt.end, bytes[dt.payload] <= 1,
                      bytes[dt.payload] == 0 || dt.payload+12 <= dt.end else { throw StreamError("fMP4: bad tfdt") }
                let ticks = try bytes.number(dt.payload+4,bytes[dt.payload] == 1 ? 8 : 4)
                if moof.begin == fragments.first?.begin && abs(Double(ticks)/Double(scale)-start) > 0.25 {
                    throw StreamError("fMP4: decode time mismatch")
                }
                continue
            }
            // One movie fragment with explicit moof-relative trun offsets can
            // safely gain a tfdt from its UMP time range without transcoding.
            guard fragments.count == 1 else { throw StreamError("fMP4: missing tfdt for multiple fragments") }
            for trun in children where trun.name == "trun" {
                guard trun.payload+12 <= trun.end, try bytes.number(trun.payload) & 1 != 0 else {
                    throw StreamError("fMP4: cannot relocate trun")
                }
                let offset = try bytes.number(trun.payload+8)
                guard offset >= moof.end-moof.begin, offset < bytes.count-moof.begin else { throw StreamError("fMP4: invalid trun offset") }
                result.put32(trun.payload+8,offset+20)
            }
            let ticks = Int((start*Double(scale)).rounded())
            var box = Data([0,0,0,20,116,102,100,116,1,0,0,0,0,0,0,0,0,0,0,0])
            box.put32(12,ticks >> 32); box.put32(16,ticks)
            result.put32(moof.begin,moof.end-moof.begin+20)
            result.put32(traf.begin,traf.end-traf.begin+20)
            result.insert(contentsOf:box,at:tfhd.end)
            // sidx offsets no longer describe this fragment.
            for index in boxes where index.name == "sidx" && index.begin < moof.begin {
                result.replaceSubrange((index.begin+4)..<(index.begin+8),with:"free".utf8)
            }
        }
        return result
    }
}

struct MediaPiece {
    let number: Int
    let start, duration: Double
    let data: Data
    var end: Double { start+duration }
}

final class Rendition {
    let format: StreamFormat
    let name: String
    var lastNumber: Int?
    private var mp4: FragmentTrack?
    private(set) var initialization: Data?
    private(set) var pieces = [MediaPiece]()
    private(set) var count = 0
    init(_ format: StreamFormat) {
        self.format = format
        name = format.video ? "v" : "a"
    }
    var end: Double { pieces.last?.end ?? 0 }
    var finished: Bool {
        guard let last = pieces.last else { return false }
        if let n = lastNumber, n > 0 { return last.number == n }
        return last.end >= format.duration-0.025
    }
    var range: Data? {
        guard let first = pieces.first, let last = pieces.last else { return nil }
        var b = Proto.field(1,format.id)
        b += Proto.field(2,Int((first.start*1000).rounded()))
        b += Proto.field(3,Int(((last.end-first.start)*1000).rounded()))
        b += Proto.field(4,first.number)+Proto.field(5,last.number)
        return b
    }
    func add(_ h: Proto, _ data: Data) throws {
        guard !data.isEmpty, h.int(14) == nil || h.int(14) == data.count else { throw StreamError("UMP: incomplete segment") }
        if h.int(8) == 1 {
            if let initialization, initialization != data { throw StreamError("fMP4: init changed") }
            mp4 = try FragmentTrack(data,video:format.video)
            initialization = data
            return
        }
        guard let mp4, let number = h.int(9), number < Int(Int32.max) else { throw StreamError("UMP: missing init or sequence") }
        if let last = pieces.last {
            if number <= last.number { return }
            guard number == last.number+1 else { throw StreamError("UMP: missing sequence") }
        }
        let time = try h.blobs[15].map(Proto.init)
        let scale = Double(time?.int(3) ?? 1000)
        let start = time.map { Double($0.int(1) ?? 0)/scale } ?? Double(h.int(11) ?? 0)/1000
        let duration = time.map { Double($0.int(2) ?? 0)/scale } ?? Double(h.int(12) ?? 0)/1000
        guard scale > 0, start >= 0, start <= format.duration+1, duration > 0, duration <= 12,
              abs(start-end) < 0.25 else { throw StreamError("UMP: inconsistent timeline") }
        let fragment = try mp4.fragment(data,start:start)
        pieces.append(MediaPiece(number:number,start:start,duration:duration,data:fragment))
        count += 1
    }
    func trim(before: Double) {
        while pieces.count > 3, let first = pieces.first, first.end < before { pieces.removeFirst() }
    }
    func publish(into files: inout [String:Data]) {
        guard let initialization, let first = pieces.first else { return }
        files[name+".mp4"] = initialization
        var text = "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:12\n#EXT-X-MEDIA-SEQUENCE:\(first.number)\n"
        text += "#EXT-X-MAP:URI=\"\(name).mp4\"\n"
        for p in pieces {
            let path = "\(name)-\(p.number).m4s"
            text += "#EXTINF:\(p.duration),\n\(path)\n"
            files[path] = p.data
        }
        if finished { text += "#EXT-X-ENDLIST\n" }
        files[name+".m3u8"] = Data(text.utf8)
    }
}

final class Delivery {
    private struct Pending {
        let header: Proto
        let track: Rendition
        var data = Data()
    }
    let session: SabrSession
    let audio, video: Rendition
    private var pending = [Int:Pending]()
    private var cookie: Data?
    private var contexts = [Int:Data]()
    private var enabled = Set<Int>()
    private var endpoint: URL
    private(set) var requestNumber = 0
    private var redirects = 0
    private var stalls = 0
    private var previousCount = 0
    private(set) var backoff = 0
    private(set) var target: Double = 25
    init(_ session: SabrSession) {
        self.session = session
        audio = Rendition(session.audio)
        video = Rendition(session.video)
        endpoint = session.endpoint
    }
    var ready: Bool { audio.count > 0 && video.count > 0 }
    var finished: Bool { audio.finished && video.finished }
    var counts: String { "V\(video.count) A\(audio.count)" }
    var frontier: Double { min(video.end,audio.end) }
    func request(position: Double) throws -> (URL,Data) {
        guard position.isFinite, position >= 0, position < 604801 else { throw StreamError("SABR: invalid position") }
        var state = Proto.field(21,session.video.height)+Proto.field(28,Int(position*1000))
        state += Proto.field(34,2)+Proto.field(40,0)
        if let id = session.audio.track { state += Proto.field(69,id) }
        var data = Proto.field(1,state)
        for track in [audio,video] {
            if track.initialization != nil { data += Proto.field(2,track.format.id) }
            if let range = track.range { data += Proto.field(3,range) }
        }
        data += Proto.field(5,session.config)
        data += Proto.field(16,session.audio.id)+Proto.field(17,session.video.id)
        var context = Proto.field(1,session.client)
        if let cookie { context += Proto.field(3,cookie) }
        for (key,value) in contexts {
            if enabled.contains(key) { context += Proto.field(5,Proto.field(1,key)+Proto.field(2,value)) }
            else { context += Proto.field(6,key) }
        }
        data += Proto.field(19,context)
        // Preserve the provider's URL bytes, including all authorization fields.
        guard var parts = URLComponents(url:endpoint,resolvingAgainstBaseURL:false) else { throw StreamError("SABR: invalid URL") }
        var query = (parts.percentEncodedQuery ?? "").split(separator:"&").filter { !$0.hasPrefix("rn=") }.map(String.init)
        query.append("rn=\(requestNumber)")
        parts.percentEncodedQuery = query.joined(separator:"&")
        guard let url = parts.url else { throw StreamError("SABR: invalid request") }
        requestNumber += 1
        backoff = 0
        return (url,data)
    }
    private func track(_ tag: Int?) throws -> Rendition {
        if tag == audio.format.itag { return audio }
        if tag == video.format.itag { return video }
        throw StreamError("SABR: different format")
    }
    private func checkID(_ id: String?) throws {
        if let id, !id.isEmpty, id != session.videoID { throw StreamError("SABR: contentId mismatch") }
    }
    func consume(_ type: Int, _ data: Data) throws {
        switch type {
        case 12: throw StreamError("UMP: encrypted media unavailable")
        case 20:
            let h = try Proto(data)
            try checkID(h.text(2))
            let format = try h.blobs[13].map(Proto.init)
            let t = try track(h.int(3) ?? format?.int(1))
            guard let id = h.int(1), id <= 255, pending[id] == nil, pending.count < 4,
                  (h.int(7) ?? 0) == 0, (h.int(17) ?? 0) == 0,
                  (h.int(14) ?? 0) <= 16*1024*1024 else { throw StreamError("UMP: unsupported media header") }
            pending[id] = Pending(header:h,track:t)
        case 21:
            guard let b = data.first, let length = pending[Int(b)]?.data.count,
                  length+data.count-1 <= 16*1024*1024 else { throw StreamError("UMP: invalid MEDIA part") }
            pending[Int(b)]?.data.append(data.dropFirst())
        case 22:
            guard let b = data.first, let item = pending.removeValue(forKey:Int(b)) else { throw StreamError("UMP: unexpected MEDIA_END") }
            try item.track.add(item.header,item.data)
            let bytes = (video.pieces+audio.pieces).reduce(0) { $0+$1.data.count }
            guard bytes <= 64*1024*1024 else { throw StreamError("HLS: playback window exceeded") }
        case 35:
            let p = try Proto(data)
            try checkID(p.text(8))
            if let raw = p.blobs[7] { cookie = raw }
            backoff = p.int(4) ?? 0
            guard backoff <= 30000 else { throw StreamError("SABR: server requested a long backoff") }
            if let ms = [p.int(1),p.int(2)].compactMap({ $0 }).max() { target = min(40,max(15,Double(ms)/1000)) }
        case 42:
            let meta = try Proto(data)
            try checkID(meta.text(1))
            guard let raw = meta.blobs[2] else { throw StreamError("SABR: missing format id") }
            let t = try track(Proto(raw).int(1))
            if let mime = meta.text(5), !mime.hasPrefix(t.format.video ? "video/mp4" : "audio/mp4") {
                throw StreamError("SABR: incompatible container")
            }
            t.lastNumber = meta.int(4)
        case 43:
            redirects += 1
            guard redirects <= 3, let raw = try Proto(data).text(1) else { throw StreamError("SABR: invalid redirect") }
            endpoint = try PlaybackSource.transport(raw)
        case 44: throw StreamError("SABR: server error \(try Proto(data).int(2) ?? 0)")
        case 45: throw StreamError("SABR: server requires repositioning")
        case 46: throw StreamError("SABR: player session expired")
        case 57:
            let p = try Proto(data)
            guard let k = p.int(1), let value = p.blobs[3], value.count <= 65536, contexts.count < 128 else {
                throw StreamError("SABR: invalid context")
            }
            if p.int(5) != 2 || contexts[k] == nil { contexts[k] = value }
            if p.int(4) == 1 { enabled.insert(k) }
        case 58:
            let status = try Proto(data).int(1) ?? 0
            guard status <= 1 else { throw StreamError("SABR: attestation required or rejected (\(status))") }
        case 59:
            let policy = try Proto(data)
            enabled.formUnion(try policy.repeated(1))
            enabled.subtract(try policy.repeated(2))
            for key in try policy.repeated(3) { contexts[key] = nil; enabled.remove(key) }
        case 31,69: throw StreamError("SABR: live or timed insertion unsupported")
        default: break
        }
    }
    func finishResponse() throws {
        guard pending.isEmpty else { throw StreamError("UMP: missing MEDIA_END") }
        let n = video.count+audio.count
        stalls = n == previousCount ? stalls+1 : 0
        previousCount = n
        if stalls >= 3 { throw StreamError("SABR: no media progress") }
    }
    func files() -> [String:Data] {
        guard ready else { return [:] }
        let bandwidth = (video.format.bitrate+audio.format.bitrate)*2
        let master = """
        #EXTM3U
        #EXT-X-VERSION:7
        #EXT-X-START:TIME-OFFSET=0,PRECISE=YES
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Main",DEFAULT=YES,AUTOSELECT=YES,URI="a.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=\(bandwidth),CODECS="\(video.format.codec),\(audio.format.codec)",AUDIO="sound"
        v.m3u8

        """
        var result = ["master.m3u8":Data(master.utf8)]
        video.publish(into:&result)
        audio.publish(into:&result)
        return result
    }
}
