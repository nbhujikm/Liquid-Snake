import Foundation
import UIKit
import LiquidSnakeCore

// A distinct application lifetime. This adapter has no network, Google, disk,
// audio session or AVPlayer. All commands still go through AppleScreen and CONTROL.
final class InterfaceEmulator: NSObject, AppleServices, PlaybackSurface, Mount {
    private let screen = Screen()
    private var host: AppleHost?
    private weak var parent: UIView?
    private var values = [String:String]()
    private var pending = [Int32:DispatchWorkItem]()
    private var timer: Timer?
    private var token: Int32?
    private var video = ""
    private var time = 0.0
    private var paused = false
    private var speed = 1.0
    private var muted = false
    private var quality = "Авто"
    private var audio = "Русский"
    private var captions = ""
    private var closeAction: (() -> Void)?
    private let exit = UIButton(type:.system)
    private let image = UIImageView()

    func open(over owner:Screen, onExit:@escaping () -> Void) {
        guard host == nil else { return }
        let instance = AppleHost(services:self,surface:self,mount:self,display:screen)
        host = instance
        closeAction = onExit
        screen.ui = instance.screen
        screen.setupEmulator(active:true,action:onExit)
        owner.addChild(screen)
        screen.view.frame = owner.view.bounds
        screen.view.autoresizingMask = [.flexibleWidth,.flexibleHeight]
        owner.view.addSubview(screen.view)
        screen.didMove(toParent:owner)
        owner.view.subviews.filter { $0 !== screen.view }.forEach { $0.accessibilityElementsHidden = true }

        var config = UIButton.Configuration.tinted()
        config.title = "Демо"
        config.image = UIImage(systemName:"xmark.circle.fill")
        config.imagePadding = 5
        config.cornerStyle = .capsule
        config.baseForegroundColor = .white
        config.background.backgroundColor = UIColor.black.withAlphaComponent(0.72)
        exit.configuration = config
        exit.accessibilityLabel = "Выйти из эмулятора"
        exit.accessibilityIdentifier = "emulator.exit"
        exit.addTarget(self,action:#selector(leave),for:.touchUpInside)
        exit.frame = CGRect(x:max(8,owner.view.bounds.width-116),
                            y:owner.view.safeAreaInsets.top+67,width:105,height:44)
        exit.autoresizingMask = [.flexibleLeftMargin,.flexibleBottomMargin]
        exit.addGestureRecognizer(UIPanGestureRecognizer(target:self,action:#selector(moveExit(_:))))
        screen.view.addSubview(exit)
        instance.start()
        UIAccessibility.post(notification:.screenChanged,argument:exit)
    }
    @objc private func leave() { closeAction?() }
    @objc private func moveExit(_ recognizer:UIPanGestureRecognizer) {
        let frame = screen.view.safeAreaLayoutGuide.layoutFrame
        let delta = recognizer.translation(in:screen.view)
        exit.center = CGPoint(x:min(frame.maxX-54,max(frame.minX+54,exit.center.x+delta.x)),
                              y:min(frame.maxY-23,max(frame.minY+23,exit.center.y+delta.y)))
        recognizer.setTranslation(.zero,in:screen.view)
    }
    func foreground(_ active:Bool) { host?.foreground(active:active) }
    func close() {
        closeAction = nil
        pending.values.forEach { $0.cancel() }
        pending.removeAll()
        clear()
        let owner = screen.parent
        screen.willMove(toParent:nil)
        screen.view.removeFromSuperview()
        screen.removeFromParent()
        owner?.view.subviews.forEach { $0.accessibilityElementsHidden = false }
        host?.close()
        host = nil
        screen.ui = nil
        UIAccessibility.post(notification:.screenChanged,argument:nil)
    }

    func read(key:String) -> String? { values[key] }
    func save(key:String,value:String) { values[key] = value }
    func cancel(ticket:Int32) { pending.removeValue(forKey:ticket)?.cancel() }
    func fetch(ticket:Int32,url:String,headers:[String:String],body:String?) {
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.pending.removeValue(forKey:ticket) != nil else { return }
            let text = DemoLibrary.response(url,body)
            let size = Int64(text.utf8.count)
            self.host?.response(ticket:ticket,status:200,text:text,declared:size,received:size)
        }
        pending[ticket] = work
        DispatchQueue.main.asyncAfter(deadline:.now()+0.14,execute:work)
    }

    func attach(container:Any) {
        guard let view = container as? UIView else { return }
        parent = view
        image.frame = view.bounds
        image.autoresizingMask = [.flexibleWidth,.flexibleHeight]
        image.contentMode = .scaleAspectFill
        image.clipsToBounds = true
        view.addSubview(image)
        view.isHidden = token == nil
    }
    func detach(container:Any) {
        guard let view = container as? UIView, view === parent else { return }
        image.removeFromSuperview()
        parent = nil
    }
    func backgroundReady() -> Bool { false }
    func remoteControls() -> Bool { false }
    func configureMode(mode:String) {}
    func supportsPip() -> Bool { false }
    func pipActive() -> Bool { false }
    func startPip() -> Bool { false }
    func prepare(video:String,image:String) {}
    func sessionReady(token:Int32,generation:Int64,shortClip:Bool,streams:AppleStreams) {}
    func tune(option:String,value:String) -> Bool {
        guard token != nil else { return false }
        switch option {
        case "RATE": guard let rate = Double(value), rate > 0 else { return false }; speed = rate
        case "MUTE": muted = value == "true"
        case "QUALITY": quality = value
        case "AUDIO_TRACK": audio = value
        case "CAPTIONS": captions = value
        default: return false
        }
        options()
        return true
    }
    private func options() {
        guard let token else { return }
        host?.playbackOptions(token:token,rate:speed,muted:muted,quality:quality,audio:audio,
            captions:captions,format:"Демо",qualities:["Авто","720p","1080p"],
            tracks:["Русский","English"],subtitles:["Русский","English"])
    }
    func present(token:Int32,video:String,listId:String,index:Int32,seconds:Double,paused:Bool) {
        clear()
        self.token = token
        self.video = video
        self.time = seconds
        self.paused = paused
        image.image = DemoLibrary.art(video)
        DispatchQueue.main.asyncAfter(deadline:.now()+0.32) { [weak self] in
            guard let self, self.token == token else { return }
            self.parent?.isHidden = false
            self.host?.frameShown(token:token,video:video)
            self.emit()
            guard self.token == token else { return }
            self.options()
            self.timer = Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { [weak self] timer in
                guard let self, self.token == token else { timer.invalidate(); return }
                guard !self.paused else { return }
                self.time += 0.25*self.speed
                if self.time >= self.duration {
                    self.paused = true
                    self.time = self.duration
                    self.emit(ended:true)
                } else { self.emit() }
            }
        }
    }
    private var duration:Double { video.hasPrefix("short") ? 42 : 315 }
    private func emit(ended:Bool = false) {
        guard let token else { return }
        host?.receive(token:token,video:video,code:ended ? 0 : (paused ? 2 : 1),time:time,duration:duration,index:0,length:0)
    }
    func send(operation:String,seconds:Double) {
        guard let token else { return }
        switch operation {
        case "pause": paused = true
        case "play": paused = false
        case "seek":
            time = max(0,min(duration,seconds))
            host?.seekResult(token:token,seconds:seconds,actual:time,accepted:true)
        default: return
        }
        emit()
    }
    func clear() {
        timer?.invalidate()
        timer = nil
        token = nil
        parent?.isHidden = true
        image.image = nil
    }
}

// Normalized by the same parsers as production. No external requests are made.
enum DemoLibrary {
    private static let titles = ["Над облаками","Северное сияние","Город у моря","Ритм большого города",
                                 "За горизонтом","Тихий океан","Ночной поезд","Среди вершин"]
    private static let channel = "UC1234567890123456789012"
    private static func id(_ n:Int,_ short:Bool) -> String {
        (short ? "short" : "video") + String(format:"%06d",n)
    }
    private static func name(_ n:Int) -> String { titles[n % titles.count] }
    private static func tile(_ n:Int,_ short:Bool = false) -> String {
        let key = id(n,short)
        let title = name(n)
        if short {
            return #"{"reelItemRenderer":{"videoId":"\#(key)","headline":{"simpleText":"\#(title)"},"navigationEndpoint":{"reelWatchEndpoint":{"videoId":"\#(key)","sequenceParams":"demo"}}}}"#
        }
        return #"{"videoRenderer":{"videoId":"\#(key)","title":{"simpleText":"\#(title) · Выпуск \#(n+1)"},"ownerText":{"runs":[{"text":"Демо-студия","navigationEndpoint":{"browseEndpoint":{"browseId":"\#(channel)"}}}]}}}"#
    }
    static func response(_ url:String,_ data:String?) -> String {
        guard let data else { return #"{"INNERTUBE_API_KEY":"demo","INNERTUBE_CLIENT_VERSION":"1"}"# }
        if url.contains("/navigation/resolve_url?") {
            return #"{"endpoint":{"reelWatchEndpoint":{"params":"demo","sequenceParams":"demo"}}}"#
        }
        if url.contains("/reel/reel_item_watch?") {
            return #"{"replacementEndpoint":{"reelWatchEndpoint":{"videoId":"short000000"}},"sequenceContinuation":"more","playerResponse":{"videoDetails":{"videoId":"short000000","title":"Над облаками","author":"Демо-студия","channelId":"\#(channel)"}}}"#
        }
        if url.contains("/reel/reel_watch_sequence?") {
            let rows = (1...16).map { n in
                #"{"command":{"reelWatchEndpoint":{"videoId":"\#(id(n,true))","unserializedPrefetchData":{"playerResponse":{"videoDetails":{"title":"\#(name(n))","author":"Демо-студия","channelId":"\#(channel)"}}}}}}"#
            }.joined(separator:",")
            return #"{"entries":[\#(rows)]}"#
        }
        if data.contains("demo-comments") {
            return #"{"continuationContents":{"itemSectionContinuation":{"contents":[{"commentRenderer":{"commentId":"demo1","authorText":{"simpleText":"Алексей"},"contentText":{"simpleText":"Красивый вид на рассвете!"}}},{"commentRenderer":{"commentId":"demo2","authorText":{"simpleText":"Анна"},"contentText":{"simpleText":"Хочу увидеть продолжение."}}}]}}}"#
        }
        let next = data.contains("demo-21")
        let start = next ? 20 : 0
        let rows = (start..<(start+20)).map { tile($0) }.joined(separator:",")
        if url.contains("/v1/search?") {
            return #"{"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[\#(rows)]}}}}}"#
        }
        if url.contains("/v1/next?") {
            return #"{"contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[{"itemSectionRenderer":{"sectionIdentifier":"comment-item-section","contents":[{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"demo-comments"}}}}]}},{"videoSecondaryInfoRenderer":{"attributedDescription":{"content":"Здесь можно проверить жесты, меню и переходы. Перемотайте ролик, откройте комментарии или страницу автора. Все данные этого экрана демонстрационные."},"owner":{"videoOwnerRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"\#(channel)"}},"title":{"simpleText":"Демо-студия"}}}}}]}},"secondaryResults":{"secondaryResults":{"results":[\#(rows)]}}}}}"#
        }
        if data.contains(channel) {
            let clips = (0..<12).map { tile($0,true) }.joined(separator:",")
            let showClips = data.contains("demo-clips")
            return #"{"metadata":{"channelMetadataRenderer":{"externalId":"\#(channel)","title":"Демо-студия","description":"Путешествия и городские истории"}},"contents":{"twoColumnBrowseResultsRenderer":{"tabs":[{"tabRenderer":{"title":"Видео","selected":\#(!showClips),"endpoint":{"browseEndpoint":{"browseId":"\#(channel)","params":"demo-videos","canonicalBaseUrl":"/@demo/videos"}},"content":{"richGridRenderer":{"contents":[\#(rows)]}}}},{"tabRenderer":{"title":"Shorts","selected":\#(showClips),"endpoint":{"browseEndpoint":{"browseId":"\#(channel)","params":"demo-clips","canonicalBaseUrl":"/@demo/shorts"}},"content":{"richGridRenderer":{"contents":[\#(clips)]}}}}]}}}"#
        }
        if next {
            return #"{"onResponseReceivedActions":[{"appendContinuationItemsAction":{"continuationItems":[\#(rows)]}}]}"#
        }
        return #"{"contents":{"richGridRenderer":{"contents":[\#(rows),{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"demo-21"}}}}]}}}"#
    }

    static func art(_ key:String) -> UIImage {
        let index = Int(key.suffix(6)) ?? 0
        let colors:[UIColor] = [.systemIndigo,.systemTeal,.systemOrange,.systemPink,.systemBlue,.systemGreen]
        let symbols = ["cloud.sun.fill","moon.stars.fill","sailboat.fill","building.2.fill","sunset.fill","water.waves","tram.fill","mountain.2.fill"]
        let size = key.hasPrefix("short") ? CGSize(width:480,height:900) : CGSize(width:800,height:450)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size:size,format:format).image { context in
            let painter = context.cgContext
            let palette = [colors[index % colors.count].cgColor,UIColor(white:0.06,alpha:1).cgColor] as CFArray
            if let gradient = CGGradient(colorsSpace:CGColorSpaceCreateDeviceRGB(),colors:palette,locations:nil) {
                painter.drawLinearGradient(gradient,start:.zero,end:CGPoint(x:size.width,y:size.height),options:[])
            }
            let symbol = UIImage(systemName:symbols[index % symbols.count]) ?? UIImage(systemName:"sparkles")
            symbol?.withTintColor(.white,renderingMode:.alwaysOriginal).draw(in:CGRect(x:size.width/2-64,y:size.height*0.32-50,width:128,height:100))
            let style:[NSAttributedString.Key:Any] = [.font:UIFont.systemFont(ofSize:33,weight:.bold),.foregroundColor:UIColor.white]
            let label = name(index) as NSString
            label.draw(at:CGPoint(x:(size.width-label.size(withAttributes:style).width)/2,y:size.height*0.64),withAttributes:style)
        }
    }
}
