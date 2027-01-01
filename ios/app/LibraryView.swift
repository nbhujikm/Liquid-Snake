import SwiftUI
import LiquidSnakeCore

extension SwiftUI.View {
    func playbackProgress(_ value:Double) -> some SwiftUI.View {
        overlay(alignment:.bottom) {
            if value.isFinite && value > 0 {
                GeometryReader { proxy in
                    ZStack(alignment:.leading) {
                        Rectangle().fill(.black.opacity(0.35))
                        Rectangle().fill(Color.accentColor)
                            .frame(width:proxy.size.width * CGFloat(min(1,value)))
                    }
                }.frame(height:3).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
    }
}

struct LibraryView: SwiftUI.View {
    let page: ApplePage
    let model: Presentation
    let navigation: NavigationVisibility
    let top, bottom: CGFloat
    @State private var filter = ""
    @State private var confirming: AppleItem?
    @FocusState private var editing: Bool

    private var matches:[AppleCard] {
        let text = filter.trimmingCharacters(in:.whitespacesAndNewlines)
        if text.isEmpty { return page.rows }
        return page.rows.filter {
            $0.title.localizedCaseInsensitiveContains(text) || $0.author.localizedCaseInsensitiveContains(text)
        }
    }

    var body:some SwiftUI.View {
        let cards = matches
        VStack(spacing:0) {
            HStack {
                Text("Библиотека").font(.title.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                if let clear = page.action("FEED.CLEAR_HISTORY") {
                    Button(role:.destructive) {
                        editing = false
                        confirming = clear
                    } label: {
                        Image(systemName:"trash").frame(width:44,height:44)
                    }.accessibilityLabel("Очистить историю").accessibilityIdentifier("history.clear")
                }
            }.padding(.horizontal,16)
            if !page.rows.isEmpty {
                HStack(spacing:10) {
                    Image(systemName:"magnifyingglass").foregroundStyle(.secondary)
                    TextField("Поиск в истории",text:$filter).focused($editing)
                        .submitLabel(.done).onSubmit { editing = false }
                    if !filter.isEmpty {
                        Button { filter = "" } label: {
                            Image(systemName:"xmark.circle.fill").frame(width:44,height:44)
                        }.accessibilityLabel("Очистить поиск")
                    }
                }.padding(.leading,14).frame(minHeight:44)
                    .background(Color(uiColor:.secondarySystemBackground),in:Capsule())
                    .padding(.horizontal,16).padding(.vertical,8)
            }
            if cards.isEmpty {
                VStack(spacing:12) {
                    Image(systemName:"clock.arrow.circlepath").font(.largeTitle)
                    Text(page.rows.isEmpty ? "История пока пуста" : "Ничего не найдено").font(.headline)
                    if page.rows.isEmpty { Text("Просмотры хранятся только на этом устройстве.").font(.subheadline) }
                }.multilineTextAlignment(.center).padding().foregroundStyle(.secondary)
                    .frame(maxWidth:.infinity,maxHeight:.infinity)
            } else {
                List {
                    ForEach(cards,id:\.key) { card in
                        historyRow(card)
                            .listRowInsets(EdgeInsets(top:8,leading:16,bottom:8,trailing:16))
                            .swipeActions(edge:.trailing) {
                                if let remove = page.action("FEED.REMOVE_HISTORY",card.key) {
                                    Button(role:.destructive) { model.perform(remove) } label: {
                                        Label("Удалить",systemImage:"trash")
                                    }
                                }
                            }
                    }
                    Color.clear.frame(height:bottom+80).listRowSeparator(.hidden).accessibilityHidden(true)
                }.listStyle(.plain)
                    .modifier(FeedScrollObserver(navigation:navigation,scope:page.scopeKey,enabled:!editing))
            }
        }.padding(.top,top)
            .background(Color(uiColor:.systemBackground))
            .background {
                if let clear = confirming {
                    SystemAlertPresenter(title:"Очистить историю просмотров?",
                        message:"Все записи и сохранённые позиции на этом устройстве будут удалены.",
                        actions:[.init("Очистить",.destructive) { confirming = nil; model.perform(clear) },
                                 .init("Отмена",.cancel) { confirming = nil }]).anchored
                }
            }
            .onChange(of:page.rows.isEmpty) { empty in
                if empty { filter = ""; confirming = nil }
            }
    }

    private func historyRow(_ card:AppleCard) -> some SwiftUI.View {
        let play = page.action("PLAY",card.key)
        return Button {
            editing = false
            model.perform(play)
        } label: {
            HStack(spacing:12) {
                Artwork(source:card.imageURL,localOnly:true)
                    .frame(width:112,height:68).playbackProgress(card.progress)
                    .clipShape(ContainerRelativeShape())
                VStack(alignment:.leading,spacing:4) {
                    Text(card.title.isEmpty ? "Видео "+card.key : card.title)
                        .font(.subheadline.weight(.semibold)).lineLimit(2)
                    if !card.author.isEmpty {
                        Text(card.author).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    HStack(spacing:6) {
                        if card.kind == "SHORT" { Text("Shorts") }
                        if card.progress >= 0.95 { Text("Просмотрено") }
                        else if card.progress > 0 { Text(card.progress,format:.percent.precision(.fractionLength(0))) }
                    }.font(.caption2).foregroundStyle(.secondary)
                }.multilineTextAlignment(.leading)
            }.frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(play == nil)
            .accessibilityIdentifier("history.video")
    }
}
