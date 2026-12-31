import Foundation
#if canImport(AVFoundation)
import AVFoundation
#endif

@main
struct PilotChecks {
    static func main() async throws {
        try checkIndex()
#if canImport(AVFoundation)
        try await checkPlayback()
#endif
        print("Pilot checks passed")
    }

    static func sidx(version: UInt32 = 0, first: UInt64 = 7, scale: UInt32 = 1000,
                     bytes: UInt32 = 120, ticks: UInt32 = 1750, extra: [UInt32] = []) -> Data {
        var data = Data()
        func word(_ value: UInt32) {
            withUnsafeBytes(of:value.bigEndian) { data.append(contentsOf:$0) }
        }
        word((version == 0 ? 56 : 64) + UInt32(extra.count)*12)
        word(0x73696478)
        word(version << 24)
        word(1)
        word(scale)
        if version == 1 { word(1) }
        word(90)
        if version == 1 { word(UInt32(first >> 32)) }
        word(UInt32(truncatingIfNeeded:first))
        word(2 + UInt32(extra.count))
        word(bytes); word(ticks); word(0x90000000)
        word(80); word(2250); word(0x90000000)
        for duration in extra { word(100); word(duration); word(0x90000000) }
        return data
    }

    static let v = AdaptiveTrack(url:URL(string:"https://a.googlevideo.com/videoplayback?itag=136")!,
        initRange:0...199,indexRange:200...255,codec:"avc1.42001E",duration:4)
    static let a = AdaptiveTrack(url:URL(string:"https://a.googlevideo.com/videoplayback?itag=140")!,
        initRange:2...99,indexRange:100...163,codec:"mp4a.40.2",duration:4)

