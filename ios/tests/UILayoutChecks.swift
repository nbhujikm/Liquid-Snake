import Foundation
import CoreGraphics

@main
struct UILayoutChecks {
    private static func checkChrome() {
        let states = [ShellChromeState(collapse:1),ShellChromeState(shorts:true),
                      ShellChromeState(shorts:true,scrubbing:true),
                      ShellChromeState(shorts:true,description:true),
                      ShellChromeState(fullscreen:true)]
        precondition(states.map(\.mode) == ShellChromeState.Mode.allCases)
        precondition(states.map(\.showsActions) == [true,true,false,false,false])
        precondition(states.map(\.showsFeed) == [true,false,false,false,false])
        precondition(states.map(\.compact) == [true,false,false,false,false])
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
                var motion = PanelMotion()
                motion.move(to:.compact,reduce:true)
                let side = metrics.shoulder(motion.layout)
                for left in [true,false] {
                    frames.append(side.hitFrame(left:left,midX:160,midY:620))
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
                for count in [4,5] {
                    for compact in [false,true] {
                        let strip = metrics.stripWidth(compact:compact,count:count)
                        let pitch = (strip-metrics.tabWidth+metrics.glassWidth)/CGFloat(count)
                        check((0..<count).map { index in
                            let x = window.midX + (CGFloat(index)-CGFloat(count-1)/2)*pitch
                            return CGRect(x:x-22,y:y-22,width:44,height:44)
                        })
                    }
                }
                for fps in [60,120] {
                    var motion = PanelMotion()
                    for form:PanelMotion.Form in [.compact,.expanded,.compact,.channel,.normal] {
                        motion.move(to:form,reduce:false)
                        var ticks = 0
                        repeat {
                            ticks += 1
                            precondition(ticks < fps*3)
                            motion.tick(1/CGFloat(fps))
                            let g = motion.layout
                            let native = motion.tabsReady || g.nativeStrip
                            let side = metrics.shoulder(g)
                            var frames = [CGRect]()
                            if native {
                                frames.append(CGRect(x:window.midX-metrics.glassWidth/2,y:y-metrics.glassHeight/2,
                                                     width:metrics.glassWidth,height:metrics.glassHeight))
                            } else {
                                for left in [true,false] {
                                    frames.append(side.hitFrame(left:left,midX:window.midX,midY:y))
                                }
                            }
                            if g.content > 0.95 && metrics.accessoryClear(g,systemTabs:native) {
                                let p = metrics.playerFrame(g,overSystemBar:native)
                                frames.append(CGRect(x:window.midX-p.width/2,y:y+p.centerY-p.height/2,
                                                     width:p.width,height:p.height))
                            }
                            check(frames)
                        } while motion.running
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
