import SwiftUI
import UIKit
import LiquidSnakeCore

struct FeedTop:PreferenceKey {
    static var defaultValue:CGFloat = 0
    static func reduce(value:inout CGFloat,nextValue:()->CGFloat) { value = nextValue() }
}

private struct SnakeMark:SwiftUI.View {
    var body:some SwiftUI.View {
        Canvas { ctx,size in
            let unit = size.width/1024
            ctx.scaleBy(x:unit,y:unit)
            var trail = Path()
            trail.move(to:CGPoint(x:700,y:248))
            trail.addLine(to:CGPoint(x:396,y:248))
            trail.addArc(center:CGPoint(x:396,y:380),radius:132,startAngle:.degrees(-90),endAngle:.degrees(90),clockwise:true)
            trail.addLine(to:CGPoint(x:628,y:512))
            trail.addArc(center:CGPoint(x:628,y:644),radius:132,startAngle:.degrees(-90),endAngle:.degrees(90),clockwise:false)
            trail.addLine(to:CGPoint(x:300,y:776))
            ctx.stroke(trail,with:.color(Color(red:0.27,green:0.94,blue:0.79)),style:StrokeStyle(lineWidth:116,lineCap:.round))
            var arrow = Path()
            arrow.move(to:CGPoint(x:635,y:137))
            arrow.addLine(to:CGPoint(x:820,y:248))
            arrow.addLine(to:CGPoint(x:635,y:359))
            arrow.closeSubpath()
            ctx.fill(arrow,with:.color(.white))
        }.frame(width:36,height:36).background(LinearGradient(colors:[Color(red:0.06,green:0.20,blue:0.27),Color(red:0.025,green:0.035,blue:0.09)],startPoint:.topLeading,endPoint:.bottomTrailing)).snakeCorners()
            .accessibilityHidden(true)
    }
}

struct SectionStripBounds: PreferenceKey {
    static let defaultValue: [String:CGRect] = [:]
    static func reduce(value:inout [String:CGRect],nextValue:()->[String:CGRect]) {
        value.merge(nextValue(),uniquingKeysWith:{ _,new in new })
    }
}

// Scope this to the strip's own scroll view, including on iOS 15.
struct StripScrollConfiguration: UIViewRepresentable {
    final class Marker: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            var ancestor = superview
            while let view = ancestor {
                if let scroll = view as? UIScrollView {
                    scroll.refreshControl = nil
                    scroll.alwaysBounceVertical = false
                    scroll.bounces = false
                    return
                }
                ancestor = view.superview
            }
        }
    }
    func makeUIView(context:Context) -> Marker { Marker() }
    func updateUIView(_ view:Marker,context:Context) {}
}

private struct BrowseChips:SwiftUI.View {
    let page:ApplePage
    let model:Presentation
    @Environment(\.accessibilityReduceMotion) private var reduced
    var main:Bool { page.context == "HOME" || page.context == "SUBSCRIPTIONS" }

    private func chip(_ text:String,_ selected:Bool,_ item:AppleItem?) -> some SwiftUI.View {
        Button { model.perform(item) } label: {
            Text(text).font(.subheadline.weight(.semibold)).lineLimit(1)
                .foregroundColor(selected ? Color(uiColor:.systemBackground) : Color.primary)
                .padding(.horizontal,14).frame(height:34)
                .background(selected ? Color.primary : Color.primary.opacity(0.09),in:Capsule())
                .frame(minHeight:44).contentShape(Capsule())
        }.buttonStyle(RCButton(.shared)).disabled(item == nil)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }
    var body:some SwiftUI.View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal,showsIndicators:false) {
                HStack(spacing:7) {
                    if main {
                        let all = page.sections.first { $0.key == "all" }
                        let home = page.action("CONTROL.HOME_SECTION","all") ?? page.action("SELECT_ROOT","HOME") ?? page.action("SELECT_SECTION","all")
                        chip("Главная",page.context == "HOME" && (all?.selected ?? true),home).accessibilityIdentifier("home.primary")
                        if page.root == "SUBSCRIPTIONS" || page.action("SELECT_ROOT","SUBSCRIPTIONS") != nil {
                            chip("Подписки",page.root == "SUBSCRIPTIONS",page.action("SELECT_ROOT","SUBSCRIPTIONS"))
                        }
                    }
                    ForEach(page.sections,id:\.key) { section in
                        if !main || !["all","clips","videos"].contains(section.key) {
                            chip(section.title,section.selected,page.action("CONTROL.HOME_SECTION",section.key) ?? page.action("SELECT_SECTION",section.key)).id(section.key)
                        }
                    }
                }.padding(.horizontal,16)
                .background(StripScrollConfiguration().allowsHitTesting(false))
            }
            .onChange(of:page.sections.first { $0.selected }?.key) { key in
                if let key { withAnimation(reduced ? nil : NavigationMotion.spring) { proxy.scrollTo(key,anchor:.center) } }
            }
        }.frame(height:48)
        .contentShape(Rectangle())
        .background(GeometryReader { geo in
            Color.clear.preference(key:SectionStripBounds.self,
                                   value:[page.scopeKey:geo.frame(in:.global)])
        })
    }
}

