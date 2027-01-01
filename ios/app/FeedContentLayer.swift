import SwiftUI
import UIKit
import LiquidSnakeCore

struct FeedInteraction: ViewModifier {
    let locked:Bool
    let allowsRefresh:Bool
    let scope:String
    let model:Presentation

    @MainActor private func refreshFeed() async {
        guard let initial = model.page, initial.scopeKey == scope,
              let command = initial.action("REFRESH") else { return }
        model.perform(command)
        // Activation returns before the FEED snapshot arrives. Keep only the
        // native indicator alive, without issuing a second command.
        var started = false
        let deadline = ProcessInfo.processInfo.systemUptime + 1
        while !Task.isCancelled, let visible = model.page,
              visible.scopeKey == initial.scopeKey, visible.accountEpoch == initial.accountEpoch {
            if visible.loading { started = true }
            else if started || visible.action("REFRESH")?.sameCommand(other:command) != true ||
                        ProcessInfo.processInfo.systemUptime >= deadline { return }
            do { try await Task.sleep(nanoseconds:50_000_000) } catch { return }
        }
    }

    @ViewBuilder func body(content:Content) -> some SwiftUI.View {
        if #available(iOS 16.0,*) {
            if allowsRefresh {
                content.scrollDisabled(locked).refreshable {
                    guard !locked else { return }
                    await refreshFeed()
                }
            } else { content.scrollDisabled(locked) }
        } else { content }
    }
}

struct FeedBlock: Identifiable {
    let id: String
    let cards: [AppleCard]
    var shorts: Bool { cards.first?.kind == "SHORT" }
    static func make(_ rows: [AppleCard],grouped:Bool) -> [FeedBlock] {
        let groups = feedGroups(count:rows.count,grouped:grouped) { rows[$0].kind == "SHORT" }
        return groups.map { indices in
            let first = indices[0]
            return FeedBlock(id:"\(first)-"+rows[first].key,cards:indices.map { rows[$0] })
        }
    }
}

struct FeedScrollObserver: ViewModifier {
    let navigation: NavigationVisibility
    let scope: String
    let enabled: Bool

    @ViewBuilder func body(content:Content) -> some SwiftUI.View {
        if #available(iOS 18.0,*) {
            content.onScrollGeometryChange(for:CGFloat.self) { g in
                let limit = max(0,g.contentSize.height + g.contentInsets.top + g.contentInsets.bottom - g.containerSize.height)
                return min(limit,max(0,g.contentOffset.y + g.contentInsets.top))
            } action: { _, y in
                if enabled { navigation.observe(y,in:scope) }
            }
        } else {
            content.onPreferenceChange(FeedTop.self) { y in
                if enabled { navigation.observe(max(0,-y),in:scope) }
            }
        }
    }
}

struct ScrollMarker: PreferenceKey {
    static var defaultValue: [String:CGFloat] = [:]
    static func reduce(value: inout [String:CGFloat], nextValue: () -> [String:CGFloat]) {
        value.merge(nextValue(),uniquingKeysWith:{_,v in v})
    }
}


// The bookmark store outlives individual lists. It never invalidates the player or the shell.
final class FeedScrollMemory {
    var bookmarks = [String:String]()
    var lastHomeEnd = ""
}

