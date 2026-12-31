import AVFoundation
import Foundation

enum StreamSource: Equatable, Sendable {
    case hls(url: URL, headers: [String:String])
    case progressive(url: URL, headers: [String:String])
    case splitAdaptive(video: AdaptiveTrack, audio: AdaptiveTrack, headers: [String:String])
}

enum PilotPlayback {
    struct Selection {
        let videos: [String:AdaptiveTrack]
        let audios: [String:AdaptiveTrack]
        let headers: [String:String]
        let initialAudio: String
        private(set) var quality = "Авто"
        private(set) var audio: String

        init?(source: StreamSource, videos: [String:AdaptiveTrack], audios: [String:AdaptiveTrack]) {
            guard case let .splitAdaptive(video,sound,fields) = source else { return nil }
            var pictures = videos, voices = audios
            pictures["Авто"] = video
            let name = voices.first { $0.value == sound }?.key ?? "Audio"
            voices[name] = sound
            self.videos = pictures
            self.audios = voices
            headers = fields
            initialAudio = name
            audio = name
        }

        var source: StreamSource {
            // Both keys are checked against these immutable tables by choose().
            .splitAdaptive(video:videos[quality]!,audio:audios[audio]!,headers:headers)
        }
        mutating func choose(_ option: String, _ value: String) -> Bool {
            switch option {
            case "QUALITY" where videos[value] != nil: quality = value
            case "AUDIO_TRACK" where audios[value] != nil: audio = value
            default: return false
            }
            return true
        }
    }

    // Direct MP4 files can already be composed without a range loader.
    struct Tracks: Sendable {
        let video: StreamSource
        let audio: StreamSource?
        let quality: Int32

        init?(video: StreamSource, audio: StreamSource?, quality: Int32) {
            guard case .progressive = video, (1...1080).contains(quality) else { return nil }
            if let audio { guard case .progressive = audio else { return nil } }
            self.video = video
            self.audio = audio
            self.quality = quality
        }
        var stage: String { audio == nil ? "MUXED_MP4" : "SEPARATE_TRACKS" }
    }

    static func validated(_ text:String?, manifest:Bool, cdnHost:String? = nil) -> URL? {
        guard let text, let url = URL(string:text), url.absoluteString == text,
              url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil, url.fragment == nil, let host = url.host?.lowercased() else { return nil }
        if let cdnHost {
            guard !host.isEmpty, host == cdnHost.lowercased() else { return nil }
        } else if manifest {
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

    static func validateDelivery(_ url: URL, headers: [String:String]) throws {
        guard url.scheme == "https", url.host != nil, url.user == nil, url.password == nil,
              url.port == nil, url.fragment == nil else { throw URLError(.badURL) }
        var names = Set<String>()
        for (key,value) in headers {
            guard key.range(of:"^[A-Za-z0-9-]+$",options:.regularExpression) != nil,
                  key.rangeOfCharacter(from:.controlCharacters) == nil,
                  names.insert(key.lowercased()).inserted,
                  value.rangeOfCharacter(from:.controlCharacters) == nil else { throw URLError(.badURL) }
        }
    }

    static func configuration(_ source:StreamSource, audio:Bool = false, local:URL? = nil,
                              mode:LocalHLSBridge.Mode = .full) throws -> (url:URL,options:[String:Any]) {
        let url:URL, headers:[String:String], mime:String
        switch source {
        case let .hls(target,fields):
            try validateDelivery(target,headers:fields)
            (url,headers,mime) = (target,fields,"application/vnd.apple.mpegurl")
        case let .progressive(target,fields):
            try validateDelivery(target,headers:fields)
            (url,headers,mime) = (target,fields,audio ? "audio/mp4" : "video/mp4")
        case .splitAdaptive:
            guard let local, local.scheme == "http", local.host == LocalHLSBridge.loopbackHost, local.port != nil,
                  local.user == nil, local.password == nil, local.fragment == nil, local.query == nil,
                  local.path.hasPrefix("/stream/"), local.lastPathComponent == mode.rawValue
            else { throw URLError(.badURL) }
            (url,headers,mime) = (local,[:],"application/vnd.apple.mpegurl")
        }
        var options: [String:Any] = [AVURLAssetHTTPCookiesKey:[HTTPCookie]()]
        if !headers.isEmpty { options["AVURLAssetHTTPHeaderFieldsKey"] = headers }
        if #available(iOS 17.0, macOS 14.0, *) { options[AVURLAssetOverrideMIMETypeKey] = mime }
        return (url,options)
    }

    static func asset(_ source: StreamSource, audio: Bool = false) throws -> AVURLAsset {
        let config = try configuration(source,audio:audio)
        return AVURLAsset(url:config.url,options:config.options)
    }

    static func localAsset(_ source: StreamSource, bridge: LocalHLSBridge,
                           mode: LocalHLSBridge.Mode) async throws -> AVURLAsset {
        guard case .splitAdaptive = source else { throw URLError(.badURL) }
        let url = try await bridge.playlist(for:mode)
        let config = try configuration(source,local:url,mode:mode)
        return AVURLAsset(url:config.url,options:config.options)
    }

    // AVFoundation retrieves the public files on demand. Both media tracks
    // belong to a single composition and advance with the same player clock.
    static func prepare(_ tracks: Tracks) async throws -> AVAsset {
        try Task.checkCancellation()
        let video = try asset(tracks.video)
        guard let soundSource = tracks.audio else { return video }
        let audio = try asset(soundSource,audio:true)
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
