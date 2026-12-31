import Foundation

struct AdaptiveTrack: Equatable, Sendable {
    let url: URL
    // Inclusive byte offsets, duration in seconds.
    let initRange: ClosedRange<Int64>
    let indexRange: ClosedRange<Int64>
    let codec: String
    let duration: TimeInterval
}

struct HLSIndex: Sendable {
    struct Segment: Sendable {
        let offset: Int64
        let length: Int64
        let duration: Double
    }

    let track: AdaptiveTrack
    let size: Int64
    let segments: [Segment]
    private let peak: Double
    let targetDuration: Int

    // ISO BMFF integers are big-endian and need not be aligned.
    private struct Reader {
        let data: Data
        var cursor = 0
        mutating func read(_ count: Int = 4) throws -> Int64 {
            guard count <= data.count - cursor else { throw URLError(.cannotParseResponse) }
            var value: Int64 = 0
            for _ in 0..<count {
                guard value <= Int64.max >> 8 else { throw URLError(.cannotParseResponse) }
                value = (value << 8) | Int64(data[data.startIndex + cursor])
                cursor += 1
            }
            return value
        }
    }

    init(_ track: AdaptiveTrack, data: Data, size: Int64) throws {
        let invalid = URLError(.cannotParseResponse)
        let start = track.indexRange.lowerBound
        guard track.initRange.lowerBound >= 0, track.initRange.upperBound < start,
              track.indexRange.upperBound < size,
              data.count == track.indexRange.upperBound - start + 1,
              track.codec.range(of:"^[a-zA-Z0-9.-]+$",options:.regularExpression) != nil,
              track.codec.rangeOfCharacter(from:.controlCharacters) == nil else { throw invalid }
        self.track = track
        self.size = size
        var reader = Reader(data:data)
        while reader.cursor < data.count {
            let box = reader.cursor
            var length = try reader.read()
            let type = try reader.read()
            if length == 1 { length = try reader.read(8) }
            guard length >= reader.cursor - box, length <= data.count - box else { throw invalid }
            let end = box + Int(length)
            guard type == 0x73696478 else { reader.cursor = end; continue } // sidx
            let version = try reader.read(1)
            guard version <= 1 else { throw invalid }
            _ = try reader.read(3) // flags
            _ = try reader.read()  // reference_ID
            let scale = try reader.read()
            guard scale > 0 else { throw invalid }
            let width = version == 0 ? 4 : 8
            _ = try reader.read(width) // earliest_presentation_time
            let first = try reader.read(width)
            _ = try reader.read(2)
            let count = Int(try reader.read(2))
            guard count > 0, end - reader.cursor == count * 12 else { throw invalid }
            // first_offset is relative to the end of this box, even with padding in indexRange.
            var offset = start + Int64(end)
            guard first <= size - offset else { throw invalid }
            offset += first
            var result = [Segment]()
            var peakRate = 0.0
            var longest: Int64 = 0
            var pendingTicks: Int64 = 0
            var startOffset = offset
            // Keep arithmetic in the track's timescale. Never split an MP4 fragment
            // or span a standalone (>= 6 s) entry. A final short run is valid VOD.
            func flush() {
                guard pendingTicks > 0 else { return }
                result.append(Segment(offset:startOffset,length:offset-startOffset,
                                      duration:Double(pendingTicks)/Double(scale)))
                longest = max(longest,pendingTicks)
                startOffset = offset
                pendingTicks = 0
            }
            for i in 0..<count {
                if i % 256 == 0 { try Task.checkCancellation() }
                let bytes = try reader.read()
                let ticks = try reader.read()
                _ = try reader.read() // SAP
                // The high bit denotes another index, not playable media.
                guard bytes > 0, bytes < 0x80000000, bytes <= size - offset, ticks > 0 else { throw invalid }
                // Keep the original peak for the master, even when bursts average it out.
                peakRate = max(peakRate,Double(bytes)*8*Double(scale)/Double(ticks))
                if ticks >= 6*scale || pendingTicks + ticks > 12*scale ||
                    (pendingTicks >= 8*scale && i < count-1) { flush() }
                pendingTicks += ticks
                offset += bytes
                if ticks >= 6*scale { flush() }
            }
            flush()
            peak = peakRate
            targetDuration = Int((longest + scale - 1) / scale)
            segments = result
            return
        }
        throw invalid
    }

    static func master(video: HLSIndex, audio: HLSIndex) -> String {
        let bandwidth = String(format:"%.0f",ceil(video.peak + audio.peak))
        return """
        #EXTM3U
        #EXT-X-VERSION:7
        #EXT-X-MEDIA:TYPE=AUDIO,DEFAULT=YES,AUTOSELECT=YES,GROUP-ID="audio",NAME="Audio",URI="audio.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=\(bandwidth),CODECS="\(video.track.codec),\(audio.track.codec)",AUDIO="audio"
        video.m3u8

        """
    }

    enum Kind: String, Sendable { case video, audio }

    func playlist(_ kind: Kind, target: Int? = nil) -> String {
        let uri = "media/" + kind.rawValue
        let map = track.initRange
        var lines = ["#EXTM3U","#EXT-X-VERSION:7","#EXT-X-PLAYLIST-TYPE:VOD",
                     "#EXT-X-TARGETDURATION:\(target ?? targetDuration)","#EXT-X-MEDIA-SEQUENCE:0",
                     "#EXT-X-MAP:URI=\"\(uri)\",BYTERANGE=\"\(map.upperBound-map.lowerBound+1)@\(map.lowerBound)\""]
        let locale = Locale(identifier:"en_US_POSIX")
        lines.reserveCapacity(7 + 3*segments.count)
        for segment in segments {
            let seconds = String(format:"%.10f",locale:locale,segment.duration)
            lines.append("#EXTINF:\(seconds),")
            lines.append("#EXT-X-BYTERANGE:\(segment.length)@\(segment.offset)")
            lines.append(uri)
        }
        lines.append("#EXT-X-ENDLIST\n")
        return lines.joined(separator:"\n")
    }

    // AVFoundation can probe the file or coalesce adjacent fragments.
    static func range(_ field: String?, size: Int64) -> ClosedRange<Int64>? {
        guard size > 0 else { return nil }
        guard let field else { return 0...(size-1) }
        guard field.lowercased().hasPrefix("bytes=") else { return nil }
        let parts = field.dropFirst(6).split(separator:"-",omittingEmptySubsequences:false)
        func number(_ value: Substring) -> Int64? {
            guard value.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
            return Int64(value)
        }
        guard parts.count == 2 else { return nil }
        if parts[0].isEmpty {
            guard let suffix = number(parts[1]), suffix > 0 else { return nil }
            return max(0,size-suffix)...(size-1)
        }
        guard let start = number(parts[0]), start < size,
              let end = parts[1].isEmpty ? size-1 : number(parts[1]), start <= end else { return nil }
        return start...min(end,size-1)
    }
}
