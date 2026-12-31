import Foundation
import MediaPlayer
import UIKit
import LiquidSnakeCore

/// Metadata follows the confirmed session, including when another tab owns the visible feed.
final class SystemPlayback {
    private let remote = MPRemoteCommandCenter.shared()
    private let info = MPNowPlayingInfoCenter.default()
    private var handlers: [(MPRemoteCommand,Any)] = []
    private var page: ApplePage?
    private var background = false
    private var session = ""
    private var title = ""
    private var author = ""
    private var imageURL = ""
    private var artwork: MPMediaItemArtwork?
    private var task: URLSessionDataTask?
    private var seconds = 0.0
    private var publishedAt = 0.0
    private var publishedSeconds = 0.0
    private let send: (AppleItem,Double) -> Void
    private var images: URLSession?
    private func imageSession() -> URLSession {
        if let images { return images }
        let options = URLSessionConfiguration.ephemeral
        options.httpShouldSetCookies = false
        options.httpCookieStorage = nil
        options.timeoutIntervalForRequest = 8
        let session = URLSession(configuration:options,delegate:RedirectGuard(),delegateQueue:nil)
        images = session
        return session
    }

    init(send: @escaping (AppleItem,Double) -> Void) {
        self.send = send
    }

    func setBackground(_ value:Bool) {
        guard background != value else { return }
        background = value
        if let page { configureCommands(page); publish() }
    }

    private func configureCommands(_ next:ApplePage) {
        if handlers.isEmpty { installCommands() }
        func has(_ name:String) -> Bool {
            next.pendingKey.isEmpty && next.items.contains { $0.group == "PLAYER" && $0.action == name }
        }
        remote.playCommand.isEnabled = next.paused && has("RESUME")
        remote.pauseCommand.isEnabled = next.playing && has("PAUSE")
        remote.togglePlayPauseCommand.isEnabled = remote.playCommand.isEnabled || remote.pauseCommand.isEnabled
        remote.changePlaybackPositionCommand.isEnabled = has("SEEK")
        remote.skipForwardCommand.isEnabled = has("SEEK")
        remote.skipBackwardCommand.isEnabled = has("SEEK")
        remote.nextTrackCommand.isEnabled = has("NEXT")
        remote.previousTrackCommand.isEnabled = has("PREVIOUS")
    }

    private func installCommands() {
        remote.skipForwardCommand.preferredIntervals = [10]
        remote.skipBackwardCommand.preferredIntervals = [10]
        bind(remote.skipForwardCommand,"FORWARD")
        bind(remote.skipBackwardCommand,"BACKWARD")
        bind(remote.nextTrackCommand,"NEXT")
        bind(remote.previousTrackCommand,"PREVIOUS")
        bind(remote.pauseCommand,"PAUSE")
        bind(remote.playCommand,"RESUME")
        bind(remote.togglePlayPauseCommand,"TOGGLE")
        bind(remote.changePlaybackPositionCommand,"SEEK")
    }

    private func bind(_ command:MPRemoteCommand,_ action:String) {
        command.isEnabled = false
        let owner = session
        let handler = command.addTarget { [weak self] event -> MPRemoteCommandHandlerStatus in
            let handle = { () -> MPRemoteCommandHandlerStatus in
                guard let self = self, self.session == owner, let page = self.page, self.session == page.sessionKey,
                      page.pendingKey.isEmpty else { return .noSuchContent }
                let skip = action == "FORWARD" || action == "BACKWARD"
                let key = skip ? "SEEK" : action == "TOGGLE" ? (page.playing ? "PAUSE" : "RESUME") : action
                guard let item = page.items.first(where:{ $0.action == key && $0.group == "PLAYER" }),
                      key != "RESUME" || page.paused else { return .commandFailed }
                var value = 0.0
                if key == "SEEK" {
                    if let change = event as? MPChangePlaybackPositionCommandEvent {
                        value = change.positionTime
                    } else if let change = event as? MPSkipIntervalCommandEvent, skip {
                        value = min(page.duration,max(0,self.seconds + (action == "FORWARD" ? change.interval : -change.interval)))
                    } else { return .commandFailed }
                    guard value.isFinite, value >= 0, value <= page.duration else { return .commandFailed }
                }
                self.send(item,value)
                return .success
            }
            return Thread.isMainThread ? handle() : DispatchQueue.main.sync(execute:handle)
        }
        handlers.append((command,handler))
    }

