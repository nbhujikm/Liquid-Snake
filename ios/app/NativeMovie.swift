import UIKit
import AVFoundation
import LiquidSnakeCore

private final class Picture: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    var video: AVPlayerLayer { layer as! AVPlayerLayer }
}

// Lifecycle and MEDIA callbacks are serialized on the host's main dispatcher.
final class NativeMovie: NSObject, NativeSurface, Mount {
    weak var host: AppleHost?
    var aspectChanged: ((CGFloat) -> Void)?
    private weak var parent: UIView?
    private var picture: Picture?
    private var fallback: PilotPlayback.Tracks?
    private var route = ""
    private var switching = false
    private var delivery: Task<Void,Never>?
    private var token: Int32?
    private var content = ""
    private var attempt = ""
    private var duration: Double = 0
    private var initialTime: Double = 0
    private var paused = false
    private var firstFrame = false
    private var advanced = false
    private var milestone = 0
    private var waitingForSeek = false
    private var lastState: Int32?
    private var player: AVPlayer?
    private var observations = [NSKeyValueObservation]()
    private var notifications = [NSObjectProtocol]()
    private var periodic: Any?

    func backgroundReady() -> Bool { false }
    func remoteControls() -> Bool { false }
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

    func present(token: Int32, video: String, listId: String, index: Int32, seconds: Double, paused: Bool) {
        clear()
        self.token = token
        content = video
        initialTime = max(0,seconds)
        self.paused = paused
        attempt = "YouTube #\(token)"
        guard listId.isEmpty else { fail(token,"Playlist unsupported"); return }
        host?.requestSession(token:token,video:video)
    }
    func sessionReady(token:Int32, generation:Int64, shortClip:Bool, streams:AppleStreams) {
        guard token == self.token, streams.contentId == content else { return }
        attempt = "\(shortClip ? "Short" : "Watch") #\(generation)"
        duration = streams.duration
        let tracks = PilotPlayback.Tracks(video:streams.video,audio:streams.audio,quality:streams.height)
        if let url = PilotPlayback.validated(streams.manifest,manifest:true) {
            fallback = tracks
            route = "REMOTE_HLS"
            note(token,PlaybackMetric(stage:route,result:"STARTED"))
            let asset = PilotPlayback.asset(url,mime:"application/vnd.apple.mpegurl")
            start(token,AVPlayerItem(asset:asset))
        } else if let tracks {
            prepare(token,tracks)
        } else {
            note(token,PlaybackMetric(stage:"FORMATS",result:"REJECTED"))
            fail(token,"Нет совместимых потоков")
        }
    }

