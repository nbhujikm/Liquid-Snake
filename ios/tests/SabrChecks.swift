import Foundation

@main
struct SabrChecks {
    static func main() throws {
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
        let session = try SabrSession(videoID:"fixture",html:html)
        let delivery = Delivery(session)
        let cookie = Data([1,2,3])
        try delivery.consume(35,Proto.field(7,cookie))
        let (url,body) = try delivery.request(position:0)
        let request = try Proto(body)
        let context = try Proto(request.blobs[19]!)
        precondition(context.blobs[3] == cookie && url.query?.hasSuffix("rn=0") == true)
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
