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
                let target = CGRect(x:0,y:54,width:width,height:width*9/16)
                let mini = CGRect(x:width-236,y:bar.minY-138,width:224,height:126)
                for origin in [CGRect(x:12,y:220,width:width-24,height:(width-24)*9/16),
                               CGRect(x:0,y:-48,width:width,height:180),mini] {
                    let flight = WatchFlight(source:origin,target:target,mini:mini,bar:bar,screen:window.size)
                    precondition(flight.sample(time:0,shrink:0).panel == bar)
                    precondition(flight.sample(time:1,shrink:0).video == target)
                    precondition(flight.sample(time:1,shrink:1).video == mini)
                    let folded = flight.sample(time:1,shrink:1)
                    precondition(abs(flight.videoRadius(folded)*mini.width/target.width-WatchFlight.miniRadius) < 0.001)
                    precondition(flight.cornerRadius(at:0) == bar.height/2)
                    precondition(flight.cornerRadius(at:1) == WatchFlight.watchRadius)
                    let reveal = flight.sample(time:0.11,shrink:0)
                    precondition(reveal.dockOpacity > 0 && reveal.dockOpacity < 1)
                    precondition(reveal.contentOpacity == 0)
                    var last = folded
                    for step in 1...100 {
                        let t = CGFloat(step)/100
                        let opening = flight.sample(time:t,shrink:0)
                        let closing = flight.sample(time:1,shrink:1-t)
                        precondition(opening.dockOpacity <= last.dockOpacity)
                        precondition(opening.contentOpacity >= last.contentOpacity)
                        precondition(opening.fillOpacity >= last.fillOpacity)
                        precondition(opening.backdropOpacity <= last.backdropOpacity)
                        precondition(abs(opening.contentOpacity-closing.contentOpacity) < 0.001)
                        precondition(flight.cornerRadius(at:t) > 0)
                        last = opening
                    }
                    precondition(last.contentOpacity == 1 && last.dockOpacity == 0)
                    precondition(last.fillOpacity == 1 && last.backdropOpacity == 0)
                    for phase:CGFloat in [0.25,0.5,0.75,1] {
                        for frame in [flight.sample(time:phase,shrink:0),
                                      flight.sample(time:1,shrink:1-phase)] {
                            precondition(frame.phase == phase)
                            precondition(abs(frame.panel.minY-frame.playerBottomY) < 0.001)
                            check([frame.video,frame.panel])
                        }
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
