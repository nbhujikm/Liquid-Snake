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
                checkDisclosure(metrics)
                checkEdgeSplit(metrics)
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

    static func checkEdgeSplit(_ metrics:PanelMetrics) {
        let start = metrics.edgeSplit(at:0)
        let stretched = metrics.edgeSplit(at:0.48)
        let end = metrics.edgeSplit(at:1)
        let compact = metrics.accessory(expanded:false)
        precondition(abs(start.player.width-metrics.glassWidth) < 0.001)
        precondition(start.labels == 1 && start.content == 0)
        if metrics.tabWidth > metrics.glassWidth {
            precondition(stretched.halfWidth > start.halfWidth)
            precondition(stretched.player.height < start.player.height)
        }
        precondition(stretched.home == 0 && stretched.labels == 0 && stretched.content == 0)
        precondition(abs(end.player.width-compact.width) < 0.001 && end.content == 1)
        precondition(abs(end.sideDiameter-metrics.compactHeight) < 0.001)
        precondition(abs(end.sideX-(metrics.glassWidth-metrics.compactHeight)/2) < 0.001)
        // Sample both directions and a reversal partway through the split.
        for step in Array(0...100) + Array((0...100).reversed()) + Array(0...65) + Array((0...65).reversed()) {
            let frame = metrics.edgeSplit(at:CGFloat(step)/100)
            precondition(frame.player.centerY == 0)
            precondition(frame.halfWidth >= metrics.glassWidth/2 && 2*frame.halfWidth <= metrics.tabWidth)
            let gap = frame.sideX-(frame.sideDiameter+frame.player.width)/2
            if step <= 48 { precondition(gap < 0) }
            if frame.content > 0 { precondition(gap > metrics.mergeDistance) }
            if step >= 55 {
                for count in [4,5] {
                    let left = frame.iconX("SHORTS",index:1,count:count)
                    let right = frame.iconX("SEARCH",index:count-1,count:count)
                    precondition(abs(left+frame.sideX) < 0.001 && abs(right-frame.sideX) < 0.001)
                }
            }
        }
    }

    static func checkDisclosure(_ metrics:PanelMetrics) {
        let start = metrics.disclosure(at:0)
        let end = metrics.disclosure(at:1)
        precondition(start.tabs == 0 && end.tabs == 1)
        precondition(start.player.width == metrics.accessory(expanded:false).width)
        precondition(abs(start.leadingWidth-metrics.compactHeight) < 0.001)
        precondition(abs(end.player.width-metrics.glassWidth) < 0.001)
        precondition(end.player.centerY == -metrics.rise && end.leadingWidth == metrics.glassWidth)
        let early = metrics.disclosure(at:0.15)
        precondition(early.player.centerY < 0 && early.player.width == start.player.width)
        precondition(early.leadingWidth > early.searchWidth && early.tabs == 0)
        let middle = metrics.disclosure(at:0.7)
        precondition(middle.tabs > 0 && middle.tabs < 1)
        precondition(middle.leadingWidth + middle.searchWidth >= metrics.glassWidth)
        precondition(middle.player.width < end.player.width)
        let separated = metrics.disclosure(at:0.84)
        precondition(-separated.player.centerY > (separated.player.height+separated.height)/2)

        for reduced in [true,false] {
            precondition(metrics.farewell(remaining:0,reduced:reduced) == nil)
            precondition(metrics.farewell(remaining:1,reduced:reduced) == nil)
            let circle = metrics.farewell(remaining:0.45,reduced:reduced)!
            precondition(circle.handOpacity == 1)
            precondition(abs(circle.width-circle.height) < 0.001)
            for step in 1..<100 {
                let drop = metrics.farewell(remaining:CGFloat(step)/100,reduced:reduced)!
                precondition(!reduced || drop.angle == 0)
                if drop.handOpacity > 0 {
                    precondition(-drop.centerY > metrics.glassHeight/2 + 15*metrics.scale)
                }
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
