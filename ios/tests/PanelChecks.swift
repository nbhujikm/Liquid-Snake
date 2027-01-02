import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

// Check the geometry consumed by the system transitions, independent of refresh rate.
@main
struct PanelChecks {
    static func main() {
        checkDock()
        checkHomeBar()
        let shorts = Set([0,2,3,5,6,7,8,9,10])
        let grouped = feedGroups(count:11,grouped:true,isShort:shorts.contains)
        precondition(grouped == [[0,2,3,5],[1],[4],[6,7,8,9],[10]])
        precondition(feedGroups(count:6,grouped:false,isShort:shorts.contains) == [[0],[1],[2,3],[4],[5]])
        for width:CGFloat in [164,248,380,398] {
            let rect = CGRect(x:71,y:13,width:width,height:54)
            for percent in [0,1,25,50,75,99,100] {
                let part = Double(percent)/100
                precondition(abs(capsuleFraction(rect.minX+width*CGFloat(part),rect)-part)<0.00001)
            }
        }
        let travel = CapsuleTravel(limit:400,intermediate:true)
        precondition(travel.target(40) == 52)
        precondition(travel.target(420) == 400)
        precondition(travel.target(-80) == 0)
        precondition(ShortsPlacement.resolve(99) == .above && ShortsPlacement.resolve(0) == .above)
        let suite = "PanelChecks."+UUID().uuidString
        let defaults = UserDefaults(suiteName:suite)!
        defer { defaults.removePersistentDomain(forName:suite) }
        for option in ShortsPlacement.allCases {
            precondition(option.store(in:defaults))
            defaults.set("B",forKey:"shorts.transition")
            precondition(ShortsPlacement.resolve(defaults.integer(forKey:ShortsPlacement.key)) == option)
        }
        precondition(ShortsPlacement.resolve(1) == .above)
    }

    static func checkDock() {
        checkTransitions()
        precondition(DockMotion.velocity(220,distance:110) == 2)
        precondition(DockMotion.velocity(220,distance:-110) == -2)
        precondition(DockMotion.velocity(.infinity,distance:90) == 0)
        precondition(DockMotion.velocity(100,distance:0) == 0)
        for width:CGFloat in [320,375,393,422,440,768] {
            for floating in [false,true] {
                let metrics = PanelMetrics(width:width,floating:floating)
                let center = CGPoint(x:width/2,y:600)
                let left = metrics.sideFrame(left:true,center:center)
                let right = metrics.sideFrame(left:false,center:center)
                let compact = metrics.accessory(expanded:false)
                let expanded = metrics.accessory(expanded:true)
                checkTabLayouts(metrics)
                checkEndpoints(metrics, center:center)
                precondition(compact.width >= 3*44 && compact.height >= 44 && compact.centerY == 0)
                precondition(center.x-compact.width/2 >= left.maxX)
                precondition(center.x+compact.width/2 <= right.minX)
                precondition(expanded.width == metrics.glassWidth && expanded.height >= 44)
                let gap = -expanded.centerY - (expanded.height+metrics.glassHeight)/2
                precondition(abs(gap-metrics.gap) < 0.001)
                precondition(metrics.railEdge(.above,pitch:44) == metrics.highEdge)
                precondition(metrics.railEdge(.overlap,pitch:44) >= metrics.baseline+compact.height/2)
            }
        }
        print("Native tab and accessory endpoints OK")
    }

    static func checkTransitions() {
        let compact = DockSelection(state:.shortsCompact,root:"SHORTS")
        let expanded = DockSelection(state:.shortsExpanded,root:"SHORTS")
        let channel = DockSelection(state:.standard,root:"SHORTS")
        precondition(compact.state.toggled == expanded.state)
        precondition(expanded.state.toggled == compact.state)
        precondition(compact.step(toward:expanded) == expanded)
        precondition(expanded.step(toward:compact) == compact)
        precondition(compact.step(toward:channel) == channel)
        precondition(expanded.step(toward:channel) == channel)
        precondition(DockSelection(state:.standard,root:"SUBSCRIPTIONS").key == "HOME")
        for root in ["HOME","SUBSCRIPTIONS","LIBRARY","SETTINGS","SEARCH"] {
            let destination = DockSelection(state:.standard,root:root)
            let drop = expanded.step(toward:destination)
            precondition(drop.state == .farewell && drop.key == destination.key)
            precondition(drop.step(toward:destination) == destination)
            precondition(drop.step(toward:compact) == compact)
            precondition(compact.step(toward:destination) == destination)
        }
    }

