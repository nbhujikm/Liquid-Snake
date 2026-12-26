import AVFoundation
import Foundation

enum PilotPlayback {
    struct Tracks: Sendable {
        let video: URL
        let audio: URL?
        let quality: Int32

        init?(video: String?, audio: String?, quality: Int32) {
            guard let url = PilotPlayback.validated(video, manifest:false), (1...1080).contains(quality) else { return nil }
            self.video = url
            self.quality = quality
            self.audio = PilotPlayback.validated(audio,manifest:false)
            if audio != nil && self.audio == nil { return nil }
        }
        var stage: String { audio == nil ? "MUXED_MP4" : "SEPARATE_TRACKS" }
    }

    static func validated(_ text:String?, manifest:Bool) -> URL? {
        guard let text, let url = URL(string:text), url.absoluteString == text,
              url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil, url.fragment == nil, let host = url.host?.lowercased() else { return nil }
        if manifest {
            guard host == "manifest.googlevideo.com", url.path.hasPrefix("/api/manifest/hls") else { return nil }
        } else {
            guard host.hasSuffix(".googlevideo.com"), url.path == "/videoplayback", url.query != nil else { return nil }
        }
        return url
    }

    static func maySwitch(status: Int, error: NSError?) -> Bool {
        if status != 0 && status != 404 && status != 408 && !(500...599).contains(status) { return false }
        if let error {
            if error.domain == NSURLErrorDomain && [NSURLErrorCancelled,NSURLErrorUserAuthenticationRequired,
                NSURLErrorNotConnectedToInternet,NSURLErrorNoPermissionsToReadFile].contains(error.code) { return false }
            if error.domain == AVFoundationErrorDomain && [AVError.Code.contentIsProtected.rawValue,
                AVError.Code.contentIsNotAuthorized.rawValue].contains(error.code) { return false }
        }
        return true
    }

    static func asset(_ url: URL, mime: String) -> AVURLAsset {
        var options: [String:Any] = [AVURLAssetHTTPCookiesKey:[HTTPCookie]()]
        if #available(iOS 17.0, macOS 14.0, *) { options[AVURLAssetOverrideMIMETypeKey] = mime }
        return AVURLAsset(url:url,options:options)
    }

    // AVFoundation retrieves the public files on demand. Both media tracks
    // belong to a single composition and advance with the same player clock.
    static func prepare(_ tracks: Tracks) async throws -> AVAsset {
        try Task.checkCancellation()
        let video = asset(tracks.video,mime:"video/mp4")
        guard let audioURL = tracks.audio else { return video }
        let audio = asset(audioURL,mime:"audio/mp4")
        return try await withTaskCancellationHandler(operation:{
            async let pictures = video.loadTracks(withMediaType:.video)
            async let sound = audio.loadTracks(withMediaType:.audio)
            let (v,a) = try await (pictures,sound)
            try Task.checkCancellation()
            guard let picture = v.first, let voice = a.first else { throw URLError(.cannotDecodeContentData) }
            let videoRange = try await picture.load(.timeRange)
            let audioRange = try await voice.load(.timeRange)
            let transform = try await picture.load(.preferredTransform)
            try Task.checkCancellation()
            let common = videoRange.intersection(audioRange)
            guard common.duration.isNumeric, common.duration.seconds > 0 else { throw URLError(.cannotDecodeContentData) }
            let composition = AVMutableComposition()
            guard let outVideo = composition.addMutableTrack(withMediaType:.video,preferredTrackID:kCMPersistentTrackID_Invalid),
                  let outAudio = composition.addMutableTrack(withMediaType:.audio,preferredTrackID:kCMPersistentTrackID_Invalid)
            else { throw URLError(.cannotCreateFile) }
            try outVideo.insertTimeRange(common,of:picture,at:.zero)
            outVideo.preferredTransform = transform
            try outAudio.insertTimeRange(common,of:voice,at:.zero)
            try Task.checkCancellation()
            return composition
        },onCancel:{
            video.cancelLoading()
            audio.cancelLoading()
        })
    }
}
