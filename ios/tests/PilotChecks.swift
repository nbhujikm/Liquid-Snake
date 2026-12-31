import Foundation
import AVFoundation

@main
struct PilotChecks {
    static func main() throws {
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
        let v = AdaptiveTrack(url:URL(string:video)!,initRange:0...199,indexRange:200...799,codec:"avc1.42001E",duration:4)
        let a = AdaptiveTrack(url:URL(string:audio)!,initRange:0...99,indexRange:100...399,codec:"mp4a.40.2",duration:4)
        do {
            _ = try PilotPlayback.asset(.splitAdaptive(video:v,audio:a,headers:headers))
            preconditionFailure("Range-based playback must fail before sending a request")
        } catch PilotPlayback.CompatibilityError.splitAdaptive {}
        for code in [401,403,429,451] { precondition(!PilotPlayback.maySwitch(status:code,error:nil)) }
        precondition(!PilotPlayback.maySwitch(status:0,error:URLError(.cancelled) as NSError))
        precondition(!PilotPlayback.maySwitch(status:0,error:NSError(domain:AVFoundationErrorDomain,
            code:AVError.Code.contentIsProtected.rawValue)))
        precondition(PilotPlayback.maySwitch(status:503,error:nil))
        print("Pilot playback policy passed")
    }
}
