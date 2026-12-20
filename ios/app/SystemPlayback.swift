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
    private lazy var images: URLSession = {
        let options = URLSessionConfiguration.ephemeral
        options.httpShouldSetCookies = false
        options.httpCookieStorage = nil
        options.timeoutIntervalForRequest = 8
        return URLSession(configuration:options,delegate:RedirectGuard(),delegateQueue:nil)
    }()

    init(send: @escaping (AppleItem,Double) -> Void) {
        self.send = send
    }

    func setBackground(_ value:Bool) {
        guard background != value else { return }
        background = value
        if value {
            if let page = page {
                configureCommands(page)
                publish()
            }
        } else {
            withdraw()
        }
    }

    private func configureCommands(_ next:ApplePage) {
        guard background else { return }
        if handlers.isEmpty { installCommands() }
        func has(_ name:String) -> Bool {
            next.pendingKey.isEmpty && next.items.contains { $0.group == "PLAYER" && $0.action == name }
        }
        remote.playCommand.isEnabled = next.paused && has("RESUME")
        remote.pauseCommand.isEnabled = next.playing && has("PAUSE")
        remote.togglePlayPauseCommand.isEnabled = remote.playCommand.isEnabled || remote.pauseCommand.isEnabled
        remote.changePlaybackPositionCommand.isEnabled = has("SEEK")
    }

    private func installCommands() {
        bind(remote.pauseCommand,"PAUSE")
        bind(remote.playCommand,"RESUME")
        bind(remote.togglePlayPauseCommand,"TOGGLE")
        bind(remote.changePlaybackPositionCommand,"SEEK")
    }

    private func bind(_ command:MPRemoteCommand,_ action:String) {
        command.isEnabled = false
        let handler = command.addTarget { [weak self] event -> MPRemoteCommandHandlerStatus in
            let handle = { () -> MPRemoteCommandHandlerStatus in
                guard let self = self, self.background, let page = self.page, self.session == page.sessionKey,
                      page.pendingKey.isEmpty else { return .noSuchContent }
                let key = action == "TOGGLE" ? (page.playing ? "PAUSE" : "RESUME") : action
                guard let item = page.items.first(where:{ $0.action == key && $0.group == "PLAYER" }),
                      key != "RESUME" || page.paused else { return .commandFailed }
                let value = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime ?? 0
                guard value.isFinite, value >= 0, value <= page.duration else { return .commandFailed }
                self.send(item,value)
                return .success
            }
            return Thread.isMainThread ? handle() : DispatchQueue.main.sync(execute:handle)
        }
        handlers.append((command,handler))
    }

    func update(_ next:ApplePage) {
        guard !next.sessionKey.isEmpty else {
            if !session.isEmpty { reset() }
            return
        }
        let changed = session != next.sessionKey
        if changed {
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
            previous?.duration != next.duration || previous?.buffering != next.buffering {
            publish()
        }
    }

    private func fetchCover(_ source:String) {
        guard let url = URL(string:source),url.scheme == "https",url.user == nil,url.password == nil,
              let host = url.host?.lowercased(),host.hasSuffix(".ytimg.com") || host.hasSuffix(".ggpht.com") else { return }
        task?.cancel()
        imageURL = source
        let owner = session
        task = images.dataTask(with:url) { [weak self] data,response,_ in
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
        guard background else { return }
        let delta = ProcessInfo.processInfo.systemUptime - publishedAt
        let expected = publishedSeconds + (page.playing ? delta : 0)
        if abs(value-expected) > 1.5 || (!page.playing && value != publishedSeconds) { publish() }
    }

    private func publish() {
        guard background, let page = page, page.pendingKey.isEmpty else { return }
        var fields: [String:Any] = [
            MPMediaItemPropertyTitle:title.isEmpty ? "Liquid Snake" : title,
            MPMediaItemPropertyArtist:author,
            MPNowPlayingInfoPropertyMediaType:MPNowPlayingInfoMediaType.video.rawValue,
            MPNowPlayingInfoPropertyElapsedPlaybackTime:seconds,
            MPNowPlayingInfoPropertyPlaybackRate:page.playing && !page.buffering ? 1.0 : 0.0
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

    deinit { reset() }
}