private struct ChannelActions:SwiftUI.View {
    let page:ApplePage
    let model:Presentation
    let compact:Bool
    let width:CGFloat
    @State private var sharing = false
    @State private var info = false
    private var url:URL? {
        guard !page.channelKey.isEmpty else { return nil }
        return URL(string:"https://www.youtube.com/channel/")?.appendingPathComponent(page.channelKey)
    }
    var body:some SwiftUI.View {
        HStack(spacing:4) {
            if compact {
                SubscriptionButton(page:page,model:model) {
                    Image(systemName:page.subscribed ? "checkmark" : "plus").font(.headline).frame(width:44,height:44)
                }.buttonStyle(RCButton(.shared))
            }
            if (!compact || width >= 370), let item = page.sections.first(where:{ ["posts","community"].contains($0.key) }),
               let command = page.action("SELECT_SECTION",item.key) {
                Glyph(name:"person.2",title:"Сообщество") { model.perform(command) }
            }
            Menu {
                if compact && width < 370, let item = page.sections.first(where:{ ["posts","community"].contains($0.key) }),
                   let command = page.action("SELECT_SECTION",item.key) {
                    Button("Сообщество") { model.perform(command) }
                }
                if url != nil && !model.emulating { Button("Поделиться каналом") { sharing = true } }
                Button("О канале") { info = true }
                if let block = page.action(page.blocked ? "FEED.UNBLOCK_CHANNEL" : "FEED.BLOCK_CHANNEL") {
                    Button(page.blocked ? "Разблокировать в Liquid Snake" : "Заблокировать в Liquid Snake") {
                        model.perform(block)
                    }
                }
                if !model.emulating, let url {
                    Link("Пожаловаться в YouTube",destination:url.appendingPathComponent("about"))
                    if let help = URL(string:"https://support.google.com/youtube/") {
                        Link("Справка и отзывы",destination:help)
                    }
                }
            } label: {
                Image(systemName:"ellipsis").frame(width:44,height:44)
            }.accessibilityLabel("Ещё")
        }
        .sheet(isPresented:$sharing) { if let url { ShareSheet(url:url).opaqueSheet() } }
        .sheet(isPresented:$info) {
            ScrollView {
                VStack(alignment:.leading,spacing:14) {
                    HStack {
                        Text("О канале").font(.title.bold())
                        Spacer()
                        Glyph(name:"xmark",title:"Закрыть") { info = false }
                    }
                    Text(page.channelName).font(.headline)
                    Text([page.channelHandle,page.channelStats].filter{ !$0.isEmpty }.joined(separator:" · ")).foregroundColor(.secondary)
                    DescriptionText(page.channelText).textSelection(.enabled)
                }.padding(20)
            }.opaqueSheet()
        }
    }
}