    private func prepare(_ ticket:Int32, _ tracks:PilotPlayback.Tracks) {
        guard token == ticket else { return }
        route = tracks.stage
        attempt += " \(tracks.quality)p"
        note(ticket,PlaybackMetric(stage:route,result:"STARTED"))
        delivery = Task { @MainActor [weak self] in
            do {
                let asset = try await PilotPlayback.prepare(tracks)
                guard !Task.isCancelled, let self, self.token == ticket else { return }
                self.start(ticket,AVPlayerItem(asset:asset))
            } catch {
                guard !Task.isCancelled, let self, self.token == ticket else { return }
                let failure = error as NSError
                var metric = PlaybackMetric(stage:self.route,result:"FAILED")
                metric.capture(failure)
                self.note(ticket,metric)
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
    private func start(_ ticket: Int32, _ item: AVPlayerItem) {
        guard token == ticket, player?.currentItem == nil else { return }
        let av: AVPlayer
        if let player {
            av = player
            av.replaceCurrentItem(with:item)
        } else {
            av = AVPlayer(playerItem:item)
        }
        let view = Picture(frame:parent?.bounds ?? .zero)
        view.autoresizingMask = [.flexibleWidth,.flexibleHeight]
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        view.video.videoGravity = .resizeAspect
        view.video.player = av
        picture = view
        player = av
        if let parent { attach(container:parent) }
        note(ticket,PlaybackMetric(stage:"AVPLAYER",result:"STARTED"))
        let refresh: @Sendable () -> Void = { [weak self, weak item] in
            DispatchQueue.main.async {
                guard let self, let item, self.player?.currentItem === item else { return }
                self.refresh(ticket)
            }
        }
        observations = [
            item.observe(\.status,options:[.initial,.new]) { _,_ in refresh() },
            av.observe(\.timeControlStatus,options:[.new]) { _,_ in refresh() },
            view.video.observe(\.isReadyForDisplay,options:[.new]) { _,_ in refresh() }
        ]
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName:.AVPlayerItemDidPlayToEndTime,object:item,queue:.main) { [weak self] _ in
            guard let self, self.token == ticket, self.player?.currentItem === item, self.firstFrame else { return }
            self.note(ticket,PlaybackMetric(stage:"END"))
            self.emit(ticket,0,self.duration)
        })
        notifications.append(center.addObserver(forName:.AVPlayerItemFailedToPlayToEndTime,object:item,queue:.main) { [weak self] notification in
            guard self?.player?.currentItem === item else { return }
            self?.itemFailure(ticket,notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError)
        })
        periodic = av.addPeriodicTimeObserver(forInterval:CMTime(value:1,timescale:4),queue:.main) { _ in refresh() }
        if !paused && initialTime == 0 { av.play() }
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
        guard item.status == .readyToPlay, !waitingForSeek, lastState != 0 else { return }
        let length = item.duration.seconds
        if length.isFinite && length > 0 { duration = length }
        if initialTime > 0 {
            let requested = initialTime
            initialTime = 0
            seek(requested,ticket)
            return
        }
        let t = av.currentTime().seconds
        guard t.isFinite, t >= 0 else { return }
        guard picture?.video.isReadyForDisplay == true else { return }
        if !firstFrame {
            firstFrame = true
            note(ticket,PlaybackMetric(stage:route))
            if switching {
                switching = false
                note(ticket,PlaybackMetric(stage:"FALLBACK"))
            }
            let size = item.presentationSize
            if size.height > 0 && size.width > 0 { aspectChanged?(size.width/size.height) }
            note(ticket,PlaybackMetric(stage:"FIRST_FRAME"))
        }
        if !advanced && t > 0.4 && av.timeControlStatus == .playing {
            advanced = true
            note(ticket,PlaybackMetric(stage:"POSITION",position:Int64(t*1000)))
        }
        if av.timeControlStatus == .playing && Int(t/15) > milestone {
            milestone = Int(t/15)
            note(ticket,PlaybackMetric(stage:"POSITION",position:Int64(t*1000)))
        }
        if paused { emit(ticket,2,t) }
        else if av.timeControlStatus == .playing { emit(ticket,1,t) }
        else if lastState != nil { emit(ticket,3,t) }
    }
    private func emit(_ ticket: Int32, _ state: Int32, _ t: Double) {
        guard token == ticket else { return }
        lastState = state
        host?.receive(token:ticket,video:content,code:state,time:t,duration:duration,index:0,length:0)
    }
    private func seek(_ seconds: Double, _ ticket: Int32) {
        guard let av = player, let item = av.currentItem else { return }
        let time = CMTime(seconds:seconds,preferredTimescale:600)
        guard item.seekableTimeRanges.contains(where:{ CMTimeRangeContainsTime($0.timeRangeValue,time:time) }) else {
            note(ticket,PlaybackMetric(stage:"POSITION",result:"REJECTED"))
            if !paused { av.play() }
            return
        }
        waitingForSeek = true
        av.seek(to:time) { [weak self] done in
            DispatchQueue.main.async {
                guard let self, self.token == ticket, self.player?.currentItem === item else { return }
                self.waitingForSeek = false
                if done { self.lastState = nil }
                if !self.paused { self.player?.play() }
                self.refresh(ticket)
            }
        }
    }
    func send(operation: String, seconds: Double) {
        guard let token else { return }
        switch operation {
        case "pause": paused = true; player?.pause(); refresh(token)
        case "play": paused = false; player?.play()
        case "seek":
            if player?.currentItem == nil { initialTime = max(0,seconds) }
            else { seek(seconds,token) }
        default: break
        }
    }
    func clear() {
        token = nil
        host?.cancelSession()
        delivery?.cancel()
        delivery = nil
        fallback = nil
        switching = false
        releaseItem()
        player = nil
        route = ""
        content = ""
        duration = 0
        initialTime = 0
    }
    private func releaseItem() {
        observations.removeAll()
        for handle in notifications { NotificationCenter.default.removeObserver(handle) }
        notifications.removeAll()
        if let periodic { player?.removeTimeObserver(periodic) }
        periodic = nil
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
        waitingForSeek = false
        lastState = nil
    }
}
