import Foundation
import CoreGraphics

@main
struct UILayoutChecks {
    private static func checkChrome() {
        let states = [ShellChromeState(),ShellChromeState(shorts:true),
                      ShellChromeState(shorts:true,scrubbing:true),
                      ShellChromeState(shorts:true,description:true),
                      ShellChromeState(fullscreen:true)]
        precondition(states.map(\.mode) == ShellChromeState.Mode.allCases)
        precondition(states.map(\.showsActions) == [true,true,false,false,false])
        precondition(states.map(\.showsFeed) == [true,false,false,false,false])
        for state in states {
            let window = CGRect(x:0,y:0,width:320,height:680)
            let metrics = PanelMetrics(width:window.width,floating:true)
            var frames = [CGRect]()
            if state.showsFeed {
                frames = (0..<4).map { CGRect(x:CGFloat(16+$0*48),y:200,width:44,height:44) }
            }
            if state.mode == .expandedDescription {
                frames.append(CGRect(x:0,y:300,width:320,height:380))
            }
            if state.showsActions {
                for left in [true,false] {
                    frames.append(metrics.sideFrame(left:left,center:CGPoint(x:160,y:620)))
                }
                frames.append(CGRect(x:260,y:480,width:44,height:44))
            }
            let boxes = frames.map { UILayoutSnapshotter.Box($0,interactive:true) }
            let flags = UILayoutSnapshotter.analyze(boxes,in:window)
            precondition(flags.allSatisfy { !$0.outOfBounds && $0.overlappingControls.isEmpty })
        }
    }

    private static func checkNavigationGeometry() {
        typealias Box = UILayoutSnapshotter.Box
        for width:CGFloat in [320,375,393,422,440,768] {
            let window = CGRect(x:0,y:0,width:width,height:812)
            for floating in [false,true] {
                let metrics = PanelMetrics(width:width,floating:floating)
                let y = window.maxY-20-metrics.baseline
                func check(_ frames:[CGRect]) {
                    precondition(frames.allSatisfy { $0.width >= 44 && $0.height >= 44 })
                    let boxes = frames.map { Box($0,interactive:true) }
                    let flags = UILayoutSnapshotter.analyze(boxes,in:window)
                    precondition(flags.allSatisfy { !$0.zeroSize && !$0.outOfBounds && $0.overlappingControls.isEmpty })
                }
                let bar = CGRect(x:window.midX-metrics.glassWidth/2,y:y-metrics.glassHeight/2,
                                 width:metrics.glassWidth,height:metrics.glassHeight)
                let center = CGPoint(x:window.midX,y:y)
                for expanded in [false,true] {
                    let a = metrics.accessory(expanded:expanded)
                    let capsule = CGRect(x:window.midX-a.width/2,y:y+a.centerY-a.height/2,
                                         width:a.width,height:a.height)
                    if expanded {
                        for count in [4,5] {
                            let pitch = bar.width/CGFloat(count)
                            let tabs = (0..<count).map { index in
                                CGRect(x:bar.minX+(CGFloat(index)+0.5)*pitch-22,y:y-22,width:44,height:44)
                            }
                            check(tabs)
                            check(tabs + [capsule])
                        }
                    } else {
                        check([metrics.sideFrame(left:true,center:center),capsule,
                               metrics.sideFrame(left:false,center:center)])
                    }
                }
                for aspect:CGFloat in [16.0/9,1,9.0/16] {
                    for pocket in [CGPoint.zero,CGPoint(x:1,y:1),CGPoint(x:0.5,y:0.5)] {
                        let layout = PlaybackLayout(size:window.size,top:54,bottom:20,dock:metrics.dockHeight,
                                                    aspect:aspect,pocket:pocket,comments:false)
                        check([layout.mini,bar])
                        precondition(abs(layout.mini.width/layout.mini.height-aspect) < 0.001)
                        precondition(layout.mini.minY >= 66 && layout.mini.maxY <= bar.minY-11.99)
                        precondition(layout.watch.minY == 54 && layout.watch.width == width)
                        precondition(layout.watch.height == width*9/16)
                        precondition(layout.draggedWatch(0) == layout.watch)
                        precondition(layout.draggedWatch(1) == layout.mini)
                        if pocket.y == 1 {
                            for anchor:CGFloat in [0,0.25,0.5,1] {
                                let grab = layout.watch.minY + anchor*layout.watch.height
                                let distance = layout.mini.minY + anchor*layout.mini.height - grab
                                for part:CGFloat in [0,0.1,0.7,0.4,0,0.8,1,1.2] {
                                    let dy = part*distance
                                    let phase = layout.collapse(translation:dy,grabY:grab)
                                    let live = layout.draggedWatch(phase)
                                    let touch = live.minY + anchor*live.height
                                    precondition(abs(touch-grab-min(dy,distance)) < 0.001)
                                    precondition(window.contains(live))
                                }
                            }
                        }
                        let discussion = PlaybackLayout(size:window.size,top:54,bottom:20,dock:metrics.dockHeight,
                                                        aspect:aspect,pocket:pocket,comments:true)
                        precondition(discussion.mini == layout.mini)
                        precondition(discussion.watch.height <= (window.height-54)*0.47)
                    }
                }
            }
        }
    }

    @MainActor static func main() {
        checkNavigationGeometry()
        checkChrome()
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
        counter.record(.navigation,at:10.5)
        for tick in 1...20 {
            counter.record(.capsuleProgress,at:10+Double(tick)/4)
        }
        let dock = counter.sample(at:15)
        precondition(dock.updates["navigation"] == 1 && dock.updates["capsuleProgress"] == 20)
        let progress = UIRenderTracker(start:10)
        progress.record(.progress,at:10)
        progress.record(.playlist,at:11)
        precondition(progress.sample(at:12).updatesPerSecond["playlist"] == 0.5)
        progress.record(.progress,at:14)
        progress.record(.progress,at:15)
        let sample = progress.sample(at:15)
        precondition(sample.seconds == 5 && sample.updates["progress"] == 2)
        precondition(sample.updatesPerSecond["progress"] == 0.4)
        precondition(sample.updates["playlist"] == 1 && sample.updates["controls"] == 0)
        precondition(progress.sample(at:20).updates.values.allSatisfy { $0 == 0 })
        print("UI layout and render checks passed")
    }
}
