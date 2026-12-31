import Foundation
import CoreGraphics

@main
struct UILayoutChecks {
    @MainActor static func main() {
        typealias Box = UILayoutSnapshotter.Box
        let window = CGRect(x:0,y:0,width:320,height:640)
        let button = CGRect(x:12,y:8,width:44,height:44)
        let boxes = [
            Box(button,interactive:true),
            Box(button.offsetBy(dx:40,dy:12),interactive:true),
            Box(button.offsetBy(dx:84,dy:12),interactive:true), // touching edges
            Box(button), // decoration
            Box(CGRect(x:-1,y:12,width:4,height:10)),
            Box(CGRect(x:304,y:620,width:20,height:21)),
            Box(CGRect(x:100,y:100,width:0,height:40),interactive:true),
            Box(window)
        ]
        let flags = UILayoutSnapshotter.analyze(boxes,in:window)
        precondition(flags[0].overlappingControls == [1] && flags[1].overlappingControls == [0])
        precondition(flags[2].overlappingControls.isEmpty && flags[3].overlappingControls.isEmpty)
        precondition(flags[4].outOfBounds && flags[5].outOfBounds)
        precondition(flags[6].zeroSize && !flags[6].outOfBounds)
        precondition(!flags[7].outOfBounds && !flags[7].zeroSize)

        var parent = Box(button,interactive:true)
        parent.subtreeEnd = 2
        let clipped = Box(button,interactive:true,clip:CGRect(x:80,y:0,width:100,height:100))
        let nested = UILayoutSnapshotter.analyze([parent,Box(button,interactive:true),clipped],in:window)
        precondition(nested.allSatisfy { $0.overlappingControls.isEmpty })

        precondition(UIRenderTracker.active == nil)
        UIRenderTracker.setEnabled(true)
        UIRenderTracker.active?.record(.controls)
        precondition(UIRenderTracker.active?.sample().updates["controls"] == 1)
        UIRenderTracker.setEnabled(false)
        precondition(UIRenderTracker.active == nil)
        let counter = UIRenderTracker(start:10)
        counter.record(.progress,at:10)
        counter.record(.playlist,at:11)
        precondition(counter.sample(at:12).updatesPerSecond["playlist"] == 0.5)
        counter.record(.progress,at:14)
        counter.record(.progress,at:15)
        let sample = counter.sample(at:15)
        precondition(sample.seconds == 5 && sample.updates["progress"] == 2)
        precondition(sample.updatesPerSecond["progress"] == 0.4)
        precondition(sample.updates["playlist"] == 1 && sample.updates["controls"] == 0)
        precondition(counter.sample(at:20).updates.values.allSatisfy { $0 == 0 })
        print("UI layout and render checks passed")
    }
}
