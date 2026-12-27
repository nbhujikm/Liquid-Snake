#if SABR_UI_TEST && targetEnvironment(simulator)
import Foundation
import UIKit
import LiquidSnakeCore

// UI fixture. Drive the actual MEDIA and CONTROL pipeline without a decoder.
final class SimulatorMovie: NSObject, PlaybackSurface, Mount {
    weak var host:AppleHost?
    var aspectChanged:((CGFloat)->Void)?
    weak var parent:UIView?
    private var token:Int32?
    private var video = ""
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
    func prepare(video:String,image:String) {}
    func sessionReady(token:Int32,generation:Int64,shortClip:Bool,streams:AppleStreams) {}
    func attach(container:Any) { parent = container as? UIView }
    func detach(container:Any) { parent = nil }
    func clear() { token = nil; parent?.isHidden = true }
    func present(token:Int32,video:String,listId:String,index:Int32,seconds:Double,paused:Bool) {
        self.token = token
        self.video = video
        self.paused = paused
        DispatchQueue.main.asyncAfter(deadline:.now()+0.4) { [weak self] in
            guard let self, self.token == token else { return }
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
        host?.receive(token:token,video:video,code:paused ? 2 : 1,time:position,duration:30,index:0,length:0)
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
    if ProcessInfo.processInfo.arguments.contains("-home-pages"), url.contains("/v1/browse?") || url.contains("/v1/next?") {
        let more = body?.contains("page21") == true
        let fresh = url.contains("/v1/next?")
        let first = fresh ? 41 : (more ? 21 : 1)
        let rows = (first..<(first+20)).map { n in
            #"{"videoRenderer":{"videoId":"\#(String(format:"clip%07d",n))","title":{"simpleText":"Home card \#(n)"}}}"#
        }.joined(separator:",")
        let text = fresh
            ? #"{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{"results":[\#(rows)]}}}}}"#
            : more
            ? #"{"onResponseReceivedActions":[{"appendContinuationItemsAction":{"continuationItems":[\#(rows)]}}]}"#
            : #"{"contents":{"richGridRenderer":{"contents":[\#(rows),{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"page21"}}}}]}}}"#
        host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
        return
    }
    let text = body == nil
        ? #"{"INNERTUBE_API_KEY":"fixture","INNERTUBE_CLIENT_VERSION":"1"}"#
        : #"{"contents":{"richGridRenderer":{"contents":[]}}}"#
    host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
}
#endif
