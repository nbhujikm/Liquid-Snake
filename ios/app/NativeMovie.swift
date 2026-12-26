import UIKit
import AVFoundation
import LiquidSnakeCore

private final class Picture: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    var video: AVPlayerLayer { layer as! AVPlayerLayer }
}

// Lifecycle and MEDIA callbacks are serialized on the host's main dispatcher.
// Only SABR loads need a loopback HTTP origin.
final class NativeMovie: NSObject, NativeSurface, Mount {
    weak var host: AppleHost?
    var aspectChanged: ((CGFloat) -> Void)?
    private weak var parent: UIView?
    private var picture: Picture?
    private var origin: LocalHLS?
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
    func sessionReady(token: Int32, generation: Int64, shortClip: Bool, status: Int32, body: String) {
        guard token == self.token else { return }
        attempt = "\(shortClip ? "Short" : "Watch") #\(generation)"

        guard status == 200 else {
            let refusal = (300..<400).contains(status) ? WatchPage.Refusal(rawValue:body) : nil
            fail(token,"YouTube HTTP \(status)" + (refusal.map { " · " + $0.rawValue } ?? ""))
            return
        }
        let id = content
        let report: @Sendable (PlaybackMetric) -> Void = { [weak self] message in
            DispatchQueue.main.async { self?.note(token,message) }
        }
        delivery = Task.detached(priority:.userInitiated) { [weak self] in
            do {
                try Task.checkCancellation()
                let source = try PlaybackSource(videoID:id,html:body)
                try Task.checkCancellation()
                switch source {
                case let .mp4(url,height,length):
                    guard await self?.selectMP4(token,height) == true else { return }
                    let check = try await Self.checkMP4(url)
                    try Task.checkCancellation()
                    await self?.startMP4(token,url,length,check)
                case let .sabr(session):
                    guard let origin = try await self?.prepareHLS(token,session) else { return }
                    try Task.checkCancellation()
                    try await Delivery(session).stream(to:origin,note:report)
                }
            } catch is CancellationError { return }
            catch {
                guard !Task.isCancelled else { return }
                let message = (error as? StreamError)?.description ?? "YouTube: invalid session data"
                let failure = (error as? StreamError)?.metric ?? PlaybackMetric(stage:"PARSE",result:"FAILED")
                await MainActor.run { [weak self] in
                    self?.note(token,failure)
                    self?.fail(token,message)
                }
            }
        }
    }
    @MainActor private func selectMP4(_ ticket: Int32, _ height: Int) -> Bool {
        guard ticket == token, !Task.isCancelled else { return false }
        attempt += " MP4"
        note(ticket,PlaybackMetric(stage:"MP4_CHECK",result:"STARTED"))
        return true
    }
    private static func checkMP4(_ url: URL) async throws -> PlaybackMetric {
        var metric = PlaybackMetric(stage:"MP4_CHECK")
        try Task.checkCancellation()
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 8
        let session = URLSession(configuration:config,delegate:RedirectGuard(),delegateQueue:nil)
        defer { session.invalidateAndCancel() }
        do {
            let (stream,response) = try await session.bytes(for:MP4Header.request(url))
            defer { stream.task.cancel() }
            metric.http = (response as? HTTPURLResponse)?.statusCode ?? 0
            metric.declared = (response as? HTTPURLResponse)?.value(forHTTPHeaderField:"Content-Length").flatMap { Int64($0) } ?? -1
            metric.body = "UNREAD"
            let status = try MP4Header.status(response)
            metric.body = "PARTIAL"
            metric.received = 0
            var prefix = [UInt8]()
            for try await byte in stream {
                try Task.checkCancellation()
                metric.received += 1
                prefix.append(byte)
                if prefix.count == MP4Header.size { break }
            }
            try Task.checkCancellation()
            try MP4Header.validate(prefix,status:status)
            metric.processed = Int64(prefix.count)
            return metric
        } catch {
            try Task.checkCancellation()
            metric.result = "FAILED"
            if let failure = error as? StreamError { throw StreamError(failure.description,metric:metric) }
            metric.capture(error as NSError)
            throw StreamError("GET · ошибка сети \((error as NSError).code)",metric:metric)
        }
    }
    @MainActor private func startMP4(_ ticket: Int32, _ url: URL, _ length: Double, _ check: PlaybackMetric) {
        guard ticket == token, !Task.isCancelled else { return }
        duration = length
        note(ticket,check)
        var options: [String:Any] = [AVURLAssetHTTPCookiesKey:[HTTPCookie]()]
        if #available(iOS 17.0, *) { options[AVURLAssetOverrideMIMETypeKey] = "video/mp4" }
        let asset = AVURLAsset(url:url,options:options)
        start(ticket,AVPlayerItem(asset:asset),"MP4")
    }
    @MainActor private func prepareHLS(_ ticket: Int32, _ session: SabrSession) throws -> LocalHLS? {
        guard ticket == token, !Task.isCancelled else { return nil }
        attempt += " SABR"
        let server: LocalHLS
        do {
            server = try LocalHLS(ready:{ [weak self] url in
                DispatchQueue.main.async {
                    guard let self, ticket == self.token else { return }
                    self.start(ticket,AVPlayerItem(url:url),"HLS fMP4")
                }
            },error:{ [weak self] failure in
                DispatchQueue.main.async { self?.fail(ticket,failure.description) }
            })
        } catch { throw StreamError("HLS: listener initialization failed") }
        origin = server
        duration = session.video.duration
        note(ticket,PlaybackMetric(stage:"LOCAL_HLS",result:"STARTED"))
        return server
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
    private func start(_ ticket: Int32, _ item: AVPlayerItem, _ format: String) {
        guard token == ticket, player == nil else { return }
        let av = AVPlayer(playerItem:item)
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
        let refresh: @Sendable () -> Void = { [weak self] in
            DispatchQueue.main.async { self?.refresh(ticket) }
        }
        observations = [
            item.observe(\.status,options:[.initial,.new]) { _,_ in refresh() },
            av.observe(\.timeControlStatus,options:[.new]) { _,_ in refresh() },
            view.video.observe(\.isReadyForDisplay,options:[.new]) { _,_ in refresh() }
        ]
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName:.AVPlayerItemDidPlayToEndTime,object:item,queue:.main) { [weak self] _ in
            guard let self, self.token == ticket, self.firstFrame else { return }
            self.note(ticket,PlaybackMetric(stage:"END"))
            self.emit(ticket,0,self.duration)
        })
        notifications.append(center.addObserver(forName:.AVPlayerItemFailedToPlayToEndTime,object:item,queue:.main) { [weak self] notification in
            self?.itemFailure(ticket,notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError)
        })
        periodic = av.addPeriodicTimeObserver(forInterval:CMTime(value:1,timescale:4),queue:.main) { _ in refresh() }
        if !paused && initialTime == 0 { av.play() }
    }
    private func itemFailure(_ ticket: Int32, _ error: NSError?) {
        guard token == ticket else { return }
        var metric = PlaybackMetric(stage:"AVPLAYER",result:"FAILED")
        metric.capture(error)
        if let status = player?.currentItem?.errorLog()?.events.last(where:{ (400...599).contains($0.errorStatusCode) })?.errorStatusCode {
            metric.http = status
            note(ticket,metric)
            fail(ticket,"AVPlayer · HTTP \(status)")
        } else {
            note(ticket,metric)
            var reason = error.map { "AVPlayer · \($0.code)" } ?? "AVPlayer · код неизвестен"
            if error?.domain == AVFoundationErrorDomain && error?.code == AVError.Code.fileFormatNotRecognized.rawValue {
                reason += " · формат не распознан"
            }
            if let cause = error?.userInfo[NSUnderlyingErrorKey] as? NSError {
                reason += " · вложенная ошибка \(cause.code)"
            }
            fail(ticket,reason)
        }
    }
    private func refresh(_ ticket: Int32) {
        guard ticket == token, let av = player, let item = av.currentItem else { return }
        if item.status == .failed || av.status == .failed {
            itemFailure(ticket,(item.error ?? av.error) as NSError?)
            return
        }
        guard item.status == .readyToPlay, !waitingForSeek, lastState != 0 else { return }
        if origin == nil {
            let length = item.duration.seconds
            if length.isFinite && length > 0 { duration = length }
        }
        if initialTime > 0 {
            let requested = initialTime
            initialTime = 0
            seek(requested,ticket)
            return
        }
        let t = av.currentTime().seconds
        guard t.isFinite, t >= 0 else { return }
        origin?.setPosition(t)
        guard picture?.video.isReadyForDisplay == true else { return }
        if !firstFrame {
            firstFrame = true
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
                guard let self, self.token == ticket else { return }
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
        case "seek": seek(seconds,token)
        default: break
        }
    }
    func clear() {
        token = nil
        host?.cancelSession()
        delivery?.cancel()
        delivery = nil
        observations.removeAll()
        for handle in notifications { NotificationCenter.default.removeObserver(handle) }
        notifications.removeAll()
        if let periodic { player?.removeTimeObserver(periodic) }
        periodic = nil
        player?.pause()
        player?.currentItem?.cancelPendingSeeks()
        player?.replaceCurrentItem(with:nil)
        player = nil
        picture?.video.player = nil
        picture?.removeFromSuperview()
        picture = nil
        parent?.isHidden = true
        origin?.stop()
        origin = nil
        firstFrame = false
        advanced = false
        milestone = 0
        waitingForSeek = false
        lastState = nil
        content = ""
        duration = 0
    }
}