    static func checkIndex() throws {
        let video = try HLSIndex(v,data:sidx(),size:500)
        let audio = try HLSIndex(a,data:sidx(version:1,first:0),size:500)
        let master = HLSIndex.master(video:video,audio:audio)
        precondition(master.hasPrefix("#EXTM3U\n#EXT-X-VERSION:7\n"))
        precondition(master.components(separatedBy:"#EXT-X-STREAM-INF:").count == 2)
        precondition(master.contains("#EXT-X-MEDIA:TYPE=AUDIO,DEFAULT=YES,AUTOSELECT=YES,GROUP-ID=\"audio\""))
        precondition(master.contains("URI=\"audio.m3u8\""))
        precondition(master.contains("BANDWIDTH=1098,CODECS=\"avc1.42001E,mp4a.40.2\",AUDIO=\"audio\"\nvideo.m3u8\n"))
        precondition(!master.contains("googlevideo"))
        let playlist = video.playlist(.video)
        precondition(playlist.contains("#EXT-X-VERSION:7\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:4"))
        precondition(playlist.contains("#EXT-X-MAP:URI=\"media/video\",BYTERANGE=\"200@0\""))
        precondition(playlist.hasSuffix("#EXTINF:4.0000000000,\n#EXT-X-BYTERANGE:200@263\nmedia/video\n#EXT-X-ENDLIST\n"))
        precondition(audio.playlist(.audio).contains("URI=\"media/audio\",BYTERANGE=\"98@2\""))
        precondition(audio.segments.map(\.offset) == [164] && audio.segments[0].length == 200)
        // Two short runs, a standalone fragment and a final tail. All bytes
        // and ticks must survive grouping, including the sidx-relative offset.
        let data = sidx(extra:[4000,5000,5000,6000,4000,4000,250])
        let track = AdaptiveTrack(url:v.url,initRange:v.initRange,indexRange:200...339,
                                  codec:v.codec,duration:32.25)
        let grouped = try HLSIndex(track,data:data,size:1247)
        precondition(grouped.segments.map(\.duration) == [8,10,6,8.25])
        precondition(grouped.segments.map(\.length) == [300,200,100,300])
        precondition(grouped.segments.map(\.offset) == [347,647,847,947])
        precondition(grouped.targetDuration == 10)
        precondition(grouped.playlist(.video).contains("#EXTINF:10.0000000000,\n#EXT-X-BYTERANGE:200@647"))
        let capped = try HLSIndex(track,data:sidx(extra:[3500,5000,5000,6250,3500,4000,4500]),size:1247)
        precondition(capped.segments.map(\.duration) == [7.5,10,6.25,12])
        let large = try HLSIndex(a,data:sidx(version:1,first:1 << 32),size:5_000_000_000)
        precondition(large.segments[0].offset == 4_294_967_460)
        for invalid in [sidx(scale:0),sidx(bytes:0),sidx(ticks:0),sidx(bytes:0x80000010),
                        sidx(first:999),sidx(version:2),Data(sidx().dropLast())] {
            precondition((try? HLSIndex(v,data:invalid,size:500)) == nil)
        }
        precondition((try? HLSIndex(a,data:sidx(version:1,first:UInt64.max),size:500)) == nil)
        precondition(HLSIndex.range("bytes=263-382",size:500) == 263...382)
        precondition(HLSIndex.range("bytes=498-",size:500) == 498...499)
        precondition(HLSIndex.range("bytes=-2",size:500) == 498...499)
        precondition(HLSIndex.range("bytes=499-900",size:500) == 499...499)
        for field in ["bytes=500-","bytes=-0","bytes=1-0","bytes=1-2,4-6","bytes=+4-","items=0-3"] {
            precondition(HLSIndex.range(field,size:500) == nil)
        }
    }

#if canImport(AVFoundation)
    static func checkPlayback() async throws {
        let hls = "https://manifest.googlevideo.com/api/manifest/hls_playlist/test.m3u8"
        let video = "https://a.googlevideo.com/videoplayback?itag=136"
        let audio = "https://a.googlevideo.com/videoplayback?itag=140"
        precondition(PilotPlayback.validated(hls,manifest:true) != nil)
        precondition(PilotPlayback.validated(hls,manifest:false) == nil)
        let picture = StreamSource.progressive(url:PilotPlayback.validated(video,manifest:false)!,headers:[:])
        let sound = StreamSource.progressive(url:PilotPlayback.validated(audio,manifest:false)!,headers:[:])
        precondition(PilotPlayback.Tracks(video:picture,audio:sound,quality:720)?.stage == "SEPARATE_TRACKS")
        precondition(PilotPlayback.Tracks(video:picture,audio:nil,quality:720)?.stage == "MUXED_MP4")
        for url in ["http://a.googlevideo.com/videoplayback?x", "https://a.googlevideo.com.invalid/videoplayback?x",
                    "https://u@a.googlevideo.com/videoplayback?x", video + "#x"] {
            precondition(PilotPlayback.validated(url,manifest:false) == nil)
        }
        let cdn = "https://cdn.example/media.mp4"
        precondition(PilotPlayback.validated(cdn,manifest:false) == nil)
        precondition(PilotPlayback.validated(cdn,manifest:false,cdnHost:"other.example") == nil)
        let target = PilotPlayback.validated(cdn,manifest:false,cdnHost:"cdn.example")!
        let headers = ["Referer":"https://example.org/","Cookie":"demo=value","User-Agent":"Fixture"]
        let playlist = StreamSource.hls(url:URL(string:hls)!,headers:headers)
        let file = StreamSource.progressive(url:target,headers:headers)
        let key = "AVURLAssetHTTPHeaderFieldsKey"
        for source in [playlist,file] {
            let config = try PilotPlayback.configuration(source)
            precondition((config.options[key] as? [String:String]) == headers)
            let asset = try PilotPlayback.asset(source)
            precondition(asset.url == config.url)
        }
        let plain = try PilotPlayback.configuration(sound,audio:true)
        precondition(plain.options[key] == nil)
        precondition(playlist != .hls(url:URL(string:hls)!,headers:[:]))
        precondition(PilotPlayback.Tracks(video:picture,audio:playlist,quality:720) == nil)
        for invalid in [["Cookie":"x\r\nInjected: y"],["Cookie":"x","cookie":"y"],["Bad Header":"x"]] {
            let rejected = try? PilotPlayback.configuration(.progressive(url:target,headers:invalid))
            precondition(rejected == nil)
        }
        let source = StreamSource.splitAdaptive(video:v,audio:a,headers:headers)
        func alternate(_ track:AdaptiveTrack) -> AdaptiveTrack {
            AdaptiveTrack(url:track.url.appendingPathComponent("alternate"),initRange:track.initRange,
                indexRange:track.indexRange,codec:track.codec,duration:track.duration)
        }
        let hd = alternate(v), dub = alternate(a)
        var selection = PilotPlayback.Selection(source:source,videos:["720p":v,"1080p":hd],
            audios:["English":a,"French":dub])!
        precondition(!selection.choose("QUALITY","2160p") && !selection.choose("AUDIO_TRACK","Other"))
        precondition(selection.choose("QUALITY","720p") && selection.source == source)
        precondition(selection.choose("QUALITY","1080p") && selection.choose("AUDIO_TRACK","French"))
        precondition(selection.source == .splitAdaptive(video:hd,audio:dub,headers:headers))
        precondition(selection.choose("QUALITY","Авто"))
        precondition(selection.source == .splitAdaptive(video:v,audio:dub,headers:headers))
        var request = URLRequest(url:v.url)
        request.allHTTPHeaderFields = headers
        request.setValue("bytes=263-382",forHTTPHeaderField:"Range")
        let policy = HLSRedirect(request)
        let next = policy.redirected(to:URL(string:"https://b.googlevideo.com/videoplayback?x")!)
        precondition(next?.value(forHTTPHeaderField:"Range") == "bytes=263-382")
        precondition(next?.value(forHTTPHeaderField:"Cookie") == nil)
        precondition(next?.value(forHTTPHeaderField:"User-Agent") == "Fixture")
        precondition(policy.redirected(to:target) == nil)
        precondition(policy.redirected(to:URL(string:"http://a.googlevideo.com/videoplayback?x")!) == nil)
        try await checkServer(source)
        for code in [401,403,429,451] { precondition(!PilotPlayback.maySwitch(status:code,error:nil)) }
        precondition(!PilotPlayback.maySwitch(status:0,error:URLError(.cancelled) as NSError))
        precondition(!PilotPlayback.maySwitch(status:0,error:NSError(domain:AVFoundationErrorDomain,
            code:AVError.Code.contentIsProtected.rawValue)))
        precondition(PilotPlayback.maySwitch(status:503,error:nil))
    }