    func update(_ next:ApplePage) {
        guard !next.sessionKey.isEmpty, next.pendingKey.isEmpty, !next.ended else {
            if !session.isEmpty { reset() }
            return
        }
        let changed = session != next.sessionKey
        if changed {
            withdraw()
            task?.cancel()
            session = next.sessionKey
            title = ""
            author = ""
            imageURL = ""
            artwork = nil
            seconds = next.elapsed
        }
        let previous = page
        page = next
        configureCommands(next)
        let oldTitle = title, oldAuthor = author
        let card = next.current?.key == next.activeKey ? next.current : next.rows.first { $0.key == next.activeKey }
        if let card = card {
            if !card.title.isEmpty { title = card.title }
            if !card.author.isEmpty { author = card.author }
            if !card.imageURL.isEmpty && card.imageURL != imageURL { fetchCover(card.imageURL) }
        }
        if changed || title != oldTitle || author != oldAuthor || previous?.playing != next.playing ||
            previous?.playerMenu.rate != next.playerMenu.rate || previous?.duration != next.duration || previous?.buffering != next.buffering {
            publish()
        }
    }

    private func fetchCover(_ source:String) {
        guard let url = URL(string:source),url.scheme == "https",url.user == nil,url.password == nil,
              let host = url.host?.lowercased(),host.hasSuffix(".ytimg.com") || host.hasSuffix(".ggpht.com") else { return }
        task?.cancel()
        imageURL = source
        let owner = session
        task = imageSession().dataTask(with:url) { [weak self] data,response,_ in
            guard (response as? HTTPURLResponse)?.statusCode == 200, let data = data, data.count < 4000000,
                  let cover = UIImage(data:data), cover.size.width > 0, cover.size.height > 0 else { return }
            DispatchQueue.main.async {
                guard let self = self, self.session == owner, self.imageURL == source else { return }
                self.artwork = MPMediaItemArtwork(boundsSize:cover.size) { _ in cover }
                self.publish()
            }
        }
        task?.resume()
    }

    func position(_ value:Double) {
        guard let page = page, value.isFinite, value >= 0, page.pendingKey.isEmpty else { return }
        seconds = value
        let delta = ProcessInfo.processInfo.systemUptime - publishedAt
        let expected = publishedSeconds + (page.playing ? delta * page.playerMenu.rate : 0)
        if abs(value-expected) > 1.5 || (!page.playing && value != publishedSeconds) { publish() }
    }

    private func publish() {
        guard let page = page, page.pendingKey.isEmpty else { return }
        var fields: [String:Any] = [
            MPMediaItemPropertyTitle:title.isEmpty ? "Liquid Snake" : title,
            MPMediaItemPropertyArtist:author,
            MPNowPlayingInfoPropertyMediaType:MPNowPlayingInfoMediaType.video.rawValue,
            MPNowPlayingInfoPropertyElapsedPlaybackTime:seconds,
            MPNowPlayingInfoPropertyPlaybackRate:page.playing && !page.buffering ? page.playerMenu.rate : 0.0
        ]
        if page.duration > 0 { fields[MPMediaItemPropertyPlaybackDuration] = page.duration }
        if let art = artwork { fields[MPMediaItemPropertyArtwork] = art }
        publishedSeconds = seconds
        publishedAt = ProcessInfo.processInfo.systemUptime
        info.nowPlayingInfo = fields
    }

    private func reset() {
        task?.cancel()
        task = nil
        page = nil
        session = ""
        artwork = nil
        title = ""
        author = ""
        imageURL = ""
        withdraw()
    }

    private func withdraw() {
        guard !handlers.isEmpty else { return }
        for (command,handler) in handlers {
            command.isEnabled = false
            command.removeTarget(handler)
        }
        handlers.removeAll()
        info.nowPlayingInfo = nil
    }

    deinit {
        reset()
        images?.invalidateAndCancel()
    }
}
