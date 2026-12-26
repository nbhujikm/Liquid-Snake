import Foundation

@main
struct SabrChecks {
    static func checkRedirects() async throws {
        let source = URL(string:"https://www.youtube.com/watch?v=abcdefghijk")!
        var request = URLRequest(url:source)
        request.setValue("fixture",forHTTPHeaderField:"Cookie")
        request.setValue("fixture",forHTTPHeaderField:"Authorization")
        func reply(_ url: URL, _ code: Int, _ location: String) -> (Data,URLResponse) {
            (Data("fixture body".utf8),HTTPURLResponse(url:url,statusCode:code,httpVersion:nil,
                headerFields:["Location":location])!)
        }
        var count = 0
        let result = try await WatchPage.load(request) { next in
            count += 1
            let url = next.url!
            if count == 1 { return reply(url,302,"/watch?v=abcdefghijk&app=desktop") }
            if count == 2 {
                precondition(next.value(forHTTPHeaderField:"Cookie") == "fixture")
                return reply(url,302,"https://m.youtube.com/shorts/abcdefghijk")
            }
            precondition(next.httpMethod == "GET" && url.host == "m.youtube.com")
            precondition(next.value(forHTTPHeaderField:"Cookie") == nil)
            precondition(next.value(forHTTPHeaderField:"Authorization") == nil)
            return reply(url,200,"")
        }
        precondition(count == 3 && (result.1 as? HTTPURLResponse)?.statusCode == 200)
        let blocked: [(String,WatchPage.Refusal)] = [
            (source.absoluteString,.loop),("/watch?v=wrongId0000",.different),
            ("/watch?v=abcdefghijk&v=wrongId0000",.different),
            ("https://www.youtube.com.evil.invalid/watch?v=abcdefghijk",.target),
            ("http://www.youtube.com/watch?v=abcdefghijk",.target),
            ("https://m.youtube.com:8443/watch?v=abcdefghijk",.target),
            ("https://consent.youtube.com/m",.consent),
            ("https://accounts.google.com/login",.login),
            ("https://www.google.com/sorry/index",.challenge)
        ]
        for (location,reason) in blocked {
            count = 0
            let (body,_) = try await WatchPage.load(request) { next in
                count += 1
                return reply(next.url!,302,location)
            }
            precondition(count == 1 && String(decoding:body,as:UTF8.self) == reason.rawValue)
        }
        count = 0
        let (limit,_) = try await WatchPage.load(request) { next in
            count += 1
            return reply(next.url!,302,"/watch?v=abcdefghijk&step=\(count)")
        }
        precondition(count == 4 && limit == Data(WatchPage.Refusal.limit.rawValue.utf8))
        request.httpMethod = "POST"
        count = 0
        _ = try await WatchPage.load(request) { next in
            count += 1
            return reply(next.url!,302,"/watch?v=abcdefghijk&new=1")
        }
        precondition(count == 1)
        print("Watch session redirect checks passed")
    }
    static func checkMediaResponse() {
        func result(_ status: Int, _ expiry: String, post: Int = 1, mime: String = "application/vnd.yt-ump") -> String? {
            let url = URL(string:"https://example.googlevideo.com/videoplayback?private=secret&expire=" + expiry)!
            let reply = HTTPURLResponse(url:url,statusCode:status,httpVersion:"HTTP/1.1",headerFields:[
                "Date":"Thu, 01 Jan 1970 00:01:00 GMT", "Content-Type":mime, "Content-Length":"0"
            ])!
            let failure = MediaResponse.failure(reply,post:post)
            if status == 403 {
                precondition(failure?.metric?.declared == 0 && failure?.metric?.received == -1)
                precondition(failure?.metric?.body == "UNREAD" && failure?.metric?.http == status)
            }
            return failure?.description
        }
        precondition(result(403,"61") == "POST 1 · HTTP 403 · доступ запрещён · срок не истёк · заявлено 0 Б · тело не читалось")
        precondition(result(403,"60",post:3) == "POST 3 · HTTP 403 · доступ запрещён · срок истёк · заявлено 0 Б · тело не читалось")
        precondition(result(403,"unknown") == "POST 1 · HTTP 403 · доступ запрещён · заявлено 0 Б · тело не читалось")
        precondition(result(503,"61") == "POST 1 · HTTP 503 · заявлено 0 Б · тело не читалось")
        precondition(result(200,"61",mime:"text/html") != nil)
        precondition(result(200,"61") == nil)
        print("SABR HTTP response checks passed")
    }
    static func checkMP4(_ base: [String:Any]) throws {
        typealias Object = [String:Any]
        let url = "https://fixture.googlevideo.com/videoplayback?a=%2B%2F&b=2"
        let muxed: Object = ["mimeType":"video/mp4; codecs=\"avc1.42001E, mp4a.40.2\"",
                             "height":360,"url":url]
        func choose(_ entries: [Object], sabr: Bool = true, status: String = "OK", id: String = "fixture") throws -> PlaybackSource {
            var obj = base
            var streams = sabr ? (base["streamingData"] as! Object) : [:]
            streams["formats"] = entries
            obj["streamingData"] = streams
            obj["videoDetails"] = ["videoId":id,"lengthSeconds":"15"]
            obj["playabilityStatus"] = ["status":status]
            if !sabr { obj.removeValue(forKey:"playerConfig") }
            let json = try JSONSerialization.data(withJSONObject:obj)
            let html = "var ytInitialPlayerResponse = "+String(decoding:json,as:UTF8.self)+"; \"INNERTUBE_CLIENT_VERSION\":\"test\""
            return try PlaybackSource(videoID:"fixture",html:html)
        }
        guard case let .mp4(selected,height,length) = try choose([muxed],sabr:false) else { preconditionFailure() }
        precondition(selected.absoluteString == url && height == 360 && length == 15)
        var high = muxed
        high["height"] = 720
        guard case .mp4(_,720,_) = try choose([muxed,high]) else { preconditionFailure("missed direct MP4") }
        let excluded: [Object] = [
            ["url":"http://fixture.googlevideo.com/videoplayback"],
            ["url":"https://fixture.googlevideo.com.evil.invalid/videoplayback"],
            ["url":"https://fixture.googlevideo.com/other"],
            ["mimeType":"video/mp4; codecs=\"avc1.42001E\""],
            ["mimeType":"audio/mp4; codecs=\"mp4a.40.2\""],
            ["mimeType":"video/webm; codecs=\"vp9, opus\""],
            ["height":1080],["drmFamilies":["fixture"]],["licenseInfos":["fixture"]],
            ["signatureCipher":"fixture"],["cipher":"fixture"],["url":""]
        ]
        for fields in excluded {
            let entry = muxed.merging(fields) { _,replacement in replacement }
            guard case .sabr = try choose([entry]) else { preconditionFailure("invalid MP4 selected") }
        }
        do { _ = try choose([muxed],status:"LOGIN_REQUIRED"); preconditionFailure() } catch is StreamError {}
        do { _ = try choose([muxed],id:"other"); preconditionFailure() } catch is StreamError {}
        print("Direct MP4 and SABR selection checks passed")
    }
    static func checkMP4Header() throws {
        let url = URL(string:"https://example.googlevideo.com/videoplayback?private=secret")!
        let req = MP4Header.request(url)
        precondition(req.url == url && req.httpMethod == "GET" && !req.httpShouldHandleCookies)
        precondition(req.value(forHTTPHeaderField:"Range") == "bytes=0-15")
        func response(_ code: Int, _ mime: String, _ range: String) -> HTTPURLResponse {
            HTTPURLResponse(url:url,statusCode:code,httpVersion:"HTTP/1.1",headerFields:[
                "Content-Type":mime, "Content-Range":range
            ])!
        }
        let good = response(206,"application/octet-stream","bytes 0-15/8000")
        let status = try MP4Header.status(good)
        let ok = try MP4Header.status(response(200,"video/mp4",""))
        precondition(status == 206 && ok == 200)
        let prefix: [UInt8] = [0,0,0,24] + Array("ftypisom".utf8) + [0,0,0,0]
        try MP4Header.validate(prefix,status:status)
        for bad in [response(403,"video/mp4",""),response(302,"video/mp4",""),
                    response(200,"text/html",""),response(206,"video/mp4","bytes 1-16/500"),
                    response(206,"video/mp4","bytes 0-15/10")] {
            do { _ = try MP4Header.status(bad); preconditionFailure("invalid response") }
            catch let error as StreamError { precondition(!error.description.contains("secret")) }
        }
        for bad in [Array(prefix.prefix(8)),[UInt8](repeating:0,count:16),[0,0,0,7]+Array(prefix.dropFirst(4))] {
            do { try MP4Header.validate(bad,status:200); preconditionFailure("invalid MP4 prefix") }
            catch is StreamError {}
        }
        print("Direct MP4 range and ftyp checks passed")
    }

