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
            return MediaResponse.failure(reply,post:post)?.description
        }
        precondition(result(403,"61") == "POST 1 · HTTP 403 · доступ запрещён · срок не истёк · 0 байт")
        precondition(result(403,"60",post:3) == "POST 3 · HTTP 403 · доступ запрещён · срок истёк · 0 байт")
        precondition(result(403,"unknown") == "POST 1 · HTTP 403 · доступ запрещён · 0 байт")
        precondition(result(503,"61") == "POST 1 · HTTP 503")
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
    static func main() async throws {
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
        for type in [58,44,46] {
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
