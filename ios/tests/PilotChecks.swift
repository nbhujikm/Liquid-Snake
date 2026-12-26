import Foundation
import AVFoundation

@main
struct PilotChecks {
    static func main() {
        let hls = "https://manifest.googlevideo.com/api/manifest/hls_playlist/test.m3u8"
        let video = "https://a.googlevideo.com/videoplayback?itag=136"
        let audio = "https://a.googlevideo.com/videoplayback?itag=140"
        precondition(PilotPlayback.validated(hls,manifest:true) != nil)
        precondition(PilotPlayback.validated(hls,manifest:false) == nil)
        precondition(PilotPlayback.Tracks(video:video,audio:audio,quality:720)?.stage == "SEPARATE_TRACKS")
        precondition(PilotPlayback.Tracks(video:video,audio:nil,quality:720)?.stage == "MUXED_MP4")
        for url in ["http://a.googlevideo.com/videoplayback?x", "https://a.googlevideo.com.invalid/videoplayback?x",
                    "https://u@a.googlevideo.com/videoplayback?x", video + "#x"] {
            precondition(PilotPlayback.Tracks(video:video,audio:url,quality:720) == nil)
        }
        for code in [401,403,429,451] { precondition(!PilotPlayback.maySwitch(status:code,error:nil)) }
        precondition(!PilotPlayback.maySwitch(status:0,error:URLError(.cancelled) as NSError))
        precondition(!PilotPlayback.maySwitch(status:0,error:NSError(domain:AVFoundationErrorDomain,
            code:AVError.Code.contentIsProtected.rawValue)))
        precondition(PilotPlayback.maySwitch(status:503,error:nil))
        print("Pilot playback policy passed")
    }
}
