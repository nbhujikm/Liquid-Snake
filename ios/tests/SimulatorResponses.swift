#if SABR_UI_TEST && targetEnvironment(simulator)
import Foundation
import UIKit
import AVFoundation
import LiquidSnakeCore

// UI fixture. Drive the actual MEDIA and CONTROL pipeline without a decoder.
final class SimulatorMovie: NSObject, PlaybackSurface, Mount {
    weak var host:AppleHost?
    var aspectChanged:((CGFloat)->Void)?
    weak var parent:UIView?
    private var token:Int32?
    private var video = ""
    private var playlistIndex:Int32 = 0
    private var position = 3.0
    private var paused = false
    func backgroundReady() -> Bool { false }
    func remoteControls() -> Bool { false }
    func configureMode(mode:String) {}
    func supportsPip() -> Bool { false }
    func pipActive() -> Bool { false }
    func startPip() -> Bool { false }
    func tune(option:String,value:String) -> Bool {
        guard let token,option == "RATE",let rate = Double(value) else { return false }
        host?.playbackOptions(token:token,rate:rate,muted:false,quality:"Авто",audio:"",captions:"",
                              format:"",qualities:[],tracks:[],subtitles:[])
        return true
    }
    func sessionReady(token:Int32,generation:Int64,shortClip:Bool,streams:AppleStreams) {}
    func attach(container:Any) { parent = container as? UIView }
    func detach(container:Any) { parent = nil }
    func clear() { token = nil; parent?.isHidden = true }
    func present(token:Int32,video:String,listId:String,index:Int32,seconds:Double,paused:Bool) {
        self.token = token
        self.video = video
        playlistIndex = index
        self.paused = paused
        DispatchQueue.main.asyncAfter(deadline:.now()+0.4) { [weak self] in
            guard let self, self.token == token else { return }
            if !listId.isEmpty, index == 1, ProcessInfo.processInfo.arguments.contains("-fail-second-track") {
                self.host?.playbackFailure(token:token,reason:"Поток недоступен")
                return
            }
            self.parent?.isHidden = false
            self.host?.frameShown(token:token,video:video)
            self.emit()
        }
    }
    func send(operation:String,seconds:Double) {
        guard let token else { return }
        if operation == "seek" {
            DispatchQueue.main.asyncAfter(deadline:.now()+0.3) { [weak self] in
                guard let self, self.token == token else { return }
                self.position = seconds
                self.emit()
                self.host?.seekResult(token:token,seconds:seconds,actual:seconds,accepted:true)
            }
            return
        }
        paused = operation == "pause"
        emit()
    }
    private func emit() {
        guard let token else { return }
        host?.receive(token:token,video:video,code:paused ? 2 : 1,time:position,duration:30,index:playlistIndex)
    }
}

