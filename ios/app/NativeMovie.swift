import UIKit
import AVFoundation
import AVKit
import os
import LiquidSnakeCore

private extension AppleMediaFile {
    func source(manifest:Bool) -> StreamSource? {
        guard let url = PilotPlayback.validated(self.url,manifest:manifest,cdnHost:cdnHost) else { return nil }
        return manifest ? .hls(url:url,headers:headers) : .progressive(url:url,headers:headers)
    }
}

private extension PilotPlayback.Tracks {
    init?(_ files:AppleMP4) {
        guard let video = files.video.source(manifest:false) else { return nil }
        let audio = files.audio?.source(manifest:false)
        guard files.audio == nil || audio != nil else { return nil }
        self.init(video:video,audio:audio,quality:files.quality)
    }
}

private extension AppleAdaptiveTrack {
    var track:AdaptiveTrack? {
        guard let url = PilotPlayback.validated(self.url,manifest:false,cdnHost:cdnHost),
              startOfInit >= 0, startOfInit <= endOfInit, endOfInit < indexStart, indexStart <= indexEnd,
              duration.isFinite, duration > 0, !codec.isEmpty else { return nil }
        return AdaptiveTrack(url:url,initRange:startOfInit...endOfInit,indexRange:indexStart...indexEnd,
                             codec:codec,duration:duration)
    }
}

private extension AppleSplitAdaptive {
    var selection:PilotPlayback.Selection? {
        guard let video = self.video.track, let audio = self.audio.track else { return nil }
        return PilotPlayback.Selection(source:.splitAdaptive(video:video,audio:audio,headers:headers),
            videos:videos.compactMapValues { $0.track },audios:audios.compactMapValues { $0.track })
    }
}

private final class Picture: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    var video: AVPlayerLayer { layer as! AVPlayerLayer }
}

// Lifecycle and MEDIA callbacks are serialized on the host's main dispatcher.
final class NativeMovie: NSObject, PlaybackSurface, AppleWarmSurface, Mount, AVPictureInPictureControllerDelegate {
    weak var host: AppleHost?
    var lookupPosition: ((String) -> Task<Double?,Never>)?
    var saveCheckpoint: ((PlaybackHistoryEntry) -> Void)?
    private var lookup: Task<Double?,Never>?
    private var resumeTask: Task<Void,Never>?
    private var lastCheckpoint: Double?
    private var historyConfirmed = false
    private var historyCard: AppleCard?
    private var historyStart = false
    private var shortPresentation = false
    private var originalAudio = false
    private var originalLanguage = ""
    private var manualAudio = false
    // Serialize activation and release so an old deactivation can never run
    // after activation of the next clip. Leaving a tab never waits on setActive.
    private let audioQueue = DispatchQueue(label:"LiquidSnake.AudioSession",qos:.userInitiated)
    var aspectChanged: ((CGFloat) -> Void)?
    private weak var parent: UIView?
    private var picture: Picture?
    private var fallback: PilotPlayback.Tracks?
    private var route = ""
    private var switching = false
    private var delivery: Task<Void,Never>?
    private var bridge: LocalHLSBridge?
    private var split: PilotPlayback.Selection?
    private var localMode: LocalHLSBridge.Mode?
    private var pendingMode: LocalHLSBridge.Mode?
    private struct SeekTarget {
        let seconds: Double
        let exact: Bool
        let restoring: Bool
        var fromHistory = false
    }
    private var seekTarget: SeekTarget?

    private var token: Int32?
    private var content = ""
    private var playlistIndex:Int32 = 0
    private var attempt = ""
    private var duration: Double = 0
    private var initialTime: Double = 0
    private var paused = false
    private var firstFrame = false
    private var advanced = false
    private var milestone = 0
    private var waitingForSeek = false
    private var seekID = 0
#if SABR_UI_TEST && targetEnvironment(simulator)
    // Isolated silent fixture. The test drives the shipping seek implementation.
    var seekObserved: ((Bool, Double) -> Void)?
    func bindSeekFixture(_ av:AVPlayer, in container:UIView) {
        token = 1
        paused = true
        player = av
        let view = Picture(frame:container.bounds)
        view.video.player = av
        container.addSubview(view)
        picture = view
    }
    var fixtureReady:Bool { picture?.video.isReadyForDisplay == true }
#endif
    private var frameShown = false
    private var seekTimeout: DispatchWorkItem?
    private let seekLog = Logger(subsystem:"LiquidSnake",category:"seek")
    private var lastState: Int32?
    private var player: AVPlayer?
    private var observations = [NSKeyValueObservation]()
    private var notifications = [NSObjectProtocol]()
    private var periodic: Any?
    private var background = false
    private var pipStarting = false
    private let disabledVideo = NSHashTable<AVPlayerItemTrack>.weakObjects()

    private var mode = "AUDIO"
    private var audioActive = false
    private var interrupted = false
    private var pip: AVPictureInPictureController?
    private var speed: Float = 1
    private var quality = "Авто"
    private var variants: [String:CGSize] = [:]
    private var groups: [String:AVMediaSelectionGroup] = [:]
    private var inspection: Task<Void,Never>?
    private var lastSize = CGSize.zero