    // Structural boxes only. No encoded audio or video is required to test
    // interleaved UMP assembly, fragment timing and HLS publication.
    static func checkDelivery(_ session: SabrSession) throws {
        let delivery = Delivery(session)
        func word(_ value: Int) -> Data {
            var n = UInt32(value).bigEndian
            return withUnsafeBytes(of:&n) { Data($0) }
        }
        func box(_ kind: String, _ bytes: Data = Data()) -> Data {
            word(bytes.count+8) + Data(kind.utf8) + bytes
        }
        func initialization(_ codec: String) -> Data {
            let tk = box("tkhd",Data(count:12)+word(1)+Data(count:8))
            let md = box("mdhd",Data(count:12)+word(1000)+Data(count:8))
            let stsd = box("stsd",word(0)+word(1)+box(codec))
            let media = box("mdia",md+box("minf",box("stbl",stsd)))
            return box("ftyp",Data("isom".utf8)+word(0))+box("moov",box("mvex")+box("trak",tk+media))
        }
        func fragment(_ time: Int) -> Data {
            let tfhd = box("tfhd",word(0)+word(1))
            let tfdt = box("tfdt",word(0)+word(time))
            let trun = box("trun",word(0)+word(1))
            return box("moof",box("traf",tfhd+tfdt+trun))+box("mdat",word(0))
        }
        func part(_ type: UInt8, _ data: Data) -> Data {
            precondition(data.count < 128)
            return Data([type,UInt8(data.count)])+data
        }
        func pair(_ number: Int) throws {
            var wire = Data()
            for id in [1,2] {
                let video = id == 1
                let payload = number == 0 ? initialization(video ? "avc1" : "mp4a") : fragment((number-1)*2500)
                var h = Proto.field(1,id)+Proto.field(2,session.videoID)+Proto.field(3,video ? 134 : 140)
                h += Proto.field(8,number == 0 ? 1 : 0)+Proto.field(9,number)+Proto.field(14,payload.count)
                if number > 0 { h += Proto.field(11,(number-1)*2500)+Proto.field(12,2500) }
                wire += part(20,h)
                for start in stride(from:0,to:payload.count,by:56) {
                    let piece = payload.subdata(in:start..<min(start+56,payload.count))
                    wire += part(21,Data([UInt8(id)])+piece)
                }
            }
            wire += part(22,Data([2]))+part(22,Data([1]))
            var reader = UMPReader()
            for start in stride(from:0,to:wire.count,by:7) {
                try reader.feed(wire.subdata(in:start..<min(start+7,wire.count)),part:delivery.consume)
            }
            try reader.finish()
        }
        _ = try delivery.request(position:0)
        try pair(0)
        precondition(!delivery.ready && delivery.files().isEmpty)
        try pair(1)
        try delivery.finishResponse()
        precondition(delivery.ready && !delivery.finished)
        let (_,body) = try delivery.request(position:1)
        let request = try Proto(body)
        precondition(request.blobs[2] != nil && request.blobs[3] != nil)
        try pair(2)
        try delivery.finishResponse()
        precondition(delivery.finished && delivery.frontier == 5)
        let files = delivery.files()
        precondition(files["master.m3u8"] != nil)
        for track in ["a","v"] {
            let playlist = String(decoding:files[track+".m3u8"]!,as:UTF8.self)
            precondition(playlist.contains("#EXT-X-ENDLIST") && files[track+".mp4"] != nil)
            for n in 1...2 {
                let path = "\(track)-\(n).m4s"
                precondition(playlist.contains(path) && files[path] == fragment((n-1)*2500))
            }
        }
        print("Two SABR responses, UMP track assembly and HLS playlists passed")
    }
    static func main() async throws {
        try checkMP4Header()
        checkMediaResponse()
        try await checkRedirects()
        let payload = Data(repeating:42,count:18000)
        // UMP integers have prefix lengths; protobuf integers do not.
        let wire = Data([20,1,3,21,0xd0,50,2])+payload+Data([22,1,3])
        for size in [1,2,5,13,64,1024,wire.count] {
            var reader = UMPReader(), parts = [Int]()
            for p in stride(from:0,to:wire.count,by:size) {
                try reader.feed(wire.subdata(in:p..<min(wire.count,p+size))) { k,data in
                    if k == 21 { precondition(data == payload) }
                    parts.append(k)
                }
            }
            try reader.finish()
            precondition(parts == [20,21,22])
        }
        for cut in [0,4,5,6,7,wire.count-1] {
            var reader = UMPReader()
            try reader.feed(Data(wire.prefix(cut))) { _,_ in }
            do { try reader.finish(); preconditionFailure("accepted truncated UMP") } catch is StreamError {}
        }
        let format: [String:Any] = ["itag":134,"mimeType":"video/mp4; codecs=\"avc1.4d401e\"",
            "height":360,"lastModified":"123456","initRange":["start":"0"],"approxDurationMs":"5000"]
        var audio = format
        audio["itag"] = 140
        audio["mimeType"] = "audio/mp4; codecs=\"mp4a.40.2\""
        let object: [String:Any] = [
            "playabilityStatus":["status":"OK"], "videoDetails":["videoId":"fixture"],
            "streamingData":["serverAbrStreamingUrl":"https://example.googlevideo.com/videoplayback?sabr=1",
                             "adaptiveFormats":[audio,format]] as [String:Any],
            "playerConfig":["mediaCommonConfig":["mediaUstreamerRequestConfig":["videoPlaybackUstreamerConfig":"AQI"]]]
        ]
        let json = try JSONSerialization.data(withJSONObject:object)
        let html = "var ytInitialPlayerResponse = "+String(decoding:json,as:UTF8.self)+"; \"INNERTUBE_CLIENT_VERSION\":\"test\""
        try checkMP4(object)
        guard case let .sabr(session) = try PlaybackSource(videoID:"fixture",html:html) else { preconditionFailure() }
        try checkDelivery(session)
        let delivery = Delivery(session)
        let cookie = Data([1,2,3])
        try delivery.consume(35,Proto.field(7,cookie))
        let (url,body) = try delivery.request(position:0)
        let request = try Proto(body)
        let context = try Proto(request.blobs[19]!)
        precondition(context.blobs[3] == cookie && url.query?.hasSuffix("rn=0") == true)
        precondition(delivery.requestNumber == 1)
        let (next,_) = try delivery.request(position:0)
        precondition(delivery.requestNumber == 2 && next.query?.hasSuffix("rn=1") == true)
        precondition(request.blobs[16] == session.audio.id && request.blobs[17] == session.video.id)
        for type in [12,58,44,46] {
            do { try delivery.consume(type,Proto.field(1,3)); preconditionFailure("ignored denial") } catch is StreamError {}
        }
        let header = Proto.field(1,1)+Proto.field(2,"fixture")+Proto.field(3,134)
        try delivery.consume(20,header)
        do { try delivery.finishResponse(); preconditionFailure("missing end accepted") } catch is StreamError {}
        try delivery.consume(21,Data([1,2,3]))
        do { try delivery.consume(22,Data([1])); preconditionFailure("invalid fragment") } catch is StreamError {}
        print("SABR checks passed: fragmented UMP, truncation, formats, policy and denial")
    }
}
