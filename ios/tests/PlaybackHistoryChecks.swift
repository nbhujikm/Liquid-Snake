import Foundation

@main
struct PlaybackHistoryChecks {
    static func entry(_ id:String, _ time:Double, _ date:Int = 0) -> PlaybackHistoryEntry {
        PlaybackHistoryEntry(videoId:id,title:"Video \(id)",channelName:"Channel",thumbnailURL:nil,
                             positionSeconds:time,durationSeconds:100,
                             updatedAt:Date(timeIntervalSince1970:Double(date)),isShort:false)
    }

    static func main() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true)
        defer { try? FileManager.default.removeItem(at:directory) }
        let file = directory.appendingPathComponent("playback_history.json")
        let store = PlaybackHistoryStore(directory:directory)
        let empty = try await store.entries()
        precondition(empty.isEmpty && !FileManager.default.fileExists(atPath:file.path))
        precondition(entry("one",4.99).progress == 0 && entry("one",5).resumePosition == nil)
        precondition(entry("one",5.01).resumePosition != nil)
        try await store.record(entry("one",42))
        let reopened = PlaybackHistoryStore(directory:directory)
        let resume = try await reopened.resumePosition(for:"one")
        let progress = try await reopened.progress(for:"one")
        precondition(resume == 40 && progress == 0.42)
        let blank = PlaybackHistoryEntry(videoId:"one",title:"",channelName:"",thumbnailURL:nil,
                                         positionSeconds:71,durationSeconds:100,
                                         updatedAt:Date(timeIntervalSince1970:1),isShort:false)
        let updated = try await reopened.record(blank)
        precondition(updated?.title == "Video one" && updated?.channelName == "Channel")
        precondition(updated?.resumePosition == 69)
        try await reopened.record(entry("one",95,2))
        try await reopened.record(entry("one",60,1))
        let completed = try await reopened.entries()
        let restart = try await reopened.resumePosition(for:"one")
        precondition(completed.count == 1 && completed[0].isCompleted && restart == nil)
        precondition(!entry("one",94.99).isCompleted && entry("one",125).progress == 1)
        try await reopened.remove(videoId:"one")
        let afterDelete = try await PlaybackHistoryStore(directory:directory).entries()
        precondition(afterDelete.isEmpty)

        // One full persisted shelf exercises eviction without a thousand file writes.
        let values = (0..<1000).map { entry(String($0),25,$0) }
        try JSONEncoder().encode(values + [entry("8",77,1000)]).write(to:file)
        let full = PlaybackHistoryStore(directory:directory)
        let deduplicated = try await full.entries()
        precondition(deduplicated.count == 1000 && deduplicated.first?.resumePosition == 75)
        let tooOld = try await full.record(entry("stale",12,-1))
        precondition(tooOld == nil)
        try await full.record(entry("new",80,1001))
        let retained = try await PlaybackHistoryStore(directory:directory).entries()
        let evicted = try await full.progress(for:"0")
        precondition(retained.count == 1000 && retained.first?.videoId == "new")
        precondition(retained.last?.videoId == "1" && evicted == 0)
        try await full.clearAll()
        let cleared = try await PlaybackHistoryStore(directory:directory).entries()
        precondition(cleared.isEmpty && !FileManager.default.fileExists(atPath:file.path))
        try await full.clearAll()
        print("Playback history checks passed")
    }
}
