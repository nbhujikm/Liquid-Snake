import Foundation
import CoreGraphics
#if canImport(UIKit)
import UIKit
#endif

// SwiftUI body evaluations, not display refreshes. No timer or published state.
@MainActor
final class UIRenderTracker {
    enum Part: String, CaseIterable { case progress, capsuleProgress, playlist, controls, navigation, playerOverlay, feed }
    struct Sample: Encodable, Sendable {
        let seconds: Double
        let updates: [String:Int]
        let updatesPerSecond: [String:Double]
    }
    private struct History {
        var times: [TimeInterval] = []
        var first = 0
        mutating func expire(at now:TimeInterval) {
            while first < times.count && times[first] <= now - 5 { first += 1 }
            if first > 0 && first * 2 >= times.count {
                times.removeFirst(first)
                first = 0
            }
        }
    }
    static private(set) var active: UIRenderTracker?
    static func setEnabled(_ enabled:Bool) {
        if !enabled { active = nil }
        else if active == nil { active = UIRenderTracker() }
    }

    private let start: TimeInterval
    private var history = [Part:History]()
    init(start:TimeInterval = ProcessInfo.processInfo.systemUptime) { self.start = start }

    func record(_ part:Part, at now:TimeInterval = ProcessInfo.processInfo.systemUptime) {
        history[part,default:History()].expire(at:now)
        history[part,default:History()].times.append(now)
    }
    func sample(at now:TimeInterval = ProcessInfo.processInfo.systemUptime) -> Sample {
        let seconds = min(5,max(0,now-start))
        var updates = [String:Int]()
        var rate = [String:Double]()
        for part in Part.allCases {
            history[part]?.expire(at:now)
            let count = history[part].map { $0.times.count - $0.first } ?? 0
            updates[part.rawValue] = count
            rate[part.rawValue] = seconds > 0 ? (Double(count) * 100 / seconds).rounded() / 100 : 0
        }
        return Sample(seconds:seconds,updates:updates,updatesPerSecond:rate)
    }
}

enum UILayoutSnapshotter {
    // Preorder indices make it possible to exclude nested controls without keeping UIViews.
    struct Box: Sendable {
        let frame: CGRect
        let hitArea: CGRect
        var subtreeEnd: Int = 0
        init(_ frame:CGRect, interactive:Bool = false, clip:CGRect? = nil) {
            self.frame = frame
            hitArea = interactive ? (clip.map { frame.intersection($0) } ?? frame) : .null
        }
    }
    struct Finding: Encodable, Sendable {
        var outOfBounds = false
        var zeroSize = false
        var overlappingControls: [Int] = []
    }
    static func analyze(_ boxes:[Box], in bounds:CGRect) -> [Finding] {
        var result = [Finding](repeating:Finding(),count:boxes.count)
        var controls = [Int]()
        for (index,box) in boxes.enumerated() {
            let frame = box.frame
            result[index].zeroSize = frame.isEmpty
            result[index].outOfBounds = frame.minX < bounds.minX || frame.maxX > bounds.maxX ||
                frame.minY < bounds.minY || frame.maxY > bounds.maxY
            if !box.hitArea.intersection(bounds).isEmpty { controls.append(index) }
        }
        for (offset,index) in controls.enumerated() {
            let area = boxes[index].hitArea.intersection(bounds)
            for other in controls.dropFirst(offset + 1) where other >= boxes[index].subtreeEnd {
                guard !area.intersection(boxes[other].hitArea).isEmpty else { continue }
                result[index].overlappingControls.append(other)
                result[other].overlappingControls.append(index)
            }
        }
        return result
    }
}

#if canImport(UIKit)
extension UILayoutSnapshotter {
    struct Node: Encodable, Sendable {
        let parent: Int?
        let type: String
        let accessibilityIdentifier: String?
        let x, y, w, h: CGFloat
        let safeAreaInsets: [String:CGFloat]
        var flags: Finding?
    }
    struct Report: Encodable, Sendable {
        let chrome: String?
        let tracking: Bool
        let renders: UIRenderTracker.Sample?
        var views: [Node]
    }
    struct Snapshot: Sendable {
        let bounds: CGRect
        var nodes = [Node]()
        var boxes = [Box]()
        let renders: UIRenderTracker.Sample?

        func json() throws -> String {
            let chrome = nodes.compactMap(\.accessibilityIdentifier).first { $0.hasPrefix("shell.") }
            var report = Report(chrome:chrome,tracking:renders != nil,renders:renders,views:nodes)
            for (index,flag) in analyze(boxes,in:bounds).enumerated()
                where flag.zeroSize || flag.outOfBounds || !flag.overlappingControls.isEmpty {
                report.views[index].flags = flag
            }
            return String(decoding:try JSONEncoder().encode(report),as:UTF8.self)
        }
    }