    static func checkServer(_ source:StreamSource) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Fixture.self]
        let lifecycle = SessionLifecycle()
        var owner: LocalHLSBridge? = LocalHLSBridge(configuration:config,sessionDelegate:lifecycle)
        weak var released = owner
        try await exercise(owner!,source:source)
        try await lifecycle.log.expect("invalidated","session")
        precondition(lifecycle.log.count("invalidated","session") == 1)
        owner = nil
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        while released != nil && ProcessInfo.processInfo.systemUptime < deadline {
            try await Task.sleep(nanoseconds:10_000_000)
        }
        precondition(released == nil,"Bridge retained by a client or a listener")
        let stopped = LocalHLSBridge(configuration:config)
        await stopped.close()
        let rejected = try? await stopped.open(video:v,audio:a,headers:[:])
        precondition(rejected == nil)
    }

    private static func exercise(_ bridge:LocalHLSBridge, source:StreamSource) async throws {
        guard case let .splitAdaptive(videoTrack,audioTrack,headers) = source else { preconditionFailure() }
        let opened = try await bridge.open(video:videoTrack,audio:audioTrack,headers:headers)
        let asset = try await PilotPlayback.localAsset(source,bridge:bridge,mode:.full)
        let url = asset.url
        precondition(url == opened && url.lastPathComponent == "master.m3u8")
        precondition(url.host == "127.0.0.1" && url.port != nil && url.path.hasPrefix("/stream/"))
        let options = try PilotPlayback.configuration(source,local:url)
        precondition(options.options["AVURLAssetHTTPHeaderFieldsKey"] == nil)
        let client = URLSession(configuration:.ephemeral)
        defer { client.invalidateAndCancel() }
        func read(_ path:String, _ status:Int, head:Bool = false, range:String? = nil) async throws -> Data {
            var request = URLRequest(url:URL(string:path,relativeTo:url)!.absoluteURL,timeoutInterval:4)
            request.httpMethod = head ? "HEAD" : "GET"
            request.setValue(range,forHTTPHeaderField:"Range")
            let (data,response) = try await client.data(for:request)
            let http = response as! HTTPURLResponse
            precondition(http.statusCode == status)
            if head {
                let length = http.value(forHTTPHeaderField:"Content-Length").flatMap(Int.init)
                precondition(data.isEmpty && (length ?? 0) > 0)
            }
            if status == 206, let range {
                precondition(http.value(forHTTPHeaderField:"Content-Range") == "bytes \(range.dropFirst(6))/\(Fixture.size)")
            }
            return data
        }
        let master = try await read("master.m3u8",200)
        precondition(String(decoding:master,as:UTF8.self).contains("video.m3u8"))
        let video = try await read("video.m3u8",200)
        precondition(String(decoding:video,as:UTF8.self).contains("#EXT-X-BYTERANGE:200@263"))
        _ = try await read("audio.m3u8",200,head:true)
        _ = try await read("media/audio",200,head:true)
        _ = try await read("/stream/stale/master.m3u8",404)
        _ = try await read("media/video",416,range:"bytes=\(Fixture.size)-")
        let segment = try await read("media/video",206,range:"bytes=263-462")
        precondition(segment == Data(repeating:7,count:200))
        let burst = try await read("media/video",206,range:"bytes=263-300262")
        precondition(burst == Fixture.burst)
        let sound = try await read("media/audio",206,range:"bytes=2-99")
        precondition(sound == Data(repeating:8,count:98))
        _ = try await read("media/video",403,range:"bytes=383-462")

        func pending(_ range:String) async throws -> URLSessionDataTask {
            var request = URLRequest(url:URL(string:"media/video",relativeTo:url)!.absoluteURL,timeoutInterval:10)
            request.setValue(range,forHTTPHeaderField:"Range")
            let task = client.dataTask(with:request) { _,_,_ in }
            task.resume()
            try await Fixture.log.expect("start",range)
            return task
        }
        // Seek abandons a socket before the upstream has even produced headers.
        let abandoned = try await pending("bytes=263-382")
        abandoned.cancel()
        try await Fixture.log.expect("stop","bytes=263-382")
        let playing = try await pending("bytes=263-400")
        for pip in [true,false] {
            let mode = LocalHLSBridge.Mode(background:true,pip:false)
            let only = try await PilotPlayback.localAsset(source,bridge:bridge,mode:mode)
            precondition(only.url.lastPathComponent == "audio.m3u8" && only.url.port == url.port)
            precondition((try? PilotPlayback.configuration(source,local:only.url)) == nil)
            if pip {
                try await Fixture.log.expect("stop","bytes=263-400")
                playing.cancel()
            }
            let audioList = try await read(only.url.lastPathComponent,200)
            let text = String(decoding:audioList,as:UTF8.self)
            precondition(text.contains("media/audio") && !text.contains("video"))
            let before = Fixture.log.count("start","bytes=263-462")
            _ = try await read("media/video",410,range:"bytes=263-462")
            precondition(Fixture.log.count("start","bytes=263-462") == before)
            let audible = try await read("media/audio",206,range:"bytes=164-363")
            precondition(audible == Data(repeating:8,count:200))

            // Both PiP while backgrounded and foreground without PiP restore video.
            let restored = try await PilotPlayback.localAsset(source,bridge:bridge,
                mode:LocalHLSBridge.Mode(background:pip,pip:pip))
            precondition(restored.url == opened)
            let resumed = try await read("media/video",206,range:"bytes=263-462")
            precondition(resumed == segment && Fixture.log.count("start","bytes=263-462") == before+1)
        }
        precondition(Fixture.log.count("start","bytes=200-255") == 1)
        precondition(Fixture.log.count("start","bytes=100-163") == 1)
        let outstanding = try await pending("bytes=263-450")
        await bridge.close()
        await bridge.close()
        try await Fixture.log.expect("stop","bytes=263-450")
        outstanding.cancel()
        let stale = try? await read("master.m3u8",200)
        precondition(stale == nil)
        let rejected = try? await bridge.playlist(for:.full)
        precondition(rejected == nil)
    }

    private final class SessionLifecycle: NSObject, URLSessionDelegate {
        let log = RangeLog()
        func urlSession(_ session:URLSession, didBecomeInvalidWithError error:Error?) {
            log.record("invalidated","session")
        }
    }

    private final class RangeLog: @unchecked Sendable {
        private let lock = NSLock()
        private var counts = [String:Int]()
        func record(_ event:String, _ range:String) {
            lock.lock()
            defer { lock.unlock() }
            counts[event+range,default:0] += 1
        }
        func count(_ event:String, _ range:String) -> Int {
            lock.lock()
            defer { lock.unlock() }
            return counts[event+range,default:0]
        }
        func expect(_ event:String, _ range:String) async throws {
            let deadline = ProcessInfo.processInfo.systemUptime + 3
            while count(event,range) == 0 {
                precondition(ProcessInfo.processInfo.systemUptime < deadline,"Missing \(event) \(range)")
                try await Task.sleep(nanoseconds:10_000_000)
            }
        }
    }

    private final class Fixture: URLProtocol {
        static let log = RangeLog()
        static let size = 400_000
        static let burst = Data(repeating:1,count:131072) + Data(repeating:2,count:131072) + Data(repeating:3,count:37856)
        override class func canInit(with request:URLRequest) -> Bool { true }
        override class func canonicalRequest(for request:URLRequest) -> URLRequest { request }
        override func stopLoading() {
            Self.log.record("stop",request.value(forHTTPHeaderField:"Range")!)
        }
        override func startLoading() {
            let url = request.url!
            let range = request.value(forHTTPHeaderField:"Range")!
            Self.log.record("start",range)
            precondition(request.value(forHTTPHeaderField:"User-Agent") == "Fixture")
            precondition(request.value(forHTTPHeaderField:"Cookie") == "demo=value")
            let data:Data
            var status = 206
            switch (url,range) {
            case (v.url,"bytes=200-255"): data = sidx()
            case (a.url,"bytes=100-163"): data = sidx(version:1,first:0)
            case (v.url,"bytes=263-462"): data = Data(repeating:7,count:200)
            case (v.url,"bytes=263-300262"): data = Self.burst
            case (v.url,"bytes=263-382"),(v.url,"bytes=263-400"),(v.url,"bytes=263-450"): return
            case (a.url,"bytes=2-99"): data = Data(repeating:8,count:98)
            case (a.url,"bytes=164-363"): data = Data(repeating:8,count:200)
            case (v.url,"bytes=383-462"): status = 403; data = Data()
            default: preconditionFailure("Unexpected upstream request")
            }
            let response = HTTPURLResponse(url:url,statusCode:status,httpVersion:"HTTP/1.1",
                headerFields:["Content-Range":"bytes \(range.dropFirst(6))/\(Self.size)","Content-Length":"\(data.count)"])!
            client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
            for offset in stride(from:0,to:data.count,by:16384) {
                client?.urlProtocol(self,didLoad:data.subdata(in:offset..<min(data.count,offset+16384)))
            }
            client?.urlProtocolDidFinishLoading(self)
        }
    }
#endif
}