    static func checkTabLayouts(_ metrics:PanelMetrics) {
        let keys = ["HOME","SHORTS","LIBRARY","SETTINGS","SEARCH"]
        let side = metrics.compactHeight
        let info = metrics.accessory(expanded:false)
        let searchX = side+2*metrics.compactGap+info.width
        precondition(metrics.glassSpacing == 16)
        precondition(metrics.compactGap > metrics.glassSpacing)
        precondition(abs(searchX+side-metrics.glassWidth) < 0.001)
        let compactY = metrics.compactBottom + side/2
        let tabIconY = metrics.glassHeight/2 + (12+2)/2
        precondition(abs(compactY-tabIconY) < 0.001)
        precondition(info.height == side && side >= 44)
        for count in [4,keys.count] {
            let width = metrics.tabWidth(count:count)
            precondition(width >= 44 && abs(width*CGFloat(count)-metrics.glassWidth) < 0.001)
        }
        for root in keys {
            precondition(DockSelection(state:.standard,root:root).key == root)
            precondition(DockSelection(state:.shortsExpanded,root:root).key == "SHORTS")
            precondition(DockSelection(state:.shortsCompact,root:root).key == "SHORTS")
        }
    }

    // SwiftUI owns interpolation. Validate both endpoints after reversing the selection.
    static func checkEndpoints(_ metrics:PanelMetrics, center:CGPoint) {
        let left = metrics.sideFrame(left:true,center:center)
        let right = metrics.sideFrame(left:false,center:center)
        precondition(abs(left.midX + right.midX - 2*center.x) < 0.001)
        precondition(left.width >= 44 && left.width == right.width)
        for expanded in [false,true,false] {
            let frame = metrics.accessory(expanded:expanded)
            let bounds = CGRect(x:center.x-frame.width/2,y:center.y+frame.centerY-frame.height/2,
                                width:frame.width,height:frame.height)
            precondition(frame.width <= metrics.glassWidth && frame.height >= 44)
            if expanded {
                precondition(metrics.gap > metrics.glassSpacing)
                precondition(frame.centerY == -metrics.rise)
                precondition(bounds.maxY < center.y-metrics.glassHeight/2)
            } else {
                precondition(bounds.minX-left.maxX > metrics.glassSpacing)
                precondition(right.minX-bounds.maxX > metrics.glassSpacing)
                precondition(abs(bounds.minX-left.maxX-metrics.compactGap) < 0.001)
                precondition(abs(right.minX-bounds.maxX-metrics.compactGap) < 0.001)
            }
        }
    }

    static func checkHomeBar() {
        for width:CGFloat in [320,375,393,440] {
            for banner in [true,false] {
                for reduced in [true,false] {
                    let top:CGFloat = 59
                    let start = ChannelHeaderLayout(width:width,top:top,hasBanner:banner,scroll:0,reduced:reduced)
                    precondition(start.side == 100 && start.center.x == 68 && start.center.y == start.cover+68)
                    // Replay a pull, a scroll well past the cover and a return.
                    // Insets vary with the device and the surrounding scroll container.
                    for inset:CGFloat in [0,47,59,102] {
                        func scrolled(_ y:CGFloat) -> ChannelHeaderLayout {
                            let distance = ChannelHeaderLayout.offset(y:y-inset,inset:inset,width:width,top:top)
                            return ChannelHeaderLayout(width:width,top:top,hasBanner:banner,scroll:distance,reduced:reduced)
                        }
                        precondition(scrolled(-24).gap == start.gap+24)
                        precondition(scrolled(40).gap < start.gap)
                        let compact = scrolled(810)
                        precondition(compact.gap == 0 && compact.progress == 1 && compact.side == 36)
                        precondition(compact.center == CGPoint(x:width/2,y:top+27))
                        precondition(scrolled(4100).center == compact.center)
                        precondition(scrolled(0).center == start.center && scrolled(0).gap == start.gap)
                    }
                    var last = start
                    for step in 1...400 {
                        let layout = ChannelHeaderLayout(width:width,top:top,hasBanner:banner,scroll:CGFloat(step),reduced:reduced)
                        precondition(layout.side <= last.side && layout.side >= 36)
                        precondition(layout.center.x >= last.center.x && layout.center.x <= width/2)
                        precondition(layout.center.y >= top+27 && layout.gap <= last.gap)
                        precondition(layout.center.y+layout.side/2 <= top+54+layout.gap)
                        last = layout
                    }
                    precondition(last.center == CGPoint(x:width/2,y:top+27))
                    precondition(last.side == 36 && last.gap == 0)
                }
            }
        }
    }
}
