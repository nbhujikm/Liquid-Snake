import SwiftUI
import UIKit
import LiquidSnakeCore

// One native alert per screen. Its identity belongs to the request, never to a
// lazily mounted row or to the contents of a changing diagnostic snapshot.
struct ScreenAlert {
    struct Action {
        let title:String
        let role:ButtonRole?
        let run:@MainActor () -> Void
        init(_ title:String,_ role:ButtonRole? = nil,_ run:@escaping @MainActor () -> Void) {
            self.title = title
            self.role = role
            self.run = run
        }
    }
    let title:String
    let message:String
    let actions:[Action]
    var requestID:UUID?

    fileprivate var key:String { requestID?.uuidString ?? title + "\n" + message }
}

private struct ScreenAlerts: ViewModifier {
    let request:ScreenAlert?
    let message:String
    @Environment(\.scenePhase) private var phase
    @State private var dismissedMessage:String?
    @State private var presentedKey:String?

    private var alert:ScreenAlert? {
        if let request { return request }
        guard !message.isEmpty, message != dismissedMessage else { return nil }
        return ScreenAlert(title:"Liquid Snake",message:message,actions:[
            .init("ОК") { dismissedMessage = message }
        ])
    }

    func body(content:Content) -> some SwiftUI.View {
        let pending = alert
        let key = pending?.key
        let visible = SwiftUI.Binding(get:{ key != nil && presentedKey == key },set:{ value in
            if !value && presentedKey == key { presentedKey = nil }
        })
        return content
            .alert(pending?.title ?? "",isPresented:visible,presenting:pending) { dialog in
                ForEach(dialog.actions,id:\.title) { action in
                    Button(action.title,role:action.role) { action.run() }
                }
            } message: { dialog in
                if !dialog.message.isEmpty { Text(dialog.message) }
            }
            .onChange(of:message) { _ in dismissedMessage = nil }
            .task(id:phase == .active ? key : nil) { @MainActor in
                // Present only from a mounted screen in the active scene.
                if !Task.isCancelled && phase == .active { presentedKey = key }
            }
    }
}

extension SwiftUI.View {
    func screenAlert(_ request:ScreenAlert? = nil,message:String = "") -> some SwiftUI.View {
        modifier(ScreenAlerts(request:request,message:message))
    }

    @ViewBuilder func opaqueSheet(_ color:UIColor = .systemBackground) -> some SwiftUI.View {
        if #available(iOS 16.4, *) {
            presentationBackground(Color(uiColor:color))
        } else {
            background(Color(uiColor:color).ignoresSafeArea())
        }
    }
}

struct LogRequest: Identifiable {
    let id = UUID()
    let failure: TraceEvent?
    let retry: AppleItem?
    var playback = false
}

// The view retains only presentation requests. SUPERVISOR owns the journal.
@MainActor
final class LogModel: ObservableObject {
    @Published private(set) var state: TraceState?
    @Published private(set) var next: LogRequest?
    private var queue = [LogRequest]()
    private var lastAlert: String?

    private(set) var lastFailure: LogRequest?

    func receive(_ value:TraceState, page:ApplePage?) {
        state = value
        let events = value.alerts
        guard let latest = events.last?.errorId else {
            lastAlert = nil
            lastFailure = nil
            return
        }
        guard latest != lastAlert else { return }
        let start = events.lastIndex { $0.errorId == lastAlert }.map { $0 + 1 } ?? 0
        lastAlert = latest
        for event in events.dropFirst(start) {
            let play = value.current.events.contains {
                $0.trace == event.trace && ($0.generation != nil || $0.action == "PLAY_PLAYLIST")
            }
            let retry = play ? page?.items.first { $0.action == "RETRY_PLAYBACK" } : nil
            let request = LogRequest(failure:event,retry:retry,playback:play)
            lastFailure = request
            enqueue(request)
        }
    }