    @MainActor static func capture(_ window:UIWindow) -> Snapshot {
        var snapshot = Snapshot(bounds:window.bounds,renders:UIRenderTracker.active?.sample())
        var visited = Set<ObjectIdentifier>()
        // Keep text, labels, account data and input values out of the pasteboard.
        func add(_ element:NSObject, identifier:String?, frame:CGRect, insets:UIEdgeInsets,
                 parent:Int?, interactive:Bool, clip:CGRect) -> Int {
            let index = snapshot.nodes.count
            let type = String(describing:Swift.type(of:element)).prefix { $0 != "<" }
            snapshot.nodes.append(Node(parent:parent,type:String(type),accessibilityIdentifier:identifier,
                x:frame.minX,y:frame.minY,w:frame.width,h:frame.height,
                safeAreaInsets:["top":insets.top,"left":insets.left,"bottom":insets.bottom,"right":insets.right]))
            snapshot.boxes.append(Box(frame,interactive:interactive,clip:clip))
            return index
        }
        func visit(_ view:UIView, parent:Int?, alpha:CGFloat, enabled:Bool, clip:CGRect) {
            let opacity = alpha * view.alpha
            guard !view.isHidden, opacity >= 0.01 else { return }
            let frame = view.convert(view.bounds,to:window)
            let enabled = enabled && view.isUserInteractionEnabled && (view as? UIControl)?.isEnabled != false
            let traits: UIAccessibilityTraits = [.button,.link,.adjustable]
            let interactive = view is UIControl || view is UITextView ||
                (view.isAccessibilityElement && !view.accessibilityTraits.intersection(traits).isEmpty) ||
                view.gestureRecognizers?.contains { $0 is UITapGestureRecognizer && $0.isEnabled } == true
            let index = add(view,identifier:view.accessibilityIdentifier,frame:frame,insets:view.safeAreaInsets,
                            parent:parent,interactive:enabled && interactive,clip:clip)
            let childClip = view.clipsToBounds ? clip.intersection(frame) : clip
            for child in view.subviews {
                visit(child,parent:index,alpha:opacity,enabled:enabled,clip:childClip)
            }
            // SwiftUI can expose controls as virtual accessibility elements instead of views.
            if !view.accessibilityElementsHidden, let elements = view.accessibilityElements {
                for case let element as UIAccessibilityElement in elements
                    where visited.insert(ObjectIdentifier(element)).inserted {
                    let rect = window.convert(element.accessibilityFrame,from:window.screen.coordinateSpace)
                    guard !rect.isNull, !rect.isInfinite else { continue }
                    let attributes = element.accessibilityTraits
                    _ = add(element,identifier:element.accessibilityIdentifier,frame:rect,insets:.zero,parent:index,
                            interactive:enabled && !attributes.contains(.notEnabled) &&
                                !attributes.intersection(traits).isEmpty,clip:childClip)
                }
            }
            snapshot.boxes[index].subtreeEnd = snapshot.nodes.count
        }
        visit(window,parent:nil,alpha:1,enabled:true,clip:window.bounds)
        return snapshot
    }
}

@MainActor
enum UILayoutTelemetry {
    static func menu(in window:UIWindow?) -> UIMenu {
        let toggle = UIAction(title:"Считать обновления UI",state:UIRenderTracker.active == nil ? .off : .on) { _ in
            UIRenderTracker.setEnabled(UIRenderTracker.active == nil)
        }
        let copy = UIAction(title:"Скопировать дамп UI",image:UIImage(systemName:"doc.on.doc")) { [weak window] _ in
            if let window { copySnapshot(in:window) }
        }
        return UIMenu(title:"Диагностика",image:UIImage(systemName:"waveform.path.ecg"),children:[toggle,copy])
    }

    static func copySnapshot(in window:UIWindow) {
        guard window.windowScene?.activationState == .foregroundActive, !window.isHidden else { return }
        let snapshot = UILayoutSnapshotter.capture(window)
        Task {
            let json = await Task.detached(priority:.userInitiated) { try? snapshot.json() }.value
            if let json { UIPasteboard.general.string = json }
            UINotificationFeedbackGenerator().notificationOccurred(json == nil ? .error : .success)
            UIAccessibility.post(notification:.announcement,
                argument:json == nil ? "Не удалось скопировать дамп UI" : "Дамп UI скопирован")
        }
    }
}
#endif