    func backgroundReady() -> Bool {
        mode != "PAUSE" && audioActive && remoteControls()
    }
    func remoteControls() -> Bool {
        firstFrame && token != nil && player?.currentItem?.status == .readyToPlay
    }
    func supportsPip() -> Bool { AVPictureInPictureController.isPictureInPictureSupported() }
    func pipActive() -> Bool { pip?.isPictureInPictureActive == true }
    func startPip() -> Bool {
        guard let pip, pip.isPictureInPicturePossible, !pip.isPictureInPictureActive else { return false }
        pip.startPictureInPicture()
        return true
    }
    func configureMode(mode:String) {
        self.mode = mode
        player?.audiovisualBackgroundPlaybackPolicy = mode == "PAUSE" ? .pauses : .continuesIfPossible
        pip?.canStartPictureInPictureAutomaticallyFromInline = mode == "PIP"
    }
    func pictureInPictureController(_ controller:AVPictureInPictureController,
        restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler:@escaping (Bool) -> Void) {
        completionHandler(controller === pip && parent?.window != nil)
    }
    func pictureInPictureControllerWillStartPictureInPicture(_ controller:AVPictureInPictureController) {
        guard controller === pip else { return }
        pipStarting = true
        updateVideo()
    }
    func pictureInPictureControllerDidStartPictureInPicture(_ controller:AVPictureInPictureController) {
        guard controller === pip else { return }
        pipStarting = false
        updateVideo()
    }
    func pictureInPictureController(_ controller:AVPictureInPictureController,
                                    failedToStartPictureInPictureWithError error:Error) {
        guard controller === pip else { return }
        pipStarting = false
        updateVideo()
    }
    func pictureInPictureControllerDidStopPictureInPicture(_ controller:AVPictureInPictureController) {
        guard controller === pip else { return }
        pipStarting = false
        updateVideo()
    }

    private var desiredMode: LocalHLSBridge.Mode {
        LocalHLSBridge.Mode(background:background,pip:pipStarting || pipActive())
    }

    // Track lists can appear after readyToPlay or change during HLS playback.
    // Restore only tracks disabled here, never an unselected alternative.
    private func updateVideo() {
        if bridge != nil {
            // The index loader samples desiredMode when the listener becomes ready.
            if localMode != nil || pendingMode != nil { useLocal(desiredMode) }
            return
        }
        guard let item = player?.currentItem else { return }
        if desiredMode == .audioOnly {
            for track in item.tracks where track.isEnabled && track.assetTrack?.mediaType == .video {
                disabledVideo.add(track)
                track.isEnabled = false
            }
        } else if disabledVideo.count > 0 {
            for track in item.tracks where disabledVideo.contains(track) { track.isEnabled = true }
            disabledVideo.removeAllObjects()
        }
    }

    func setBackground(_ value:Bool) {
        guard background != value else { return }
        background = value
        if value { checkpoint(); cancelImages() }
        updateVideo()
        updateClock()
    }

    private func updateClock() {
        guard let av = player, let item = av.currentItem, let ticket = token else { return }
        if let periodic { av.removeTimeObserver(periodic) }
        // Preserve MEDIA position snapshots and lock-screen seeking in the background.
        let interval = background ? CMTime(seconds:3,preferredTimescale:1) : CMTime(value:1,timescale:2)
        periodic = av.addPeriodicTimeObserver(forInterval:interval,queue:.main) { [weak self, weak item] _ in
            guard let self, let item, self.player?.currentItem === item else { return }
            self.refresh(ticket)
        }
    }
    private var warmAssets:[String:(source:StreamSource,asset:AVURLAsset)] = [:]
    private var warmTasks:[String:Task<Void,Never>] = [:]
    private var retainedClips = Set<String>()
    func keepClips(keys:[String]) {
        retainedClips = Set(keys)
        for key in Array(warmTasks.keys) where !retainedClips.contains(key) {
            warmTasks.removeValue(forKey:key)?.cancel()
        }
        warmAssets = warmAssets.filter { retainedClips.contains($0.key) }
    }
    func prepareClip(streams:AppleStreams) {
        let id = streams.contentId
        guard retainedClips.contains(id), let source = streams.hlsSource?.source(manifest:true),
              warmAssets[id]?.source != source, let asset = try? PilotPlayback.asset(source) else { return }
        warmTasks.removeValue(forKey:id)?.cancel()
        warmAssets[id] = (source,asset)
        warmTasks[id] = Task { @MainActor [weak self] in
            let playable = try? await asset.load(.isPlayable)
            guard !Task.isCancelled, let self, self.warmAssets[id]?.asset === asset else { return }
            if playable != true { self.warmAssets.removeValue(forKey:id) }
            self.warmTasks[id] = nil
        }
    }

    var previewChanged:((String,Double,[Int:UIImage]) -> Void)?
    private var previewAsset:AVAsset?
    private var generator:AVAssetImageGenerator?
    private var imageRequest = UUID()
    private var live = false
    private var rateHint:Double = 0
    private var reportedSecond = -1
    private func cancelImages() {
        imageRequest = UUID()
        generator?.cancelAllCGImageGeneration()
        generator = nil
    }
    private func requestImages(_ input:String,_ ticket:Int32,_ item:AVPlayerItem) -> Bool {
        cancelImages()
        if input == "off" { return true }
        let values = input.split(separator:",")
        guard !background,!live,values.count == 2,let seconds = Double(values[0]),seconds.isFinite else { return false }
        let strip = values[1] == "1"
        let interval = 1/max(1,rateHint > 0 ? rateHint : 30)
        let asset = previewAsset ?? item.asset
        let make = AVAssetImageGenerator(asset:asset)
        make.appliesPreferredTrackTransform = true
        make.maximumSize = CGSize(width:strip ? 192 : 384,height:216)
        let precision = CMTime(seconds:strip ? interval*0.49 : 0.12,preferredTimescale:60000)
        make.requestedTimeToleranceBefore = precision
        make.requestedTimeToleranceAfter = precision
        generator = make
        let request = imageRequest
        let indices = strip ? [0,-1,1,-2,2,-3,3,-4,4] : [0]
        var table = [Int64:Int]()
        for i in indices {
            let time = seconds+interval*Double(i)
            if time >= 0 && time <= duration { table[CMTime(seconds:time,preferredTimescale:60000).value] = i }
        }
        let slots = table
        let targets = slots.keys.sorted().map { NSValue(time:CMTime(value:$0,timescale:60000)) }
        guard !targets.isEmpty else { return false }
        var frames = [Int:UIImage]()
        make.generateCGImagesAsynchronously(forTimes:targets) { [weak self] asked,image,_,_,_ in
            let index = slots[Int64((asked.seconds * 60000).rounded())]
            DispatchQueue.main.async {
                guard let self, self.token == ticket, self.imageRequest == request, let index else { return }
                if let image { frames[index] = UIImage(cgImage:image) }
                self.previewChanged?(self.content,seconds,frames)
            }
        }
        return true
    }

