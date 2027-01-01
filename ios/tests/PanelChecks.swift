import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

// Compile against the same PanelMotion as the app. Drive real time steps,
// including the first frame after switching away from a normal root.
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
        precondition(travel.target(40,velocity:0) == 52)
        precondition(travel.target(20,velocity:1200) == 400)
        precondition(travel.target(400,velocity:-1400) == 0)
        precondition(travel.description(52) == 0 && travel.description(400) == 1)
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
        for fps in [60,120] {
            check(fps:fps)
        }
    }

    static func checkDock() {
        var scroll = DockScroll()
        for y:CGFloat in [-12,0,14,23] { precondition(scroll.update(y) == nil) }
        precondition(scroll.progress == 23.0/24)
        precondition(scroll.update(24) == true && scroll.progress == 1)
        for y:CGFloat in [60,52,58,49] { precondition(scroll.update(y) == nil) }
        precondition(scroll.update(48) == false && scroll.progress == 0)
        precondition(scroll.update(72) == true)
        precondition(scroll.update(0) == false)
        let decay = DockMotion.damping / (2 * DockMotion.mass)
        let omega = sqrt(DockMotion.stiffness / DockMotion.mass - decay * decay)
        let t = 0.240
        let error = exp(-decay*t)*(cos(omega*t)+decay/omega*sin(omega*t))
        precondition(abs(error-0.05) < 0.001)
        let travel = CGRect(x:12,y:60,width:150,height:480)
        precondition(DockMotion.constrained(CGPoint(x:-5,y:570),to:travel) == CGPoint(x:12,y:540))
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

    static func check(fps: Int) {
        var panel = PanelMotion()
        let interval = 1 / CGFloat(fps)
        func advance(to form: PanelMotion.Form) -> [PanelLayout] {
            panel.move(to:form,reduce:false)
            // A feed or playback publication can rebuild the view on any
            // frame. Repeating the same target must not retime the path.
            var uninterrupted = panel
            var frames = [PanelLayout]()
            while panel.running {
                precondition(frames.count < fps*3, "Panel did not settle")
                panel.move(to:form,reduce:false)
                panel.tick(interval)
                uninterrupted.tick(interval)
                let g = panel.layout
                precondition(g == uninterrupted.layout)
                precondition(panel.running == uninterrupted.running)
                precondition(g.width.isFinite && g.height.isFinite && g.y.isFinite)
                for width: CGFloat in [320,375,393,440] {
                    let metrics = PanelMetrics(width:width,floating:true)
                    let glass = metrics.playerFrame(g,overSystemBar:panel.tabsReady)
                    if glass.contact > 0 && glass.opacity > 0 {
                        let bottom = glass.centerY+glass.height/2
                        precondition(bottom <= -metrics.glassHeight/2+1.01)
                        precondition(glass.width <= 2*glass.height)
                        precondition(glass.width <= metrics.playerHeight(g)+0.001)
                    }
                    if metrics.handOpacity(g) > 0 {
                        precondition(-metrics.playerY(g) > metrics.glassHeight/2 + 17*metrics.scale)
                    }
                }
                frames.append(g)
            }
            precondition(panel.tabsReady == (form != .compact))
            precondition(panel.compactReady == (form == .compact))
            if form == .normal || form == .channel {
                precondition(panel.layout == PanelLayout())
                precondition(frames.last?.width == 0)
            }
            for width: CGFloat in [320,375,393,440] {
                let m = PanelMetrics(width:width,floating:true)
                let g = panel.layout
                if form == .expanded {
                    let gap = -m.playerY(g) - (m.glassHeight+m.playerHeight(g))/2
                    precondition(abs(gap-7) < 0.001)
                    let edge = m.baseline-m.playerY(g)+m.playerHeight(g)/2
                    for pitch: CGFloat in [44,56] {
                        precondition(abs(m.railEdge(.above,pitch:pitch)-edge-7) < 0.001)
                        let overlap = edge-m.railEdge(.overlap,pitch:pitch)
                        precondition(overlap > 0 && overlap <= pitch)
                    }
                    precondition(abs(g.width*m.scale-m.glassWidth) < 0.001)
                } else if form == .compact {
                    precondition(m.playerY(g) == 0 && m.playerHeight(g) == m.compactHeight)
                    let side = m.shoulder(g)
                    let center = m.playerFrame(g,overSystemBar:false)
                    precondition(abs(2*side.edge-m.glassWidth) < 0.001)
                    precondition(abs(side.span-side.height) < 0.001)
                    precondition(side.height >= 44 && m.accessoryClear(g,systemTabs:false))
                    let gap = side.edge-side.height-center.width/2
                    precondition(gap > m.mergeDistance && abs(gap-(66*m.scale-m.compactHeight)) < 0.001)
                }
            }
            return frames
        }
        func compact() {
            let g = panel.layout
            precondition(panel.compactReady && !panel.tabsReady && g.content == 1)
            precondition(g.width == 248 && g.height == 48 && g.y == 138)
            // Moving subscriptions to the top leaves four equally spaced items.
            precondition(abs(g.tabPosition(1,count:4,key:"SHORTS")+166) < 0.001)
            precondition(abs(g.tabPosition(3,count:4,key:"SEARCH")-166) < 0.001)
            precondition(abs(g.tabPosition(1,count:5,key:"SHORTS")+166) < 0.001)
            precondition(abs(g.tabPosition(4,count:5,key:"SEARCH")-166) < 0.001)
        }
        for _ in 0..<2 {
            precondition(panel.tabsReady && panel.layout.width == 0)
            let entry = advance(to:.compact)
            precondition(entry.contains { $0.content > 0 && $0.content < 1 })
            precondition(entry.allSatisfy { $0.hand == 0 })
            precondition(entry.allSatisfy { $0.y == 138 })
            precondition(entry.contains { $0.width > 380 })
            let edges = entry.filter { $0.edgePhase != nil }
            precondition(!edges.isEmpty && edges.allSatisfy { !$0.droplet && $0.reach == 0 })
            let start = EdgeContour(edges[0]), end = EdgeContour(panel.layout)
            precondition(start.halfHeight(at:133) > 0 && end.halfHeight(at:133) == 0)
            precondition(end.halfHeight(at:166) == 24 && end.halfHeight(at:-166) == 24)
            for g in edges {
                let phase = g.edgePhase!
                precondition(g.content == panelEase((phase-0.71)/0.29))
                precondition(g.labels == 1-panelEase(phase/0.43))
                let field = EdgeContour(g)
                for x in stride(from:CGFloat(0),through:200,by:4) {
                    precondition(field.halfHeight(at:x) == field.halfHeight(at:-x))
                }
            }
            compact()
            let back = advance(to:.channel)
            precondition(back.allSatisfy { $0.hand == 0 && $0.y == 138 })
            panel.previewBack(0.6,expanded:false)
            precondition(!panel.tabsReady)
            precondition(advance(to:.channel).allSatisfy { $0.hand == 0 })
            _ = advance(to:.compact)
            compact()
            let opening = advance(to:.expanded)
            precondition(panel.layout.width == 380 && panel.layout.y == 78)
            let closing = advance(to:.compact)
            for frames in [opening,closing] {
                precondition(frames.allSatisfy { max($0.stripOpacity,$0.lowerGlassOpacity) == 1 })
                precondition(frames.allSatisfy { $0.stripOpacity + $0.lowerGlassOpacity == 1 })
                let switches = zip(frames,frames.dropFirst()).filter { $0.0.nativeStrip != $0.1.nativeStrip }
                precondition(switches.count == 1)
                let overlap = frames.filter { $0.nativeBlend > 0 && $0.nativeBlend < 1 }
                precondition(overlap.count >= 2)
                for g in overlap where g.nativeBlend >= 0.5 {
                    precondition(abs(g.tabPosition(1,count:5,key:"SHORTS")+72.8) < 0.001)
                    precondition(abs(g.tabPosition(4,count:5,key:"SEARCH")-145.6) < 0.001)
                }
            }
            precondition(opening.last?.nativeBlend == 1 && closing.last?.nativeBlend == 0)
            compact()
            _ = advance(to:.expanded)
            let channelExit = advance(to:.channel)
            panel.previewBack(0.18,expanded:true)
            precondition(panel.layout.bridge > 0 && panel.layout.content == 0)
            _ = advance(to:.channel)
            _ = advance(to:.expanded)
            let exit = advance(to:.normal)
            for frames in [exit,channelExit] {
                let junction = fps/3 - 1
                precondition(frames.firstIndex(where: { $0.droplet }) == junction)
                let circle = frames[junction]
                precondition(abs(circle.width-44.2) < 0.001 && abs(circle.height-44.2) < 0.001)
                precondition(abs(circle.y-72.9) < 0.001 && circle.hand == 1)
                precondition(abs(circle.bump) < 0.001)
                let next = frames[junction+1]
                precondition(next.y > circle.y && next.y < 74 && next.bump < 0)
            }
            precondition(exit.contains { $0.hand == 1 } && panel.layout.hand == 0)
            let m = PanelMetrics(width:440,floating:true)
            let join = exit.map { m.playerFrame($0,overSystemBar:true) }.filter { $0.contact > 0 }
            precondition(join.contains { $0.contact == 1 && $0.opacity > 0 })
            precondition(join.last?.opacity == 0)
            for dome in join where dome.opacity > 0 {
                precondition(dome.opacity == 1)
                if dome.contact == 1 {
                    precondition(abs(dome.centerY + dome.height / 2 + m.glassHeight / 2 - 1) < 0.01)
                }
            }
        }
        // Leave at the first usable frame of disclosure, before settling.
        _ = advance(to:.compact)
        // A swipe can reverse disclosure while the native bar is appearing.
        for _ in 0..<3 {
            panel.move(to:.expanded,reduce:false)
            for _ in 0..<fps where panel.layout.nativeBlend == 0 { panel.tick(interval) }
            precondition(panel.layout.nativeBlend > 0)
            _ = advance(to:.compact)
            compact()
        }
        panel.move(to:.expanded,reduce:false)
        for _ in 0..<fps where !panel.tabsReady { panel.tick(interval) }
        precondition(panel.tabsReady && panel.layout.width > 370)
        _ = advance(to:.normal)
        panel.move(to:.compact,reduce:true)
        compact()
        panel.move(to:.expanded,reduce:true)
        precondition(panel.tabsReady && panel.layout.y == 78)
        print("Panel paths OK","edgeSplit",fps)
    }
}
