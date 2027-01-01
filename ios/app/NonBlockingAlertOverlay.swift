import SwiftUI
import UIKit
import LiquidSnakeCore

/// Only the material card participates in hit testing. No window, dimmer or modal presentation.
@MainActor
struct NonBlockingAlertOverlay: SwiftUI.View {
    let request: LogRequest?
    let message: String
    let dismiss: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.verticalSizeClass) private var verticalSize
    @State private var copied = false

    private var event: TraceEvent? { request?.failure }
    private var key: String? {
        event?.errorId ?? (message.isEmpty ? nil : message)
    }
    private var title: String {
        if event?.data.domain == .disk { return "Ошибка записи журнала" }
        if event?.stage == .fault { return "Сбой приложения" }
        if request?.playback == true { return "Ошибка воспроизведения" }
        return event == nil ? "Liquid Snake" : "Не удалось завершить действие"
    }
    private var description: String {
        if event?.data.domain == .disk {
            return "Часть событий осталась только в памяти. Журнал можно выгрузить из настроек."
        }
        if event?.stage == .fault { return "В работе приложения произошла ошибка. Сведения сохранены в журнале." }
        if event?.data.domain == .timeout { return "Время ожидания истекло. Проверьте соединение и попробуйте снова." }
        if event?.data.domain == .playlistPosition { return "YouTube не подтвердил позицию в плейлисте." }
        if !message.isEmpty { return message }
        if let status = event?.data.status { return "Сервер вернул ошибку HTTP \(status.intValue)." }
        return request?.playback == true ? "Не удалось загрузить видео." : "Попробуйте ещё раз."
    }
    private var transition: AnyTransition {
        reduced ? .opacity : .scale(scale:1.05).combined(with:.opacity)
    }

    var body: some SwiftUI.View {
        ZStack {
            if let key {
                let shape = RoundedRectangle(cornerRadius:14,style:.continuous)
                VStack(spacing:0) {
                    VStack(spacing:5) {
                        Text(title).font(.headline.bold()).accessibilityAddTraits(.isHeader)
                        Text(description).font(.footnote)
                            .lineLimit(verticalSize == .compact ? 4 : 9)
                            .accessibilityIdentifier("failure.message")
                    }
                    .multilineTextAlignment(.center)
                    .padding(.horizontal,16).padding(.vertical,18)
                    Divider()
                    HStack(spacing:0) {
                        if let event, !event.summary.isEmpty {
                            Button {
                                UIPasteboard.general.string = event.summary
                                copied = true
                                UIAccessibility.post(notification:.announcement,argument:"Скопировано")
                            } label: {
                                Text(copied ? "Скопировано" : "Скопировать лог")
                                    .font(.subheadline).multilineTextAlignment(.center)
                                    .minimumScaleFactor(0.8).lineLimit(2)
                                    .padding(.horizontal,4).frame(maxWidth:.infinity,minHeight:44)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("failure.copy")
                            Divider()
                        }
                        Button(action:dismiss) {
                            Text("ОК").font(.body.bold())
                                .frame(maxWidth:.infinity,minHeight:44).contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("failure.close")
                    }
                    .fixedSize(horizontal:false,vertical:true)
                    .buttonStyle(.plain).foregroundStyle(Color.accentColor)
                }
                .frame(width:270)
                .background(.regularMaterial,in:shape)
                .clipShape(shape)
                .contentShape(shape)
                .shadow(color:.black.opacity(0.16),radius:18,y:6)
                .allowsHitTesting(true)
                .accessibilityElement(children:.contain)
                .accessibilityIdentifier("failure.card")
                .accessibilityAction(.escape,dismiss)
                .id(key)
                .transition(transition)
            }
        }
        .animation(.easeInOut(duration:0.2),value:key)
        .onChange(of:key) { _ in copied = false }
    }
}
