import SwiftUI
import UIKit
import LiquidSnakeCore

// Each request stays on its source screen. UIKit owns the dialog and its
// dismissal. A blocked request waits for the current presentation to finish.
struct SystemAlertPresenter: UIViewRepresentable {
    struct Action {
        let title:String
        let style:UIAlertAction.Style
        let run:() -> Void
        init(_ title:String,_ style:UIAlertAction.Style = .default,_ run:@escaping () -> Void) {
            self.title = title
            self.style = style
            self.run = run
        }
    }
    let title:String
    let message:String
    let actions:[Action]
    var sheet = false

    final class Anchor: UIView, UIAdaptivePresentationControllerDelegate {
        var request:SystemAlertPresenter?
        weak var current:UIAlertController?
        private var scheduled = false
        private var handled = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { schedule() }
        }
        func schedule(after delay:Double = 0) {
            guard !scheduled, !handled, current == nil, window != nil else { return }
            scheduled = true
            DispatchQueue.main.asyncAfter(deadline:.now()+delay) { [weak self] in
                self?.scheduled = false
                self?.show()
            }
        }
        private func show() {
            guard let request, let window, current == nil, !handled else { return }
            var responder:UIResponder? = self
            while let node = responder, !(node is UIViewController) { responder = node.next }
            guard var host = responder as? UIViewController else { return }
            while let parent = host.parent { host = parent }
            guard window.isKeyWindow, host.view.window === window, host.presentedViewController == nil,
                  !host.isBeingDismissed, !host.isBeingPresented else {
                schedule(after:0.3)
                return
            }
            let alert = UIAlertController(title:request.title,message:request.message,
                                          preferredStyle:request.sheet ? .actionSheet : .alert)
            for (index,item) in request.actions.enumerated() {
                let action = UIAlertAction(title:item.title,style:item.style) { [weak self] _ in
                    self?.choose(index)
                }
                alert.addAction(action)
            }
            if let popover = alert.popoverPresentationController {
                popover.sourceView = self
                popover.sourceRect = bounds
                popover.permittedArrowDirections = []
            }
            current = alert
            alert.presentationController?.delegate = self
            host.present(alert,animated:true)
        }
        private func choose(_ index:Int) {
            guard !handled, let request, request.actions.indices.contains(index) else { return }
            handled = true
            let run = request.actions[index].run
            if let transition = current?.transitionCoordinator,
               transition.animate(alongsideTransition:nil,completion:{ _ in run() }) { return }
            run()
        }
        func presentationControllerDidDismiss(_ presentationController:UIPresentationController) {
            if let index = request?.actions.firstIndex(where:{ $0.style == .cancel }) { choose(index) }
        }
    }

    func makeUIView(context:Context) -> Anchor { Anchor() }
    func updateUIView(_ view:Anchor,context:Context) {
        view.request = self
        view.schedule()
    }
    static func dismantleUIView(_ view:Anchor,coordinator:()) {
        view.request = nil
        if let alert = view.current, !alert.isBeingDismissed { alert.dismiss(animated:false) }
    }
}

extension SystemAlertPresenter {
    var anchored: some SwiftUI.View {
        self.id([title,message]+actions.map(\.title))
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct SystemMessage: ViewModifier {
    let message:String
    @State private var dismissed = false
    func body(content:Content) -> some SwiftUI.View {
        content.background {
            if !message.isEmpty && !dismissed {
                SystemAlertPresenter(title:"Liquid Snake",message:message,
                    actions:[.init("ОК") { dismissed = true }]).anchored
            }
        }.onChange(of:message) { _ in dismissed = false }
    }
}

extension SwiftUI.View {
    func systemMessage(_ message:String) -> some SwiftUI.View {
        modifier(SystemMessage(message:message))
    }
}

extension SwiftUI.View {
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
            if let clear = command("SUPERVISOR.CLEAR") {
                Button("Очистить журнал",role:.destructive) { confirmClear = true }
                    .disabled(preparing)
                    .background {
                        if confirmClear && !preparing {
                            SystemAlertPresenter(title:"Удалить журналы всех сеансов?",message:"",actions:[
                                .init("Удалить",.destructive) {
                                    confirmClear = false
                                    selected = nil
                                    query = ""
                                    perform(clear,"")
                                },
                                .init("Отмена",.cancel) { confirmClear = false }
                            ]).anchored
                        }
                    }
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
                    if request.failure != nil {
                        DisclosureGroup("Подробнее") { timeline }
                    } else { timeline }
                }.padding()
            }
        }
        .systemMessage(problem ?? logs.state?.problem ?? "")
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