// The channel artwork stays mounted as it travels from the cover into the toolbar.
struct ContextualActionsLayer: ViewModifier {
    private struct Selection: Equatable {
        let context: String
        let section: String?
    }
    private var selection: Selection {
        Selection(context:page.context,section:page.sections.first { $0.selected }?.key)
    }
    let page:ApplePage
    let model:Presentation
    let width,top:CGFloat
    let headerSpace:Namespace.ID
    @State private var scroll:CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduced
    private var channel:Bool { page.context.hasPrefix("CHANNEL:") }
    private var home:Bool { page.context == "HOME" || page.context == "SUBSCRIPTIONS" }
    private var layout:ChannelHeaderLayout {
        ChannelHeaderLayout(width:width,top:top,hasBanner:!page.channelBanner.isEmpty,scroll:scroll,reduced:reduced)
    }
    private var progress:CGFloat { layout.progress }
    // Observe the vertical scroll view itself. Lazy rows and horizontal topic
    // lists are not reliable references for the offset of this viewport.
    @ViewBuilder func body(content:Content) -> some SwiftUI.View {
        if channel {
            if #available(iOS 18.0,*) {
                content.onScrollGeometryChange(for:CGFloat.self) { geometry in
                    ChannelHeaderLayout.offset(y:geometry.contentOffset.y,inset:geometry.contentInsets.top,width:width,top:top)
                } action: { _, offset in
                    scroll = offset
                }
                .overlay(alignment:.top) { bar }
            } else {
                content.onPreferenceChange(FeedTop.self) { scroll = -$0 }
                    .overlay(alignment:.top) { bar }
            }
        } else if home || page.context == "NOTIFICATIONS" {
            // A fixed safe-area bar contributes its own inset and lets iOS
            // cover both rows with a single native scroll edge.
            if #available(iOS 26.0,*) {
                content.scrollEdgeEffectStyle(.hard,for:.top)
                    .safeAreaBar(edge:.top,spacing:0) { bar }
            } else {
                content.safeAreaInset(edge:.top,spacing:0) {
                    bar.background(Color(uiColor:.systemBackground))
                }
            }
        } else {
            content
        }
    }

    private var channelBackdrop:some SwiftUI.View { Color(uiColor:.systemBackground) }

    @Environment(\.shellChrome) private var chrome
    private var bar:some SwiftUI.View {
        header.chromeVisible(chrome.showsFeed)
    }
    private var header:some SwiftUI.View {
        VStack(spacing:0) {
            ZStack {
                if home {
                    HStack(spacing:9) {
                        SnakeMark()
                        Text("Liquid Snake").font(.title3.bold())
                        Spacer()
                        if let bell = page.action("OPEN_NOTIFICATIONS") {
                            Glyph(name:"bell",title:"Уведомления") { model.perform(bell) }
                                .matchedGeometryEffect(id:"primaryControl",in:headerSpace,properties:.position)
                                .accessibilityIdentifier("home.notifications")
                        }
                    }
                } else {
                    HStack {
                        if let back = page.action("BACK") {
                            Glyph(name:"chevron.backward",title:"Назад") { model.perform(back) }
                                .transition(.opacity).accessibilityIdentifier(channel ? "hierarchy.back" : "notifications.back")
                        }
                        Spacer()
                        if channel { ChannelActions(page:page,model:model,compact:progress > 0.8,width:width) }
                    }
                    if !channel { Text("Уведомления").font(.headline).accessibilityIdentifier("notifications.title") }
                }
            }.frame(height:54).padding(.horizontal,16).contentShape(Rectangle())
            if home { BrowseChips(page:page,model:model).matchedGeometryEffect(id:"topicStrip",in:headerSpace,properties:.position) }
            if channel && !page.sections.isEmpty {
                Color.clear.frame(height:layout.gap).allowsHitTesting(false).accessibilityHidden(true)
                BrowseChips(page:page,model:model)
                    .background { Color(uiColor:.systemBackground).opacity(Double(1-progress)) }
            }
        }
        .animation(reduced ? nil : NavigationMotion.spring,value:selection)
        .padding(.top,top)
        .frame(maxWidth:.infinity)
        .background(alignment:.top) {
            if channel {
                channelBackdrop
                    .frame(height:top+54+(page.sections.isEmpty ? 0 : 48))
                    .opacity(Double(progress))
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .overlay(alignment:.topLeading) {
            if channel && !page.channelName.isEmpty {
                Artwork(source:page.channelImage,avatar:true,fallback:page.channelName)
                    .frame(width:layout.side,height:layout.side).snakeCorners()
                    .offset(x:layout.center.x-layout.side/2,y:layout.center.y-layout.side/2)
                    .allowsHitTesting(false)
                    .accessibilityElement(children:.ignore)
                    .accessibilityLabel("Аватар канала "+page.channelName)
                    .accessibilityIdentifier("channel.avatar")
            }
        }
    }
}

struct ContextVisibility: ViewModifier {
    @Environment(\.shellChrome) private var chrome
    func body(content:Content) -> some SwiftUI.View { content.chromeVisible(chrome.showsActions) }
}
