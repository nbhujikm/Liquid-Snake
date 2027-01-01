import Foundation

struct PlaybackHistoryEntry: Codable, Equatable, Sendable {
    let videoId: String
    let title: String
    let channelName: String
    let thumbnailURL: URL?
    let positionSeconds: Double
    let durationSeconds: Double
    let updatedAt: Date
    let isShort: Bool

    var isCompleted: Bool {
        durationSeconds.isFinite && durationSeconds > 0 && positionSeconds.isFinite &&
            positionSeconds >= durationSeconds * 0.95
    }
    var progress: Double {
        guard positionSeconds.isFinite, positionSeconds >= 5,
              durationSeconds.isFinite, durationSeconds > 0 else { return 0 }
        return min(1,positionSeconds / durationSeconds)
    }
    var resumePosition: Double? {
        guard positionSeconds > 5, progress > 0, !isCompleted else { return nil }
        return max(0,positionSeconds - 2)
    }
    fileprivate var valid: Bool {
        !videoId.isEmpty && positionSeconds.isFinite && positionSeconds >= 0 &&
            durationSeconds.isFinite && durationSeconds > 0
    }
}

// No periodic writes. File access, indexing and JSON conversion are isolated here.
actor PlaybackHistoryStore {
    static let limit = 1000
    private let file: URL
    private var loaded = false
    private var rows: [PlaybackHistoryEntry] = []
    private var index: [String:Double] = [:]

    init(directory: URL = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]) {
        file = directory.appendingPathComponent("playback_history.json")
    }

    private func install(_ values:[PlaybackHistoryEntry]) {
        rows = values
        index = Dictionary(uniqueKeysWithValues:values.map { ($0.videoId,$0.progress) })
        loaded = true
    }

    private func load() throws {
        guard !loaded else { return }
        let data:Data
        do { data = try Data(contentsOf:file) }
        catch CocoaError.fileReadNoSuchFile { install([]); return }
        let values = try JSONDecoder().decode([PlaybackHistoryEntry].self,from:data)
        var seen = Set<String>()
        install(Array(values.sorted { $0.updatedAt > $1.updatedAt }
            .filter { $0.valid && seen.insert($0.videoId).inserted }.prefix(Self.limit)))
    }

    private func commit(_ next:[PlaybackHistoryEntry]) throws {
        let folder = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        let data = try JSONEncoder().encode(next)
        #if os(iOS)
        try data.write(to:file,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
        var resource = URLResourceValues()
        resource.isExcludedFromBackup = true
        var target = file
        try target.setResourceValues(resource)
        #else
        try data.write(to:file,options:.atomic)
        #endif
        install(next)
    }

    func entries() throws -> [PlaybackHistoryEntry] {
        try load()
        return rows
    }
    func progress(for videoId:String) throws -> Double {
        try load()
        return index[videoId] ?? 0
    }
    func resumePosition(for videoId:String) throws -> Double? {
        try load()
        guard let fraction = index[videoId], fraction > 0 && fraction < 0.95 else { return nil }
        return rows.first { $0.videoId == videoId }?.resumePosition
    }
    @discardableResult
    func record(_ value:PlaybackHistoryEntry) throws -> PlaybackHistoryEntry? {
        guard value.valid else { return nil }
        try load()
        let old = rows.first { $0.videoId == value.videoId }
        if let old, old.updatedAt > value.updatedAt { return nil }
        let entry = PlaybackHistoryEntry(videoId:value.videoId,
            title:value.title.isEmpty ? old?.title ?? "" : value.title,
            channelName:value.channelName.isEmpty ? old?.channelName ?? "" : value.channelName,
            thumbnailURL:value.thumbnailURL ?? old?.thumbnailURL,
            positionSeconds:min(value.positionSeconds,value.durationSeconds),
            durationSeconds:value.durationSeconds,updatedAt:value.updatedAt,isShort:value.isShort)
        var next = rows.filter { $0.videoId != entry.videoId }
        let slot = next.firstIndex { $0.updatedAt <= entry.updatedAt } ?? next.count
        guard slot < Self.limit else { return nil }
        next.insert(entry,at:slot)
        if next.count > Self.limit { next.removeLast() }
        try commit(next)
        return entry
    }

    func remove(videoId:String) throws {
        try load()
        guard index[videoId] != nil else { return }
        try commit(rows.filter { $0.videoId != videoId })
    }
    func clearAll() throws {
        do { try FileManager.default.removeItem(at:file) }
        catch CocoaError.fileNoSuchFile { }
        install([])
    }
}

#if canImport(UIKit) && canImport(LiquidSnakeCore)
import UIKit
import LiquidSnakeCore

private extension PlaybackHistoryEntry {
    var row:HistoryRow {
        HistoryRow(videoId:videoId,title:title,channel:channelName,thumbnail:thumbnailURL?.absoluteString,
                   shortClip:isShort,progress:progress)
    }
}

// Bind callbacks to the host that owns the player. Preserve order across rapid
// switches, user deletions and a resume lookup for the next occurrence.
@MainActor final class PlaybackHistoryCoordinator {
    weak var host: AppleHost?
    var report: ((String) -> Void)?
    private let store = PlaybackHistoryStore()
    private var pending: Task<Void,Never>?
    private var sequence = 0
    private var reported = false

    private func enqueue(_ operation:@escaping @MainActor (PlaybackHistoryStore) async throws -> Void) {
        let previous = pending
        sequence &+= 1
        let id = sequence
        pending = Task { [weak self,store] in
            defer { if self?.sequence == id { self?.pending = nil } }
            await previous?.value
            do { try await operation(store) }
            catch {
                guard let self, !self.reported else { return }
                self.reported = true
                self.report?("История просмотров недоступна на этом устройстве.")
            }
        }
    }
    func start() {
        enqueue { [weak self] store in
            let entries = try await store.entries()
            self?.host?.loadHistory(rows:entries.map(\.row))
        }
    }
    func lookup(_ id:String) -> Task<Double?,Never> {
        let previous = pending
        return Task { [store] in
            await previous?.value
            guard !Task.isCancelled else { return nil }
            return try? await store.resumePosition(for:id)
        }
    }
    func record(_ entry:PlaybackHistoryEntry) {
        enqueue { [weak self] store in
            if let saved = try await store.record(entry) { self?.host?.recordedHistory(row:saved.row) }
        }
    }
    func erase(_ id:String?,ticket:Int32) {
        enqueue { [weak self] store in
            do {
                if let id { try await store.remove(videoId:id) } else { try await store.clearAll() }
                self?.host?.erasedHistory(ticket:ticket,success:true)
            } catch {
                self?.host?.erasedHistory(ticket:ticket,success:false)
            }
        }
    }
    func finishBackgroundWrite() {
        guard let pending else { return }
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        func finish() {
            if task != .invalid { app.endBackgroundTask(task); task = .invalid }
        }
        task = app.beginBackgroundTask(withName:"Playback history") { finish() }
        Task { await pending.value; finish() }
    }
}
#endif
