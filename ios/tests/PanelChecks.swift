import Foundation

// Compile against the same PanelMotion as the app. Drive real time steps,
// including the first frame after switching away from a normal root.
@main
struct PanelChecks {
    static func main() {
        for fps in [60,120] {
            for variant in ShortsVariant.allCases {
                check(variant, fps:fps)
            }
        }
    }

    static func check(_ variant: ShortsVariant, fps: Int) {
        var panel = PanelMotion()
        let interval = 1 / CGFloat(fps)
        func advance(to form: PanelMotion.Form) -> [PanelLayout] {
            panel.move(to:form,choice:variant,reduce:false)
            // A feed or playback publication can rebuild the view on any
            // frame. Repeating the same target must not retime the path.
            var uninterrupted = panel
            var frames = [PanelLayout]()
            while panel.running {
                precondition(frames.count < fps*3, "Panel did not settle")
                panel.move(to:form,choice:variant,reduce:false)
                panel.tick(interval)
                uninterrupted.tick(interval)
                let g = panel.layout
                precondition(g == uninterrupted.layout)
                precondition(panel.running == uninterrupted.running)
                precondition(g.width.isFinite && g.height.isFinite && g.y.isFinite)
                for width: CGFloat in [320,375,393,440] {
                    let metrics = PanelMetrics(width:width,floating:true)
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
                    precondition(abs(g.width*m.scale-m.glassWidth) < 0.001)
                } else if form == .compact {
                    precondition(m.playerY(g) == 0 && m.playerHeight(g) == m.compactHeight)
                }
            }
            return frames
        }
        func compact() {
            let g = panel.layout
            precondition(panel.compactReady && !panel.tabsReady && g.content == 1)
            precondition(g.width == 248 && g.height == 48 && g.y == 138)
            precondition(abs(g.tabPosition(1,count:5,key:"SHORTS")+166) < 0.001)
            precondition(abs(g.tabPosition(4,count:5,key:"SEARCH")-166) < 0.001)
        }
        for _ in 0..<2 {
            precondition(panel.tabsReady && panel.layout.width == 0)
            let entry = advance(to:.compact)
            precondition(entry.contains { $0.content > 0 && $0.content < 1 })
            precondition(entry.allSatisfy { $0.hand == 0 })
            if variant == .dropletFirst {
                let circle = entry.firstIndex { abs($0.width-44.2) < 0.001 && abs($0.y-72.9) < 0.001 }!
                precondition(abs(CGFloat(circle+1)*interval-0.145) < 2*interval)
            } else {
                precondition(entry.allSatisfy { $0.y == 138 })
                precondition(entry.contains { $0.width > 380 })
            }
            compact()
            let back = advance(to:.channel)
            precondition(back.contains { $0.hand > 0 } == (variant == .dropletFirst))
            panel.previewBack(0.6,expanded:false)
            precondition(!panel.tabsReady)
            precondition(advance(to:.channel).allSatisfy { $0.hand == 0 })
            _ = advance(to:.compact)
            compact()
            _ = advance(to:.expanded)
            precondition(panel.layout.width == 380 && panel.layout.y == 78)
            _ = advance(to:.compact)
            compact()
            _ = advance(to:.expanded)
            _ = advance(to:.channel)
            _ = advance(to:.expanded)
            let exit = advance(to:.normal)
            precondition(exit.contains { $0.hand == 1 } && panel.layout.hand == 0)
        }
        // Leave at the first usable frame of disclosure, before settling.
        _ = advance(to:.compact)
        panel.move(to:.expanded,choice:variant,reduce:false)
        for _ in 0..<fps where !panel.tabsReady { panel.tick(interval) }
        precondition(panel.tabsReady && panel.layout.width > 370)
        _ = advance(to:.normal)
        panel.move(to:.compact,choice:variant,reduce:true)
        compact()
        panel.move(to:.expanded,choice:variant,reduce:true)
        precondition(panel.tabsReady && panel.layout.y == 78)
        print("Panel paths OK",variant.rawValue,fps)
    }
}