    func history() {
        if let next { queue.insert(next,at:0) }
        next = LogRequest(failure:nil,retry:nil)
    }
    private func enqueue(_ request:LogRequest) {
        if next == nil { next = request }
        else {
            if queue.count >= 32 { queue.removeFirst() }
            queue.append(request)
        }
    }
    func consume() {
        next = queue.isEmpty ? nil : queue.removeFirst()
    }
}

private struct SharedLog: Identifiable {
    let url: URL
    var id: URL { url }
}

private struct LogShare: UIViewControllerRepresentable {
    let file: SharedLog
    let completion: (Bool) -> Void
    func makeUIViewController(context:Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems:[file.url],applicationActivities:nil)
        controller.completionWithItemsHandler = { _,_,_,error in
            try? FileManager.default.removeItem(at:file.url)
            DispatchQueue.main.async { completion(error != nil) }
        }
        return controller
    }
    func updateUIViewController(_ controller:UIActivityViewController,context:Context) {}
}

struct LogSheet: SwiftUI.View {
    @ObservedObject var logs: LogModel
    let request: LogRequest
    let page: ApplePage?
    let perform: (AppleItem,String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var selected: String?
    @State private var copied = false
    @State private var details: LogRequest?
    private var selection: LogRequest { details ?? request }
    @State private var pendingClear: AppleItem?
    @State private var preparing = false
    @State private var file: SharedLog?
    @State private var problem: String?

    private var session: TraceSession? {
        guard let state = logs.state else { return nil }
        return state.previous.first { $0.id == selected } ?? state.current
    }
    private var rows: [TraceEvent] {
        guard let session else { return [] }
        if let event = selection.failure { return session.events.filter { $0.trace == event.trace } }
        if query.isEmpty { return session.events }
        let traces = Set(session.events.filter { $0.errorId?.localizedCaseInsensitiveContains(query) == true }.map(\.trace))
        return session.events.filter { traces.contains($0.trace) }
    }
    private func command(_ action:String) -> AppleItem? { page?.items.first { $0.action == action } }
    private var clearConfirmation:ScreenAlert? {
        guard !preparing, let original = pendingClear,
              let clear = command("SUPERVISOR.CLEAR"), clear.sameCommand(other:original) else { return nil }
        return ScreenAlert(title:"Удалить журналы всех сеансов?",message:"",actions:[
            .init("Удалить",.destructive) {
                guard pendingClear?.sameCommand(other:clear) == true, !preparing else { return }
                pendingClear = nil
                selected = nil
                query = ""
                perform(clear,"")
            },
            .init("Отмена",.cancel) { pendingClear = nil }
        ])
    }

    private var retry: AppleItem? {
        guard let original = selection.retry, let current = command("RETRY_PLAYBACK"),
              current.sameCommand(other:original), logs.state?.alert?.errorId == selection.failure?.errorId else { return nil }
        return current
    }

    @ViewBuilder private var heading: some SwiftUI.View {
        if let event = selection.failure {
            Text("Не удалось завершить действие").font(.title2.bold()).accessibilityAddTraits(.isHeader)
            Text(event.summary).textSelection(.enabled)
            if event.data.status?.intValue == 403 {
                Text("Сервер отклонил запрос. Причина отказа неизвестна.")
            }
            Button {
                UIPasteboard.general.string = event.summary
                copied = true
                UIAccessibility.post(notification:.announcement,argument:"Скопировано")
            } label: { Label(copied ? "Скопировано" : "Скопировать",systemImage:"doc.on.doc") }
            if retry != nil {
                Button("Повторить") {
                    if let item = retry { perform(item,""); dismiss() }
                }
            }
        } else if let state = logs.state {
            Text("Диагностика").font(.title.bold()).accessibilityAddTraits(.isHeader)
            if selected == nil, let last = logs.lastFailure {
                Button("Последняя ошибка") { details = last }
                    .accessibilityIdentifier("diagnostics.lastFailure")
            }
            Menu {
                Button("Текущий сеанс") { selected = nil }
                ForEach(state.previous,id:\.id) { item in
                    Button(item.events.first?.time ?? item.id) { selected = item.id }
                }
            } label: {
                Label(selected == nil ? "Текущий сеанс" : session?.events.first?.time ?? "История",systemImage:"clock")
            }
            TextField("Найти по ID ошибки",text:$query).textFieldStyle(.roundedBorder)
                .autocorrectionDisabled().textInputAutocapitalization(.never)
            if let detail = command("SUPERVISOR.DETAIL") {
                Toggle("Подробный журнал",isOn:SwiftUI.Binding(get:{ detail.checked },set:{ enabled in
                    if enabled != detail.checked { perform(detail,"") }
                }))
            }
            if let clear = command("SUPERVISOR.CLEAR") {
                Button("Очистить журнал",role:.destructive) { pendingClear = clear }
                    .disabled(preparing)
                    .accessibilityIdentifier("diagnostics.clear")
            }
        }
    }

    var body: some SwiftUI.View {
        VStack(alignment:.leading,spacing:0) {
            HStack {
                if details != nil {
                    Button("Назад") { details = nil; copied = false }.disabled(preparing)
                }
                Text("Liquid Snake").font(.headline)
                Spacer()
                Button("Закрыть") { dismiss() }.disabled(preparing)
            }.padding()
            Divider()
            ScrollView {
                LazyVStack(alignment:.leading,spacing:16) {
                    heading
                    if let session {
                        Text("Сеанс " + session.id).font(.footnote).textSelection(.enabled)
                        if session.incomplete {
                            Label("Журнал неполный",systemImage:"exclamationmark.triangle").foregroundColor(.orange)
                        }
                    }
                    if let export = command("SUPERVISOR.EXPORT") {
                        Button {
                            problem = nil
                            preparing = true
                            perform(export,selection.failure?.errorId ?? session?.id ?? "")
                        } label: {
                            Label("Выгрузить логи",systemImage:"square.and.arrow.up")
                                .frame(maxWidth:.infinity,minHeight:34)
                        }.buttonStyle(.borderedProminent).disabled(preparing || logs.state?.exporting == true)
                    }
                    if preparing { ProgressView("Подготовка архива") }
                    if selection.failure != nil {
                        DisclosureGroup("Подробнее") { timeline }
                    } else { timeline }
                }.padding()
            }
        }
        .screenAlert(clearConfirmation)
        .overlay {
            NonBlockingAlertOverlay(request:nil,message:file == nil ? problem ?? logs.state?.problem ?? "" : "") {
                problem = ""
            }
        }
        .interactiveDismissDisabled(preparing)
        .onChange(of:logs.state?.problem) { message in if message != nil { preparing = false } }
        .onChange(of:logs.state?.archive?.name) { name in
            guard preparing, let archive = logs.state?.archive, archive.name == name else { return }
            share(archive)
        }
        .sheet(item:$file,onDismiss:{ preparing = false }) { item in
            LogShare(file:item) { failed in
                if failed { problem = "Не удалось передать архив. Повторите выгрузку." }
                file = nil
                preparing = false
            }.opaqueSheet()
        }
    }

    private var timeline: some SwiftUI.View {
        LazyVStack(alignment:.leading,spacing:12) {
            ForEach(rows,id:\.number) { row in
                Divider()
                Text(row.summary).font(.footnote.monospacedDigit()).textSelection(.enabled)
                    .foregroundColor(row.errorId == nil ? .primary : .red)
            }
        }
    }

    private func share(_ archive:TraceArchive) {
        DispatchQueue.global(qos:.userInitiated).async {
            do {
                guard let bytes = Data(base64Encoded:archive.encoded()) else { throw CocoaError(.fileReadCorruptFile) }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent(archive.name)
                try bytes.write(to:url,options:[.atomic,.completeFileProtection])
                DispatchQueue.main.async { file = SharedLog(url:url) }
            } catch {
                DispatchQueue.main.async {
                    problem = "Не удалось сохранить архив. Можно скопировать сведения или повторить выгрузку."
                    preparing = false
                }
            }
        }
    }
}