/// Only linked into the isolated UI test target. No network requests or playback.
func simulatorResponse(_ host:AppleHost, ticket:Int32, url:String, body:String?) {
    if url.contains("/v1/search?") {
        host.failed(ticket:ticket,domain:NSURLErrorDomain,code:Int32(NSURLErrorNotConnectedToInternet),cause:nil)
        return
    }
    if ProcessInfo.processInfo.arguments.contains("-active-short"), body != nil {
        let text:String
        if url.contains("/navigation/resolve_url?") {
            text = #"{"endpoint":{"reelWatchEndpoint":{"params":"seed"}}}"#
        } else if url.contains("/reel/reel_item_watch?") {
            text = #"{"replacementEndpoint":{"reelWatchEndpoint":{"videoId":"SSSSSSSSSSS"}},"sequenceContinuation":"nextReel","playerResponse":{"videoDetails":{"videoId":"SSSSSSSSSSS"}}}"#
        } else if url.contains("/reel/reel_watch_sequence?") {
            text = #"{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"TTTTTTTTTTT"}}}]}"#
        } else if url.contains("/v1/next?") {
            text = #"{"contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[{"videoSecondaryInfoRenderer":{"attributedDescription":{"content":"Short text"},"owner":{"videoOwnerRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"UC1234567890123456789012"}},"title":{"simpleText":"Author"}}}}}]}},"secondaryResults":{"secondaryResults":{"results":[]}}}}}"#
        } else {
            text = #"{"contents":{"richGridRenderer":{"contents":[]}}}"#
        }
        host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
        return
    }
    // Test that the bar can open and fold while waiting for the Shorts page.
    // The real bridge cancels the pending ticket when the application closes.
    if url.contains("/navigation/resolve_url?") { return }
    if ProcessInfo.processInfo.arguments.contains("-playlist-check"),
       url.contains("/v1/browse?") || url.contains("/v1/next?") {
        let text:String
        if url.contains("/v1/browse?") {
            text = #"{"contents":{"richGridRenderer":{"contents":[{"playlistRenderer":{"playlistId":"PLtest","title":{"simpleText":"Test playlist"},"playNavigationEndpoint":{"watchEndpoint":{"playlistId":"PLtest","videoId":"AAAAAAAAAAA","index":0}}}}]}}}"#
        } else {
            let index = body?.contains("BBBBBBBBBBB") == true ? 1 : 0
            let empty = ProcessInfo.processInfo.arguments.contains("-empty-playlist")
            let rows = (empty ? [] : ["AAAAAAAAAAA","BBBBBBBBBBB"]).enumerated().map { n,id in
                #"{"playlistPanelVideoRenderer":{"videoId":"\#(id)","title":{"simpleText":"Track \#(n)"},"selected":\#(n == index),"navigationEndpoint":{"watchEndpoint":{"playlistId":"PLtest","videoId":"\#(id)","index":\#(n)}}}}"#
            }.joined(separator:",")
            text = #"""
            {"contents":{"twoColumnWatchNextResults":{
              "playlist":{"playlist":{"playlistId":"PLtest","title":"Test playlist","totalVideos":2,"currentIndex":\#(index),"contents":[\#(rows)]}},
              "secondaryResults":{"secondaryResults":{"results":[{"compactVideoRenderer":{"videoId":"CCCCCCCCCCC","title":{"simpleText":"Context suggestion"}}}]}}
            }}}
            """#
        }
        host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
        return
    }
    if ProcessInfo.processInfo.arguments.contains("-home-pages"), url.contains("/v1/browse?") {
        let first = body?.contains("page41") == true ? 41 : (body?.contains("page21") == true ? 21 : 1)
        let rows = (first..<(first+20)).map { n in
            #"{"videoRenderer":{"videoId":"\#(String(format:"clip%07d",n))","title":{"simpleText":"Home card \#(n)"}}}"#
        }.joined(separator:",")
        let next = first == 41 ? "" :
            #",{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"page\#(first+20)"}}}}"#
        let text = first == 1
            ? #"{"contents":{"richGridRenderer":{"contents":[\#(rows)\#(next)]}}}"#
            : #"{"onResponseReceivedActions":[{"appendContinuationItemsAction":{"continuationItems":[\#(rows)\#(next)]}}]}"#
        host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
        return
    }
    let text = body == nil
        ? #"{"INNERTUBE_API_KEY":"fixture","INNERTUBE_CLIENT_VERSION":"1"}"#
        : #"{"contents":{"richGridRenderer":{"contents":[]}}}"#
    host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
}

/// A silent local MP4 exercises AVFoundation without OAuth, the provider, or a second decoder.
@MainActor final class SeekFixture: UIViewController {
    private let result = UILabel()
    private var started = false
    private var now:Double { ProcessInfo.processInfo.systemUptime }
    private enum Failure:Error { case encoding, readiness, timeout, wrongPosition }

    override func viewDidAppear(_ animated:Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task {
            do { show(try await run()) }
            catch { show("error \(error)") }
        }
    }

    private func show(_ value:String) {
        result.accessibilityIdentifier = "seek.summary"
        result.text = value
        result.accessibilityLabel = value
        result.frame = view.bounds.insetBy(dx:20,dy:60)
        result.numberOfLines = 0
        result.backgroundColor = .systemBackground
        result.font = .monospacedSystemFont(ofSize:11,weight:.regular)
        view.addSubview(result)
    }

    private func encode(_ url:URL) async throws {
        let writer = try AVAssetWriter(outputURL:url,fileType:.mp4)
        let input = AVAssetWriterInput(mediaType:.video,outputSettings:[
            AVVideoCodecKey:AVVideoCodecType.h264,AVVideoWidthKey:320,AVVideoHeightKey:180,
            AVVideoCompressionPropertiesKey:[AVVideoMaxKeyFrameIntervalKey:24]
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:input,sourcePixelBufferAttributes:[
            kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String:320,kCVPixelBufferHeightKey as String:180
        ])
        guard writer.canAdd(input) else { throw Failure.encoding }
        writer.add(input)
        guard writer.startWriting() else { throw Failure.encoding }
        writer.startSession(atSourceTime:.zero)
        let limit = now+20
        for index in 0..<240 {
            while !input.isReadyForMoreMediaData {
                guard writer.status == .writing && now < limit else { throw Failure.encoding }
                try await Task.sleep(nanoseconds:2_000_000)
            }
            var image:CVPixelBuffer?
            guard let pool = adaptor.pixelBufferPool,
                  CVPixelBufferPoolCreatePixelBuffer(nil,pool,&image) == kCVReturnSuccess,
                  let image else { throw Failure.encoding }
            CVPixelBufferLockBaseAddress(image,[])
            memset(CVPixelBufferGetBaseAddress(image)!,24+Int32(index/2),CVPixelBufferGetDataSize(image))
            CVPixelBufferUnlockBaseAddress(image,[])
            guard adaptor.append(image,withPresentationTime:CMTime(value:Int64(index),timescale:24)) else {
                throw Failure.encoding
            }
        }
        input.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else { throw Failure.encoding }
    }

    private func run() async throws -> String {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+".mp4")
        defer { try? FileManager.default.removeItem(at:url) }
        try await encode(url)
        let item = AVPlayerItem(url:url)
        let output = AVPlayerItemVideoOutput(pixelBufferAttributes:nil)
        item.add(output)
        let av = AVPlayer(playerItem:item)
        let adapter = NativeMovie()
        adapter.bindSeekFixture(av,in:view)
        av.play()
        defer { adapter.clear() }
        let limit = now+15
        while item.status != .readyToPlay || item.seekableTimeRanges.isEmpty || !adapter.fixtureReady {
            guard now < limit && item.status != .failed else { throw Failure.readiness }
            try await Task.sleep(nanoseconds:10_000_000)
        }
        av.pause()
        var summary = [String]()
        let targets = [2.0,8.0,3.5,6.25,1.25]
        for updated in [false,true] {
            var times = [Double](), frames = [Double](), errors = [Double]()
            var cancelled = 0
            for attempt in 0...20 {
                let goal = attempt == 0 ? 5.0 : targets[(attempt-1)%targets.count]
                var completion:Double?
                var position = 0.0
                var accepted = false
                let start = now
                let record:(Bool,Double) -> Void = { [weak self] ok,time in
                    guard let self else { return }
                    completion = (self.now-start)*1000
                    position = time
                    accepted = ok
                }
                if updated {
                    adapter.seekObserved = record
                    adapter.send(operation:"seek",seconds:goal)
                } else {
                    // 933fb97 used AVPlayer's default tolerance and a main-queue completion.
                    av.seek(to:CMTime(seconds:goal,preferredTimescale:600)) { ok in
                        DispatchQueue.main.async { record(ok,av.currentTime().seconds) }
                    }
                }
                while completion == nil {
                    guard now < start+5 else { throw Failure.timeout }
                    try await Task.sleep(nanoseconds:2_000_000)
                }
                var frame:Double?
                while accepted && now < start+0.8 {
                    let time = av.currentTime()
                    var display = CMTime.invalid
                    if output.hasNewPixelBuffer(forItemTime:time),
                       output.copyPixelBuffer(forItemTime:time,itemTimeForDisplay:&display) != nil,
                       abs(display.seconds-time.seconds) <= 0.1 && adapter.fixtureReady {
                        frame = (now-start)*1000
                        break
                    }
                    try await Task.sleep(nanoseconds:4_000_000)
                }
                if attempt == 0 { continue }
                if !accepted { cancelled += 1; continue }
                times.append(completion!)
                if let frame { frames.append(frame) }
                errors.append(abs(position-goal)*1000)
            }
            func stats(_ source:[Double]) -> String {
                let values = source.sorted()
                guard !values.isEmpty else { return "missing" }
                let median = (values[(values.count-1)/2]+values[values.count/2])/2
                let p95 = values[Int(ceil(Double(values.count)*0.95))-1]
                return String(format:"%.2f/%.2f",median,p95)
            }
            let kind = updated ? "adapter" : "default"
            summary.append("\(kind) n=\(times.count) complete=\(stats(times)) sample=\(stats(frames)) samples=\(frames.count) error=\(stats(errors)) cancelled=\(cancelled)")
        }
        var replies = [Double]()
        adapter.seekObserved = { ok,time in if ok { replies.append(time) } }
        for goal in [2.0,8.0,3.5] { adapter.send(operation:"seek",seconds:goal) }
        let end = now+5
        while replies.isEmpty && now < end { try await Task.sleep(nanoseconds:10_000_000) }
        try await Task.sleep(nanoseconds:150_000_000)
        guard replies.count == 1, abs(replies[0]-3.5) < 0.25, av.rate == 0 else { throw Failure.wrongPosition }
        summary.append("burst=\(replies[0]) replies=1 paused")
        return summary.joined(separator:"\n")
    }
}
#endif
