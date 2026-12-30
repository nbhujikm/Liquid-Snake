import Foundation
import WebKit
import UIKit

/// One persistent web profile for both feeds. The guest jar belongs to the app host.
@MainActor final class FeedSource: NSObject, WKNavigationDelegate {
    let address = "https://youtube.com"
    private let guestStore: WKWebsiteDataStore
    private let nativeFetcher = PersonalFeedFetcher()
    private typealias Reply = ([String], String, Bool, Bool) -> Void
    private var runs = [Int32:(task:Task<Void,Never>, reply:Reply)]()
    private var login: (ticket:Int32, nav:UINavigationController, done:(String)->Void)?
    private var waitingTicket: Int32?
    private var store: WKWebsiteDataStore?
    private let profileKey = "feedSource.profile"
    private var clearing = false

    init(guestStore: WKWebsiteDataStore) {
        self.guestStore = guestStore
        super.init()
    }

    private func session() -> WKWebsiteDataStore {
        if let store { return store }
        let data: WKWebsiteDataStore
        if #available(iOS 17.0,*) {
            let id = UserDefaults.standard.string(forKey:profileKey).flatMap { UUID(uuidString:$0) } ?? UUID()
            UserDefaults.standard.set(id.uuidString,forKey:profileKey)
            data = WKWebsiteDataStore(forIdentifier:id)
        } else { data = .default() }
        store = data
        return data
    }

    func edit(_ ticket:Int32,_ operation:String,_ site:String,
              over presenter:UIViewController,done:@escaping (String)->Void) {
        guard !clearing, login == nil, waitingTicket == nil else {
            done("Дождитесь завершения операции."); return
        }
        if operation == "clear" { clearSession { done("") }; return }
        guard operation == "login", site == address, let url = URL(string:address) else {
            done("Не удалось открыть адрес YouTube."); return
        }
        if let alert = presenter.presentedViewController as? UIAlertController,
           let transition = alert.transitionCoordinator, alert.isBeingDismissed {
            waitingTicket = ticket
            let queued = transition.animate(alongsideTransition:nil) { [weak self] _ in
                guard let self, self.waitingTicket == ticket else { return }
                self.waitingTicket = nil
                self.edit(ticket,operation,site,over:presenter,done:done)
            }
            if queued { return }
            waitingTicket = nil
        }
        guard presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil else {
            done("Окно уже занято."); return
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = session()
        let web = WKWebView(frame:.zero,configuration:config)
        web.navigationDelegate = self
        let page = UIViewController()
        page.view = web
        page.title = url.host
        page.navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem:.done,target:self,
                                                                  action:#selector(closeLogin))
        let nav = UINavigationController(rootViewController:page)
        nav.isModalInPresentation = true
        nav.modalPresentationStyle = .fullScreen
        login = (ticket,nav,done)
        presenter.present(nav,animated:true)
        web.load(URLRequest(url:url))
    }

    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url, url.scheme == "https", url.user == nil, url.password == nil
        else { decisionHandler(.cancel); return }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated { webView.load(action.request) }
            return
        }
        if action.targetFrame?.isMainFrame == true { login?.nav.topViewController?.title = url.host }
        decisionHandler(.allow)
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        if (error as NSError).code != NSURLErrorCancelled {
            finishLogin("Не удалось открыть YouTube. Проверьте соединение.")
        }
    }
    @objc private func closeLogin() { finishLogin("") }
    private func finishLogin(_ message:String) {
        guard let item = login else { return }
        login = nil
        let web = item.nav.topViewController?.viewIfLoaded as? WKWebView
        web?.navigationDelegate = nil
        web?.stopLoading()
        item.nav.dismiss(animated:true) { item.done(message) }
    }

    func guestCookiesMissing(_ reply:@escaping (Bool)->Void) {
        guestStore.httpCookieStore.getAllCookies { cookies in
            reply(GuestPolicy.select(cookies,for:URL(string:"https://www.youtube.com/")!).isEmpty)
        }
    }

    func load(_ ticket:Int32,_ shorts:Bool,done:@escaping ([String],String,Bool,Bool)->Void) {
        guard !clearing, UIApplication.shared.applicationState != .background else {
            done([],"Загрузка источника прервана.",false,false); return
        }
        let task = Task { @MainActor [weak self] in
            guard let self, !Task.isCancelled else { return }
            let feedType: PersonalFeedFetcher.FeedType = shorts ? .shorts : .home
            let result = await nativeFetcher.fetchVideoIDs(for:feedType,authStore:session(),guestStore:guestStore)
            guard !Task.isCancelled else { return }
            var noGuestCookies = false
            if !result.loggedIn && result.ids.isEmpty && result.error.isEmpty {
                noGuestCookies = await withCheckedContinuation { continuation in
                    guestCookiesMissing { continuation.resume(returning:$0) }
                }
            }
            guard !Task.isCancelled, let run = runs.removeValue(forKey:ticket) else { return }
            run.reply(result.ids,result.error,result.loggedIn,noGuestCookies)
        }
        runs[ticket] = (task,done)
    }

    func cancel(_ ticket:Int32) {
        runs.removeValue(forKey:ticket)?.task.cancel()
        if waitingTicket == ticket { waitingTicket = nil }
        if login?.ticket == ticket { finishLogin("Вход отменён.") }
    }
    func stop() {
        let active = runs
        runs.removeAll()
        for run in active.values {
            run.task.cancel()
            run.reply([],"Загрузка источника прервана.",false,false)
        }
    }
    func clearSession(_ done:@escaping ()->Void = {}) {
        clearing = true
        stop()
        finishLogin("Вход отменён.")
        let old = session()
        store = nil
        UserDefaults.standard.removeObject(forKey:profileKey)
        old.removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(),modifiedSince:.distantPast) { [weak self] in
            self?.clearing = false
            done()
        }
    }
}