    private func activateAudio() {
        audioActive = audioQueue.sync {
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playback,mode:.moviePlayback)
                try session.setActive(true)
                return true
            } catch { return false }
        }
    }
    private func play() {
        guard seekTarget == nil else { return }
        if !audioActive { activateAudio() }
        player?.rate = speed
    }
    private func observeAudio(_ ticket:Int32) {
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName:AVAudioSession.routeChangeNotification,object:nil,queue:.main) { [weak self] event in
            guard let self, self.token == ticket,
                  (event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue ==
                    AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
            self.send(operation:"pause",seconds:0)
        })
        notifications.append(center.addObserver(forName:AVAudioSession.interruptionNotification,object:nil,queue:.main) { [weak self] event in
            guard let self, self.token == ticket, let type = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber else { return }
            if type.uintValue == AVAudioSession.InterruptionType.began.rawValue {
                self.interrupted = !self.paused && self.lastState == 1
                self.audioActive = false
                self.player?.pause()
                self.refresh(ticket)
            } else {
                let resume = self.interrupted
                self.interrupted = false
                let flags = (event.userInfo?[AVAudioSessionInterruptionOptionKey] as? NSNumber)?.uintValue ?? 0
                if resume && !self.paused && AVAudioSession.InterruptionOptions(rawValue:flags).contains(.shouldResume) &&
                    (UIApplication.shared.applicationState != .background || self.mode != "PAUSE") {
                    self.play()
                } else if resume { self.send(operation:"pause",seconds:0) }
            }
        })
    }
    private func inspect(_ ticket:Int32, item:AVPlayerItem) {
        inspection = Task { @MainActor [weak self, weak item] in
            guard let item else { return }
            let asset = item.asset
            if let track = try? await asset.loadTracks(withMediaType:.video).first,
               let rate = try? await track.load(.nominalFrameRate), rate.isFinite, rate > 0,
               !Task.isCancelled, self?.token == ticket {
                self?.rateHint = Double(rate)
            }
            guard !Task.isCancelled else { return }
            let audio = try? await asset.loadMediaSelectionGroup(for:.audible)
            guard !Task.isCancelled else { return }
            let captions = try? await asset.loadMediaSelectionGroup(for:.legible)
            guard !Task.isCancelled else { return }
            var sizes = [String:CGSize]()
            if let url = asset as? AVURLAsset, let options = try? await url.load(.variants) {
                for variant in options {
                    if let size = variant.videoAttributes?.presentationSize, size.height > 0 {
                        sizes[String(Int(size.height))+"p"] = size
                    }
                }
            }
            guard let self, !Task.isCancelled, self.token == ticket, self.player?.currentItem === item else { return }
            self.variants = sizes
            self.groups["AUDIO_TRACK"] = audio
            self.groups["CAPTIONS"] = captions
            if self.originalAudio { self.selectOriginal(item) }
            self.reportOptions(ticket)
        }
    }
    private func reportOptions(_ ticket:Int32) {
        guard let av = player, let item = av.currentItem, token == ticket else { return }
        func selected(_ key:String) -> String {
            guard let group = groups[key] else { return "" }
            return item.currentMediaSelection.selectedMediaOption(in:group)?.displayName ?? ""
        }
        let local = bridge == nil ? nil : split
        let sizes = local?.videos.keys.filter { $0 != "Авто" }.sorted {
            $0.compare($1,options:.numeric) == .orderedDescending
        } ?? variants.sorted { $0.value.height > $1.value.height }.map { $0.key }
        lastSize = item.presentationSize
        let status = lastSize.height > 0 ? String(Int(lastSize.height))+"p" : ""
        host?.playbackOptions(token:ticket,rate:Double(speed),muted:av.isMuted,quality:local?.quality ?? quality,
            audio:local?.audio ?? selected("AUDIO_TRACK"),captions:selected("CAPTIONS"),format:status,
            qualities:sizes.isEmpty ? [] : ["Авто"] + sizes,
            tracks:local?.audios.keys.sorted() ?? groups["AUDIO_TRACK"]?.options.map { $0.displayName } ?? [],
            subtitles:groups["CAPTIONS"]?.options.map { $0.displayName } ?? [])
    }
    private func originalOption(_ group:AVMediaSelectionGroup) -> AVMediaSelectionOption? {
        let options = group.options.filter { option in
            let name = option.displayName.lowercased()
            return !option.hasMediaCharacteristic(.dubbedTranslation) &&
                !option.hasMediaCharacteristic(.voiceOverTranslation) &&
                !["dubbed","auto-dub","дубляж","автоперевод"].contains(where:{ name.contains($0) })
        }
        if let marked = options.first(where:{
            $0.displayName.localizedCaseInsensitiveContains("original") ||
            $0.displayName.localizedCaseInsensitiveContains("оригинал")
        }) { return marked }
        if !originalLanguage.isEmpty {
            let tag = originalLanguage.lowercased()
            if let exact = options.first(where:{ $0.extendedLanguageTag?.lowercased() == tag }) { return exact }
            let language = tag.split(separator:"-").first
            return options.first {
                ($0.extendedLanguageTag ?? $0.locale?.identifier ?? "").lowercased()
                    .split(whereSeparator:{ $0 == "-" || $0 == "_" }).first == language
            }
        }
        if options.count == 1 && options.count < group.options.count { return options.first }
        return nil
    }

    private func selectOriginal(_ item:AVPlayerItem) {
        guard !manualAudio, let group = groups["AUDIO_TRACK"] else { return }
        if !originalAudio { item.selectMediaOptionAutomatically(in:group); return }
        if let selection = originalOption(group) ?? group.defaultOption {
            item.select(selection,in:group)
        }
    }

    private func languagePolicy(_ av:AVPlayer) {
        // Override only audio, leaving the user's accessibility caption settings intact.
        let languages = originalLanguage.isEmpty ? [] : [originalLanguage]
        let criteria = originalAudio ? AVPlayerMediaSelectionCriteria(
            preferredLanguages:languages,preferredMediaCharacteristics:[]) : nil
        av.setMediaSelectionCriteria(criteria,forMediaCharacteristic:.audible)
    }
    func tune(option:String, value:String) -> Bool {
        if option == "ORIGINAL_AUDIO" {
            originalAudio = value == "true"
            manualAudio = false
            if let player { languagePolicy(player) }
            if originalAudio, bridge != nil, let split { return choosePair("AUDIO_TRACK",split.initialAudio) }
            if let item = player?.currentItem, let ticket = token {
                selectOriginal(item)
                reportOptions(ticket)
            }
            return true
        }
        if bridge != nil, option == "QUALITY" || option == "AUDIO_TRACK" {
            return choosePair(option,value)
        }
        guard let ticket = token, let av = player, let item = av.currentItem else { return false }
        switch option {
        case "PREVIEW": return requestImages(value,ticket,item)
        case "FRAME_SEEK":
            guard !live, let seconds = Double(value) else { return false }
            seek(seconds,ticket,exact:true)
            return true
        case "RATE":
            guard let rate = Float(value), (0.25...2).contains(rate) else { return false }
            speed = rate
            if !paused && !interrupted && lastState != 0 && seekTarget == nil { av.rate = rate }
        case "MUTE": av.isMuted = value == "true"
        case "QUALITY":
            guard value == "Авто" || variants[value] != nil else { return false }
            item.preferredMaximumResolution = variants[value] ?? .zero
            quality = value
        case "AUDIO_TRACK","CAPTIONS":
            guard let group = groups[option] else { return false }
            let selection = group.options.first { $0.displayName == value }
            guard selection != nil || (value.isEmpty && group.allowsEmptySelection) else { return false }
            if option == "AUDIO_TRACK" { manualAudio = true }
            item.select(selection,in:group)
        default: return false
        }
        reportOptions(ticket)
        return true
    }
    func prepare(video: String, image: String) {}

    func attach(container: Any) {
        guard let view = container as? UIView else { return }
        if view !== parent { parent?.isHidden = true }
        parent = view
        view.isHidden = picture == nil
        if let picture {
            picture.frame = view.bounds
            view.addSubview(picture)
        }
    }
    func detach(container: Any) {
        guard let view = container as? UIView, view === parent else { return }
        picture?.removeFromSuperview()
        view.isHidden = true
        parent = nil
    }

    private func checkpoint(_ position:Double? = nil) {
        guard let saveCheckpoint, token != nil, historyConfirmed, firstFrame, !live, !waitingForSeek,
              seekTarget == nil, !content.isEmpty, duration.isFinite, duration > 0,
              let time = position ?? player?.currentTime().seconds, time.isFinite, time >= 0,
              lastState != 0 || position != nil else { return }
        if let lastCheckpoint, abs(time-lastCheckpoint) < 0.05 { return }
        lastCheckpoint = time
        let latest = host?.historyCard(video:content)
        let card = latest?.title.isEmpty == false ? latest : historyCard ?? latest
        let thumbnail = card.flatMap { URL(string:$0.imageURL) }.flatMap { $0.scheme == "https" ? $0 : nil }
        saveCheckpoint(PlaybackHistoryEntry(videoId:content,title:card?.title ?? "",
            channelName:card?.author ?? "",thumbnailURL:thumbnail,positionSeconds:time,
            durationSeconds:duration,updatedAt:Date(),isShort:shortPresentation))
    }

    func present(token: Int32, video: String, listId: String, index: Int32, seconds: Double, paused: Bool) {
        clear()
        self.token = token
        content = video
        initialTime = max(0,seconds)
        if initialTime == 0 && !paused { lookup = lookupPosition?(video) }
        self.paused = paused
        attempt = "YouTube #\(token)"
        // WebPlayer owns the validated YouTube position and length for this ticket.
        playlistIndex = listId.isEmpty ? 0 : index
        host?.requestSession(token:token,video:video)
    }
    func sessionReady(token:Int32, generation:Int64, shortClip:Bool, streams:AppleStreams) {
        guard token == self.token, streams.contentId == content else { return }
        if let pending = lookup, !streams.live {
            resumeTask = Task { @MainActor [weak self] in
                let saved = await pending.value
                guard !Task.isCancelled, let self, self.token == token, self.content == streams.contentId else { return }
                self.lookup = nil
                self.resumeTask = nil
                if let saved, self.initialTime == 0, streams.duration <= 0 || saved < streams.duration {
                    self.historyStart = true
                    self.initialTime = saved
                }
                self.installStreams(token,generation,shortClip,streams)
            }
            return
        }
        lookup?.cancel()
        lookup = nil
        installStreams(token,generation,shortClip,streams)
    }
    private func installStreams(_ token:Int32,_ generation:Int64,_ shortClip:Bool,_ streams:AppleStreams) {
        attempt = "\(shortClip ? "Short" : "Watch") #\(generation)"
        shortPresentation = shortClip
        originalLanguage = streams.originalLanguage
        duration = streams.duration
        live = streams.live
        rateHint = Double(streams.fps)
        reportedSecond = -1
        let original = streams.original.flatMap { PilotPlayback.Tracks($0) }
        let regular = streams.regular.flatMap { PilotPlayback.Tracks($0) }
        let tracks = originalAudio ? original ?? regular : regular
        if !shortClip && !live, let video = tracks?.video {
            previewAsset = try? PilotPlayback.asset(video)
        }
        split = live ? nil : streams.splitAdaptive?.selection
        if let source = streams.hlsSource?.source(manifest:true) {
            let asset:AVURLAsset
            do {
                if let warm = warmAssets[content], warm.source == source {
                    asset = warm.asset
                } else {
                    asset = try PilotPlayback.asset(source)
                }
            } catch {
                note(token,PlaybackMetric(stage:"FORMATS",result:"REJECTED"))
                if let tracks { prepare(token,tracks); return }
                fail(token,"Некорректные параметры потока")
                return
            }
            fallback = tracks
            route = "REMOTE_HLS"
            note(token,PlaybackMetric(stage:route,result:"STARTED"))
            if shortClip && streams.reusableAsGuest && retainedClips.contains(content) {
                warmAssets[content] = (source,asset)
            }
            if originalAudio {
                delivery = Task { @MainActor [weak self] in
                    let group = try? await asset.loadMediaSelectionGroup(for:.audible)
                    guard let self, self.token == token, !Task.isCancelled else { return }
                    if self.originalAudio, let original, group.flatMap({ self.originalOption($0) }) == nil {
                        // An English-only HLS master must not displace a verified
                        // original pair supplied alongside it.
                        self.fallback = nil
                        self.prepare(token,original,recovery:asset)
                        return
                    }
                    self.groups["AUDIO_TRACK"] = group
                    self.start(token,asset)
                }
            } else { start(token,asset) }
        } else if let tracks {
            prepare(token,tracks)
        } else if let split {
            prepareLocal(token,split)
        } else {
            note(token,PlaybackMetric(stage:"FORMATS",result:"REJECTED"))
            fail(token,"Нет совместимых потоков")
        }
    }

    private func choosePair(_ option:String, _ value:String) -> Bool {
        guard let ticket = token, var next = split, next.choose(option,value) else { return false }
        let changed = next.source != split?.source
        split = next
        if !changed { reportOptions(ticket); return true }
        if initialTime == 0, let time = seekTarget?.seconds ?? player?.currentTime().seconds, time.isFinite, time > 0 {
            initialTime = time
        }
        delivery?.cancel()
        releaseItem()
        prepareLocal(ticket,next)
        return true
    }

    private func prepareLocal(_ ticket:Int32, _ selection:PilotPlayback.Selection,
                              direct:PilotPlayback.Tracks? = nil, recovery:AVAsset? = nil) {
        route = "LOCAL_HLS"
        // The bridge only captures the isolated callback. Resolve the weak
        // player reference on the main queue, including for late metrics.
        let recordMetric: @MainActor @Sendable (PlaybackMetric) -> Void = { [weak self] metric in
            self?.note(ticket,metric)
        }
        let origin = LocalHLSBridge { metric in
            DispatchQueue.main.async { recordMetric(metric) }
        }
        bridge = origin
        note(ticket,PlaybackMetric(stage:route,result:"STARTED"))
        delivery = Task { @MainActor [weak self] in
            do {
                guard case let .splitAdaptive(video,audio,headers) = selection.source else { throw URLError(.badURL) }
                _ = try await origin.open(video:video,audio:audio,headers:headers)
                guard !Task.isCancelled, let self, self.token == ticket, self.bridge === origin else {
                    await origin.close()
                    return
                }
                self.delivery = nil
                self.useLocal(self.desiredMode)
            } catch {
                await origin.close()
                guard !Task.isCancelled, let self, self.token == ticket, self.bridge === origin else { return }
                self.bridge = nil
                var metric = PlaybackMetric(stage:"LOCAL_HLS",result:"FAILED")
                metric.http = (error as? LocalHLSBridge.UpstreamError)?.status ?? 0
                metric.capture(error as NSError)
                self.note(ticket,metric)
                if let direct, PilotPlayback.maySwitch(status:metric.http,error:error as NSError) {
                    self.prepareDirect(ticket,direct,recovery:recovery)
                } else if let recovery {
                    self.route = "REMOTE_HLS"
                    self.start(ticket,recovery)
                } else {
                    self.fail(ticket,"Не удалось подготовить HLS · \((error as NSError).code)")
                }
            }
        }
    }

    // A superseded transition may already have changed the bridge's video gate.
    // Always reconcile that gate, even on a quick return to the current item.
    private func useLocal(_ next: LocalHLSBridge.Mode) {
        guard let ticket = token, let origin = bridge, let source = split?.source,
              pendingMode != next, pendingMode != nil || localMode != next else { return }
        delivery?.cancel()
        pendingMode = next
        delivery = Task { @MainActor [weak self] in
            do {
                let asset = try await PilotPlayback.localAsset(source,bridge:origin,mode:next)
                // Keep audio playing while AVFoundation prepares the master.
                // Take the time snapshot only after this asynchronous work.
                if next == .full && self?.localMode == .audioOnly {
                    try Task.checkCancellation()
                    let playable = try await withTaskCancellationHandler(operation:{
                        try await asset.load(.isPlayable)
                    },onCancel:{ asset.cancelLoading() })
                    guard playable else { throw URLError(.cannotDecodeContentData) }
                }
                guard !Task.isCancelled, let self, self.token == ticket, self.bridge === origin else { return }
                self.delivery = nil
                self.pendingMode = nil
                guard self.localMode != next else { return }
                self.localMode = next
                self.start(ticket,asset,replacingLocal:true)
            } catch {
                guard !Task.isCancelled, let self, self.token == ticket, self.bridge === origin else { return }
                self.itemFailure(ticket,error as NSError)
            }
        }
    }

    private func prepare(_ ticket:Int32, _ tracks:PilotPlayback.Tracks, recovery:AVAsset? = nil) {
        guard token == ticket else { return }
        if let split, case let .splitAdaptive(video,audio,headers) = split.source,
           tracks.video == .progressive(url:video.url,headers:headers),
           tracks.audio == .progressive(url:audio.url,headers:headers) {
            prepareLocal(ticket,split,direct:tracks,recovery:recovery)
        } else {
            prepareDirect(ticket,tracks,recovery:recovery)
        }
    }

    private func prepareDirect(_ ticket:Int32, _ tracks:PilotPlayback.Tracks, recovery:AVAsset? = nil) {
        guard token == ticket else { return }
        route = tracks.stage
        attempt += " \(tracks.quality)p"
        note(ticket,PlaybackMetric(stage:route,result:"STARTED"))
        delivery = Task { @MainActor [weak self] in
            do {
                let asset = try await PilotPlayback.prepare(tracks)
                guard !Task.isCancelled, let self, self.token == ticket else { return }
                self.start(ticket,asset)
            } catch {
                guard !Task.isCancelled, let self, self.token == ticket else { return }
                let failure = error as NSError
                var metric = PlaybackMetric(stage:self.route,result:"FAILED")
                metric.capture(failure)
                self.note(ticket,metric)
                if let recovery {
                    self.route = "REMOTE_HLS"
                    self.start(ticket,recovery)
                    return
                }
                self.fail(ticket,"Не удалось подготовить дорожки · \(failure.code)")
            }
        }
    }
    private func note(_ ticket: Int32, _ metric: PlaybackMetric) {
        guard token == ticket else { return }
        host?.playbackEvent(token:ticket,stage:metric.stage,result:metric.result,
                            request:Int32(clamping:metric.request),http:Int32(clamping:metric.http),
                            declared:metric.declared,received:metric.received,body:metric.body,
                            chunks:Int32(clamping:metric.chunks),position:metric.position,processed:metric.processed,
                            domain:metric.domain,code:metric.code.map { KotlinInt(value:Int32(clamping:$0)) },
                            cause:metric.cause.map { KotlinInt(value:Int32(clamping:$0)) })
    }
    private func fail(_ ticket: Int32, _ reason: String) {
        guard token == ticket else { return }
        let message = "\(attempt) · \(reason)"
        clear()
        host?.playbackFailure(token:ticket,reason:message)
    }
    private func start(_ ticket: Int32, _ asset: AVAsset, replacingLocal:Bool = false) {
        guard token == ticket, player?.currentItem == nil || replacingLocal else { return }
        delivery = nil
        let item = AVPlayerItem(asset:asset)
        item.preferredForwardBufferDuration = 45.0
        item.canUseNetworkResourcesForLiveStreamingWhilePaused = false
        let av = player ?? AVPlayer(playerItem:nil)
        let replacing = av.currentItem != nil
        if replacing {
            // Keep the player, layer, PiP controller, session and audio session.
            // A second transition during a seek carries its target, never a transient zero.
            if seekTarget == nil && initialTime == 0 && lastState != 0 {
                if lastState == 2 && av.timeControlStatus == .paused && !interrupted { paused = true }
                let seconds = av.currentTime().seconds
                if seconds.isFinite && seconds > 0 {
                    seekTarget = SeekTarget(seconds:seconds,exact:true,restoring:true)
                }
            }
            removeItemObservers()
            av.pause()
            av.currentItem?.cancelPendingSeeks()
            groups.removeAll()
            variants.removeAll()
            frameShown = false
        }
        languagePolicy(av)
        if originalAudio { selectOriginal(item) }
        av.replaceCurrentItem(with:item)
        let view = picture ?? Picture(frame:parent?.bounds ?? .zero)
        if !replacing {
            view.autoresizingMask = [.flexibleWidth,.flexibleHeight]
            view.isUserInteractionEnabled = false
            view.accessibilityElementsHidden = true
            view.video.videoGravity = .resizeAspect
            view.video.player = av
            picture = view
            player = av
            if supportsPip() {
                pip = AVPictureInPictureController(playerLayer:view.video)
                pip?.delegate = self
            }
            configureMode(mode:mode)
            if !audioActive { activateAudio() }
            if let parent { attach(container:parent) }
        }
        updateVideo()
        observeAudio(ticket)
        if localMode != .audioOnly { inspect(ticket,item:item) }
        note(ticket,PlaybackMetric(stage:"AVPLAYER",result:"STARTED"))
        let refreshCurrentItem: @MainActor @Sendable () -> Void = { [weak self, weak item] in
            guard let self, let item, self.player?.currentItem === item else { return }
            self.refresh(ticket)
        }
        let refresh: @Sendable () -> Void = {
            DispatchQueue.main.async { refreshCurrentItem() }
        }
        observations = [
            item.observe(\.status,options:[.initial,.new]) { _,_ in refresh() },
            item.observe(\.tracks,options:[.initial,.new]) { [weak self, weak item] _,_ in
                DispatchQueue.main.async {
                    guard let self, let item, self.player?.currentItem === item else { return }
                    self.updateVideo()
                }
            },
            av.observe(\.timeControlStatus,options:[.new]) { _,_ in refresh() },
            view.video.observe(\.isReadyForDisplay,options:[.new]) { _,_ in refresh() }
        ]
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName:.AVPlayerItemDidPlayToEndTime,object:item,queue:.main) { [weak self, weak item] _ in
            guard let self, let item, self.token == ticket, self.player?.currentItem === item, self.firstFrame else { return }
            self.note(ticket,PlaybackMetric(stage:"END"))
            self.emit(ticket,0,self.duration)
        })
        notifications.append(center.addObserver(forName:.AVPlayerItemFailedToPlayToEndTime,object:item,queue:.main) { [weak self, weak item] notification in
            guard let item, self?.player?.currentItem === item else { return }
            self?.itemFailure(ticket,notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError)
        })
        updateClock()
        if !paused && !interrupted && lastState != 0 && initialTime == 0 && seekTarget == nil { play() }
    }
    private func itemFailure(_ ticket: Int32, _ error: NSError?) {
        guard token == ticket else { return }
        var metric = PlaybackMetric(stage:route,result:"FAILED")
        metric.capture(error)
        let status = player?.currentItem?.errorLog()?.events.last(where:{
            (400...599).contains($0.errorStatusCode)
        })?.errorStatusCode ?? 0
        metric.http = status
        note(ticket,metric)
        if let tracks = fallback, route == "REMOTE_HLS", player?.status != .failed,
           PilotPlayback.maySwitch(status:status,error:error) {
            fallback = nil
            if let now = player?.currentTime().seconds, now.isFinite, now > 0 { initialTime = now }
            note(ticket,PlaybackMetric(stage:"FALLBACK",result:"STARTED",position:Int64(initialTime*1000)))
            releaseItem()
            switching = true
            prepare(ticket,tracks)
            return
        }
        var reason = status > 0 ? "AVPlayer · HTTP \(status)" :
            (error.map { "AVPlayer · \($0.code)" } ?? "AVPlayer · код неизвестен")
        if let cause = error?.userInfo[NSUnderlyingErrorKey] as? NSError {
            reason += " · вложенная ошибка \(cause.code)"
        }
        fail(ticket,reason)
    }
    private func refresh(_ ticket: Int32) {
        guard ticket == token, let av = player, let item = av.currentItem else { return }
        if item.status == .failed || av.status == .failed {
            itemFailure(ticket,(item.error ?? av.error) as NSError?)
            return
        }
        guard item.status == .readyToPlay, !waitingForSeek else { return }
        if let target = seekTarget {
            seek(target.seconds,ticket,exact:target.exact,restoring:target.restoring,fromHistory:target.fromHistory)
            return
        }
        guard lastState != 0 else { return }
        let length = item.duration.seconds
        if !live && length.isFinite && length > 0 { duration = length }
        let range = item.seekableTimeRanges.last?.timeRangeValue
        let lower = range?.start.seconds ?? 0
        let upper = range.map { CMTimeRangeGetEnd($0).seconds } ?? 0
        if live { duration = upper.isFinite && upper > lower ? upper : 0 }
        let tick = Int(ProcessInfo.processInfo.systemUptime)
        if !shortPresentation && tick != reportedSecond {
            reportedSecond = tick
            let loaded = item.loadedTimeRanges.last.map { CMTimeRangeGetEnd($0.timeRangeValue).seconds } ?? 0
            host?.window(token:ticket,live:live,start:live && lower.isFinite ? max(0,lower) : 0,
                         end:live ? duration : 0,fps:rateHint,buffered:loaded.isFinite ? max(0,loaded.rounded(.down)) : 0)
        }
        if initialTime > 0 {
            let requested = initialTime
            initialTime = 0
            let resume = historyStart
            historyStart = false
            seek(requested,ticket,fromHistory:resume)
            return
        }
        let t = av.currentTime().seconds
        guard t.isFinite, t >= 0 else { return }
        guard firstFrame || picture?.video.isReadyForDisplay == true ||
            (background && audioActive && av.timeControlStatus == .playing && t > 0) else { return }
        if lastSize != item.presentationSize { reportOptions(ticket) }
        if !frameShown && localMode != .audioOnly && picture?.video.isReadyForDisplay == true {
            frameShown = true
            host?.frameShown(token:ticket,video:content)
            note(ticket,PlaybackMetric(stage:"FIRST_FRAME"))
        }
        if !firstFrame {
            firstFrame = true
            note(ticket,PlaybackMetric(stage:route))
            if switching {
                switching = false
                note(ticket,PlaybackMetric(stage:"FALLBACK"))
            }
            let size = item.presentationSize
            if !shortPresentation && size.height > 0 && size.width > 0 { aspectChanged?(size.width/size.height) }
        }
        if !advanced && t > 0.4 && av.timeControlStatus == .playing {
            advanced = true
            note(ticket,PlaybackMetric(stage:"POSITION",position:Int64(t*1000)))
        }
        if av.timeControlStatus == .playing && Int(t/15) > milestone {
            milestone = Int(t/15)
            note(ticket,PlaybackMetric(stage:"POSITION",position:Int64(t*1000)))
        }
        if paused || interrupted || (av.timeControlStatus == .paused && lastState != nil) { emit(ticket,2,t) }
        else if av.timeControlStatus == .playing { emit(ticket,1,t) }
        else if lastState != nil { emit(ticket,3,t) }
    }
    private func emit(_ ticket: Int32, _ state: Int32, _ t: Double) {
        guard token == ticket else { return }
        if state == 0 || (state == 2 && lastState != 2) { checkpoint(t) }
        lastState = state
        host?.receive(token:ticket,video:content,code:state,time:t,duration:duration,index:playlistIndex,length:0)
        if state == 1, !historyConfirmed, !live, token == ticket,
           host?.historyStarted(token:ticket,video:content) == true {
            historyConfirmed = true
            historyCard = host?.historyCard(video:content)
        }
    }
    private func seek(_ seconds: Double, _ ticket: Int32, exact:Bool = false, restoring:Bool = false, fromHistory:Bool = false) {
        guard let av = player, let item = av.currentItem, seconds.isFinite, seconds >= 0 else { return }
        let start = ProcessInfo.processInfo.systemUptime
        seekID &+= 1
        let id = seekID
        seekTimeout?.cancel()
        if waitingForSeek {
            note(ticket,PlaybackMetric(stage:"POSITION",result:"CANCELLED",request:id-1))
            item.cancelPendingSeeks()
            waitingForSeek = false
        }
        seekTarget = SeekTarget(seconds:seconds,exact:exact,restoring:restoring,fromHistory:fromHistory)
        if localMode != nil && item.status == .unknown { return }
        let ranges = item.seekableTimeRanges.map { $0.timeRangeValue }
        let goal = duration > 0 && seconds >= duration-0.001 ? max(0,duration-1/600.0) : seconds
        let time = CMTime(seconds:goal,preferredTimescale:exact ? 60000 : 600)
        guard restoring || fromHistory || ranges.contains(where:{ CMTimeRangeContainsTime($0,time:time) }) else {
            seekTarget = nil
            host?.seekResult(token:ticket,seconds:seconds,actual:0,accepted:false)
            note(ticket,PlaybackMetric(stage:"POSITION",result:"REJECTED",request:id))
            if !paused && !interrupted && lastState == nil { play() }
            return
        }
        let buffered = item.loadedTimeRanges.contains { CMTimeRangeContainsTime($0.timeRangeValue,time:time) }
        seekLog.info("adapter id=\(id) uptime=\(start) buffered=\(buffered) route=\(self.route,privacy:.public)")
        waitingForSeek = true
        let timeout = DispatchWorkItem { [weak self, weak item] in
            guard let self, let item, self.seekID == id, self.token == ticket,
                  self.player?.currentItem === item, self.waitingForSeek else { return }
            self.seekID &+= 1
            self.waitingForSeek = false
            self.seekTarget = nil
            item.cancelPendingSeeks()
            self.seekTimeout = nil
            self.note(ticket,PlaybackMetric(stage:"POSITION",result:"FAILED",request:id))
            if restoring { self.fail(ticket,"Не удалось восстановить позицию"); return }
            if fromHistory {
                if !self.paused && !self.interrupted { self.play() }
            } else { self.host?.seekResult(token:ticket,seconds:seconds,actual:0,accepted:false) }
            self.refresh(ticket)
        }
        seekTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline:.now()+8,execute:timeout)
        let tolerance = exact ? CMTime.zero : CMTime(seconds:buffered ? 0.05 : 0.2,preferredTimescale:600)
        av.seek(to:time,toleranceBefore:tolerance,toleranceAfter:tolerance) { [weak self,weak item] done in
            DispatchQueue.main.async {
                guard let self, let item, self.token == ticket, self.seekID == id,
                      let av = self.player, av.currentItem === item else { return }
                self.seekTimeout?.cancel()
                self.seekTimeout = nil
                self.waitingForSeek = false
                self.seekTarget = nil
                let actual = av.currentTime().seconds
                let ok = done && actual.isFinite
#if SABR_UI_TEST && targetEnvironment(simulator)
                self.seekObserved?(ok,actual)
#endif
                let elapsed = Int64((ProcessInfo.processInfo.systemUptime-start)*1000)
                self.note(ticket,PlaybackMetric(stage:"POSITION",result:ok ? "OK" : "CANCELLED",request:id,
                    position:ok ? Int64(actual*1000) : -1,processed:elapsed))
                if ok {
                    if !restoring && !fromHistory { self.checkpoint(actual) }
                    self.lastState = nil
                    if !self.paused && !self.interrupted && av.rate == 0 { self.play() }
                } else if fromHistory {
                    if !self.paused && !self.interrupted { self.play() }
                } else if restoring {
                    self.fail(ticket,"Не удалось восстановить позицию")
                    return
                }
                self.refresh(ticket)
                if !restoring && !fromHistory { self.host?.seekResult(token:ticket,seconds:seconds,actual:ok ? actual : 0,accepted:ok) }
            }
        }
    }
    func send(operation: String, seconds: Double) {
        guard let token else { return }
        switch operation {
        case "pause": paused = true; player?.pause(); refresh(token)
        case "play":
            paused = false
            interrupted = false
            if !waitingForSeek && seekTarget == nil { play() }
        case "seek":
            historyStart = false
            if player?.currentItem == nil { initialTime = max(0,seconds) }
            else { seek(seconds,token) }
        default: break
        }
    }
    deinit {
        lookup?.cancel()
        resumeTask?.cancel()
        delivery?.cancel()
        inspection?.cancel()
        seekTimeout?.cancel()
        generator?.cancelAllCGImageGeneration()
        for task in warmTasks.values { task.cancel() }
        for handle in notifications { NotificationCenter.default.removeObserver(handle) }
        if let periodic { player?.removeTimeObserver(periodic) }
        if let origin = bridge { Task { await origin.close() } }
        // A mounted layer can outlive its adapter if the host disappears
        // without the usual clear(). Only touch this adapter's own view.
        if let picture {
            DispatchQueue.main.async { [player, pip] in
                pip?.delegate = nil
                pip?.stopPictureInPicture()
                player?.pause()
                player?.currentItem?.cancelPendingSeeks()
                player?.replaceCurrentItem(with:nil)
                picture.video.player = nil
                picture.removeFromSuperview()
            }
        }
    }
    func clear() {
        checkpoint()
        lookup?.cancel()
        lookup = nil
        resumeTask?.cancel()
        resumeTask = nil
        historyStart = false
        lastCheckpoint = nil
        historyConfirmed = false
        historyCard = nil
        token = nil
        host?.cancelSession()
        delivery?.cancel()
        delivery = nil
        fallback = nil
        split = nil
        switching = false
        releaseItem()
        player = nil
        speed = 1
        if audioActive {
            audioQueue.async {
                try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
            }
        }
        manualAudio = false
        audioActive = false
        route = ""
        content = ""
        duration = 0
        initialTime = 0
        live = false
        previewAsset = nil
        rateHint = 0
    }
    private func removeItemObservers() {
        cancelImages()
        seekID &+= 1
        seekTimeout?.cancel()
        seekTimeout = nil
        waitingForSeek = false
        inspection?.cancel()
        inspection = nil
        observations.removeAll()
        for handle in notifications { NotificationCenter.default.removeObserver(handle) }
        notifications.removeAll()
        if let periodic { player?.removeTimeObserver(periodic) }
        periodic = nil
    }
    private func releaseItem() {
        if let origin = bridge {
            bridge = nil
            Task { await origin.close() }
        }
        removeItemObservers()
        localMode = nil
        pendingMode = nil
        seekTarget = nil
        frameShown = false
        pip?.delegate = nil
        pip?.stopPictureInPicture()
        pip = nil
        pipStarting = false
        disabledVideo.removeAllObjects()
        interrupted = false
        quality = "Авто"
        variants.removeAll()
        groups.removeAll()
        lastSize = .zero
        player?.pause()
        player?.currentItem?.cancelPendingSeeks()
        player?.replaceCurrentItem(with:nil)
        picture?.video.player = nil
        picture?.removeFromSuperview()
        picture = nil
        parent?.isHidden = true
        firstFrame = false
        advanced = false
        milestone = 0
        lastState = nil
    }
}