struct FeedContentLayer<Header: SwiftUI.View, Grid: SwiftUI.View, Row: SwiftUI.View, Footer: SwiftUI.View>: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let width, top, bottom: CGFloat
    let searchFilter: String
    let locked: Bool
    let sign: CGFloat
    let memory: FeedScrollMemory
    let navigation: NavigationVisibility
    @ViewBuilder var header: () -> Header
    @ViewBuilder var grid: (String) -> Grid
    @ViewBuilder var row: (FeedBlock,String) -> Row
    @ViewBuilder var footer: () -> Footer
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var homeDirection = 0
    var body: some SwiftUI.View {
        let _ = UIRenderTracker.active?.record(.feed)
        if page.context == "LIBRARY" {
            LibraryView(page:page,model:model,navigation:navigation,top:top,bottom:bottom)
        } else { browsing }
    }
    private var browsing:some SwiftUI.View {
        let rows = page.rows.filter { page.context != "SEARCH" || searchFilter == "ALL" || $0.kind == searchFilter }
        let blocks: [FeedBlock] = page.channelClips ? [] : FeedBlock.make(rows,grouped:page.context == "HOME" || page.context == "SUBSCRIPTIONS")
        let key = page.scopeKey
        let queryKey = page.context == "SEARCH" ? page.query : ""
        let section = page.sections.first(where:{ $0.selected })?.key ?? ""
        let owner = page.context == "HOME" || page.context.hasPrefix("CHANNEL:") ? page.context : key
        let scrollKey = "\(page.accountEpoch):\(owner):\(section):\(queryKey)" + (page.context == "SEARCH" ? ":" + searchFilter : "")
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment:.leading,spacing:0,pinnedViews:[]) {
                    header()
                    SwiftUI.Section {
                    if page.channelClips { grid(scrollKey) }
                    if let start = page.action("START_SHORTS") {
                        Button { model.perform(start) } label: {
                            Label("Смотреть Shorts",systemImage:"play.fill").frame(maxWidth:.infinity,minHeight:44)
                        }.buttonStyle(RCButton(.shared)).padding()
                    }
                    ForEach(blocks) { block in
                        row(block,scrollKey)
                            .background(GeometryReader { geo in
                                Color.clear.preference(key:ScrollMarker.self,value:[block.id:geo.frame(in:.named(scrollKey)).minY])
                            }).id(block.id)
                    }
                    footer()
                    }
                    Color.clear.frame(height:bottom+(page.roots.isEmpty ? 12 : 68)).accessibilityHidden(true)
                }
                .background {
                    if #unavailable(iOS 18.0) {
                        GeometryReader { geo in
                            Color.clear.preference(key:FeedTop.self,value:geo.frame(in:.named(scrollKey)).minY)
                        }
                    }
                }
                .animation(reduceMotion ? nil : .easeOut(duration:0.16),value:page.loading && page.rows.isEmpty)
            }
            // Keep the refresh action and feed drags inside the vertical viewport.
            // The horizontal section strip must not inherit pull-to-refresh.
            .frame(width:width)
            .coordinateSpace(name:scrollKey)
            .modifier(FeedScrollObserver(navigation:navigation,scope:key,
                enabled:!page.watch && !page.shorts && !page.roots.isEmpty && !locked))
            .modifier(FeedInteraction(locked:locked,allowsRefresh:!page.watch && page.context != "SEARCH",scope:page.scopeKey,model:model))
            .simultaneousGesture(DragGesture(minimumDistance:12).onChanged { drag in
                guard page.context == "HOME", abs(drag.translation.height) > abs(drag.translation.width) else { return }
                let direction = drag.translation.height < 0 ? 1 : -1
                if homeDirection != direction {
                    homeDirection = direction
                    if direction == -1 { memory.lastHomeEnd = "" }
                }
            })
            .onPreferenceChange(ScrollMarker.self) { values in
                if page.context == "HOME", homeDirection == 1,
                   blocks.suffix(3).contains(where:{ values[$0.id] != nil }),
                   let current = model.page, current.scopeKey == key, current.context == "HOME",
                   current.rows.last?.key == rows.last?.key, current.rows.count == rows.count,
                   !current.loading, let more = current.action("LOAD_MORE"), let last = blocks.last {
                    let end = scrollKey + ":" + last.id
                    if memory.lastHomeEnd != end {
                        memory.lastHomeEnd = end
                        model.perform(more)
                    }
                }
                if let first = values.filter({ $0.value <= 1 }).max(by:{ $0.value < $1.value }) {
                    memory.bookmarks[scrollKey] = first.key
                } else if let y = values[blocks.first?.id ?? ""], y > 0 {
                    memory.bookmarks.removeValue(forKey:scrollKey)
                }
            }
            .onAppear {
                if page.context == "HOME" { homeDirection = 0 }
                if let item = memory.bookmarks[scrollKey], blocks.contains(where:{ $0.id == item }) || (page.channelClips && rows.contains(where:{ $0.key == item })) {
                    proxy.scrollTo(item,anchor:.top)
                }
            }
            .simultaneousGesture(DragGesture(minimumDistance:26).onEnded { value in
                guard page.context.hasPrefix("CHANNEL:"), !locked, value.startLocation.x > 24,
                      value.startLocation.x < width-24, abs(value.translation.width) > max(56,1.8*abs(value.translation.height)),
                      let index = page.sections.firstIndex(where:{ $0.selected }) else { return }
                let next = index + (sign*value.translation.width < 0 ? 1 : -1)
                if page.sections.indices.contains(next) {
                    model.perform(page.action("SELECT_SECTION",page.sections[next].key))
                }
            })
            .id(scrollKey)
            .transition(page.context.hasPrefix("CHANNEL:") && !reduceMotion ? .asymmetric(insertion:.move(edge:model.channelForward ? .trailing : .leading),removal:.move(edge:model.channelForward ? .leading : .trailing)) : .identity)
        }.animation(page.context.hasPrefix("CHANNEL:") && !reduceMotion ? RCMotion.control(0.28) : nil,value:section).frame(maxWidth:.infinity,maxHeight:.infinity)
    }
}

private struct PlainFeedKey: EnvironmentKey {
    static let defaultValue = false
}
extension EnvironmentValues {
    var plainFeed: Bool {
        get { self[PlainFeedKey.self] }
        set { self[PlainFeedKey.self] = newValue }
    }
}
