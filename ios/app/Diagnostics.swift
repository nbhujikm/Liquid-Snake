import SwiftUI
import UIKit
import LiquidSnakeCore

// Never make this window key. The underlying screen owns input and navigation.
private final class NoticeWindow: UIWindow {
    override var canBecomeKey: Bool { false }

    override func point(inside point:CGPoint,with event:UIEvent?) -> Bool {
        guard let host = rootViewController as? NoticeController else { return false }
        return host.banner.view.frame.contains(point)
    }
}

private final class NoticeController: UIViewController {
    let banner = UIHostingController(rootView:AnyView(EmptyView()))
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        addChild(banner)
        banner.view.backgroundColor = .clear
        view.addSubview(banner.view)
        banner.didMove(toParent:self)
    }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let area = view.safeAreaLayoutGuide.layoutFrame.insetBy(dx:12,dy:6)
        guard area.width > 0, area.height > 0 else { return }
        let width = min(area.width,520)
        let size = banner.sizeThatFits(in:CGSize(width:width,height:area.height))
        banner.view.frame = CGRect(x:area.midX-width/2,y:area.minY,width:width,height:min(area.height,ceil(size.height)))
    }
}

struct NoticeAnchor: UIViewRepresentable {
    let content: AnyView
    final class Anchor: UIView {
        private var notice: NoticeWindow?
        var content = AnyView(EmptyView())
        override func didMoveToWindow() {
            super.didMoveToWindow()
            hide()
            guard let scene = window?.windowScene else { return }
            let overlay = NoticeWindow(windowScene:scene)
            overlay.windowLevel = UIWindow.Level(rawValue:UIWindow.Level.normal.rawValue + 1)
            overlay.backgroundColor = .clear
            overlay.rootViewController = NoticeController()
            notice = overlay
            update()
            overlay.isHidden = false
        }
        func update() {
            guard let host = notice?.rootViewController as? NoticeController else { return }
            host.banner.rootView = content
            host.view.setNeedsLayout()
        }
        func hide() {
            notice?.isHidden = true
            notice?.rootViewController = nil
            notice = nil
        }
    }
    func makeUIView(context:Context) -> Anchor { Anchor() }
    func updateUIView(_ anchor:Anchor,context:Context) {
        anchor.content = content
        anchor.update()
    }
    static func dismantleUIView(_ anchor:Anchor,coordinator:()) { anchor.hide() }
}

extension SwiftUI.View {
    @ViewBuilder func opaqueSheet() -> some SwiftUI.View {
        if #available(iOS 16.4, *) {
            presentationBackground(Color(uiColor:.systemBackground))
        } else {
            background(Color(uiColor:.systemBackground).ignoresSafeArea())
        }
    }
}

struct LogRequest: Identifiable {
    let id = UUID()
    let failure: TraceEvent?
    let retry: AppleItem?
}

// The view retains only presentation requests. SUPERVISOR owns the journal.
final class LogModel: ObservableObject {
    @Published private(set) var state: TraceState?
    @Published private(set) var next: LogRequest?
    private var queue = [LogRequest]()
    private var lastAlert: String?

    func receive(_ value:TraceState, page:ApplePage?) {
        state = value
        guard let event = value.alert, let key = event.errorId, key != lastAlert else { return }
        lastAlert = key
        let play = value.current.events.contains { $0.trace == event.trace && $0.generation != nil }
        let retry = play ? page?.items.first { $0.action == "RETRY_PLAYBACK" } : nil
        enqueue(LogRequest(failure:event,retry:retry))
    }

    func history() {
        if let next { queue.insert(next,at:0) }
        next = LogRequest(failure:nil,retry:nil)
    }
    private func enqueue(_ request:LogRequest) {
        if next == nil { next = request }
        else if queue.count < 8 { queue.append(request) }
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
    @State private var confirmClear = false
    @State private var preparing = false
    @State private var file: SharedLog?
    @State private var problem: String?

    private var session: TraceSession? {
        guard let state = logs.state else { return nil }
        return state.previous.first { $0.id == selected } ?? state.current
    }
    private var rows: [TraceEvent] {
        guard let session else { return [] }
        if let event = request.failure { return session.events.filter { $0.trace == event.trace } }
        if query.isEmpty { return session.events }
        let traces = Set(session.events.filter { $0.errorId?.localizedCaseInsensitiveContains(query) == true }.map(\.trace))
        return session.events.filter { traces.contains($0.trace) }
    }
    private func command(_ action:String) -> AppleItem? { page?.items.first { $0.action == action } }
    private var retry: AppleItem? {
        guard let original = request.retry, let current = command("RETRY_PLAYBACK"),
              current.sameCommand(other:original), logs.state?.alert?.errorId == request.failure?.errorId else { return nil }
        return current
    }

    @ViewBuilder private var heading: some SwiftUI.View {
        if let event = request.failure {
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
            if let clear = command("SUPERVISOR.CLEAR"), confirmClear {
                Text("Удалить журналы всех сеансов?")
                HStack {
                    Button("Удалить",role:.destructive) {
                        confirmClear = false
                        selected = nil
                        query = ""
                        perform(clear,"")
                    }.disabled(preparing)
                    Button("Отмена",role:.cancel) { confirmClear = false }
                }.buttonStyle(.bordered)
            } else if command("SUPERVISOR.CLEAR") != nil {
                Button("Очистить журнал",role:.destructive) { confirmClear = true }
                    .disabled(preparing)
            }
        }
    }

    var body: some SwiftUI.View {
        VStack(alignment:.leading,spacing:0) {
            HStack {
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
                            perform(export,request.failure?.errorId ?? session?.id ?? "")
                        } label: {
                            Label("Выгрузить логи",systemImage:"square.and.arrow.up")
                                .frame(maxWidth:.infinity,minHeight:34)
                        }.buttonStyle(.borderedProminent).disabled(preparing || logs.state?.exporting == true)
                    }
                    if preparing { ProgressView("Подготовка архива") }
                    if let message = problem ?? logs.state?.problem {
                        Text(message).foregroundColor(.red)
                    }
                    if request.failure != nil {
                        DisclosureGroup("Подробнее") { timeline }
                    } else { timeline }
                }.padding()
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
