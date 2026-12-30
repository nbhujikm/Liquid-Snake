import Foundation
import WebKit
import UIKit

/// One persistent web profile for both feeds. The guest jar belongs to the app host.
@MainActor final class FeedSource: NSObject, WKNavigationDelegate {
    let address = "https://youtube.com"
    private static let signInURL = URL(string:"https://www.youtube.com/signin?next=%2F")!
    private let guestStore: WKWebsiteDataStore
    private let nativeFetcher = PersonalFeedFetcher()
    private typealias Reply = ([String], String, Bool, Bool) -> Void
    private var runs = [Int32:(task:Task<Void,Never>, reply:Reply)]()
    private var login: (ticket:Int32, nav:UINavigationController, done:(String)->Void)?
    private var loginCheck: Task<Void,Never>?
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
        guard operation == "login", site == address else {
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
        page.title = Self.signInURL.host
        page.navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem:.cancel,target:self,
                                                                 action:#selector(cancelLogin))
        let nav = UINavigationController(rootViewController:page)
        nav.isModalInPresentation = true
        nav.modalPresentationStyle = .fullScreen
        login = (ticket,nav,done)
        presenter.present(nav,animated:true) { [weak self, weak web] in
            guard self?.login?.ticket == ticket else { return }
            web?.load(URLRequest(url:Self.signInURL,cachePolicy:.reloadIgnoringLocalCacheData))
        }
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
    // Check only the site's sign-in flag on the return page. Never inspect the Google form.
    private static let loginConfirmed = #"""
    (() => {
        if (!["https://www.youtube.com", "https://m.youtube.com", "https://youtube.com"].includes(location.origin)
            || location.pathname !== "/") return false;
        return window.ytcfg?.get?.("LOGGED_IN") === true;
    })()
    """#

    private var loginWeb: WKWebView? { login?.nav.topViewController?.viewIfLoaded as? WKWebView }

    func webView(_ webView:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) {
        guard loginWeb === webView else { return }
        loginCheck?.cancel()
        loginCheck = nil
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) {
        guard loginWeb === webView, let ticket = login?.ticket, let url = webView.url,
              url.scheme == "https", let host = url.host, ["www.youtube.com","m.youtube.com","youtube.com"].contains(host),
              url.path == "/", url.port == nil || url.port == 443 else { return }
        loginCheck?.cancel()
        loginCheck = Task { @MainActor [weak self, weak webView] in
            // The return page can finish navigating before YouTube initializes its configuration.
            for attempt in 0..<10 {
                if attempt > 0 { try? await Task.sleep(nanoseconds:500_000_000) }
                guard !Task.isCancelled, let webView, self?.loginWeb === webView,
                      self?.login?.ticket == ticket, webView.url == url else { return }
                let confirmed = try? await webView.evaluateJavaScript(Self.loginConfirmed)
                guard !Task.isCancelled, self?.loginWeb === webView, self?.login?.ticket == ticket,
                      webView.url == url else { return }
                if confirmed as? Bool == true {
                    self?.finishLogin("")
                    return
                }
            }
        }
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        loginFailed(webView,error)
    }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        loginFailed(webView,error)
    }
    private func loginFailed(_ web:WKWebView,_ error:Error) {
        guard loginWeb === web, (error as NSError).code != NSURLErrorCancelled else { return }
        finishLogin("Не удалось открыть YouTube. Проверьте соединение.")
    }
    @objc private func cancelLogin() { finishLogin("Вход отменён.") }
    private func finishLogin(_ message:String) {
        guard let item = login else { return }
        loginCheck?.cancel()
        loginCheck = nil
        login = nil
        let web = item.nav.topViewController?.viewIfLoaded as? WKWebView
        web?.navigationDelegate = nil
        web?.stopLoading()
        item.nav.dismiss(animated:true) { item.done(message) }
    }

    func guestHomeUnavailable(_ reply:@escaping (Bool)->Void) {
        let route = GuestFeedRoute(shorts:false,lastVideo:GuestVault.lastVideo())
        guestUnavailable(route,reply)
    }

    private func guestUnavailable(_ route:GuestFeedRoute,_ reply:@escaping (Bool)->Void) {
        guard route == .home else { reply(route == .search); return }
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
            let route = GuestFeedRoute(shorts:shorts,lastVideo:GuestVault.lastVideo())
            // Keep web login available for both feeds. Guest Shorts use NET's public
            // resolve_url / reel_item_watch route, which can bootstrap its own cookies.
            let result = await nativeFetcher.fetchVideoIDs(for:feedType,authStore:session(),
                                                           guestStore:route == .home ? guestStore : nil)
            guard !Task.isCancelled else { return }
            var unavailable = false
            if !result.loggedIn && result.ids.isEmpty && result.error.isEmpty {
                unavailable = await withCheckedContinuation { continuation in
                    guestUnavailable(route) { continuation.resume(returning:$0) }
                }
            }
            guard !Task.isCancelled, let run = runs.removeValue(forKey:ticket) else { return }
            run.reply(result.ids,result.error,result.loggedIn,unavailable)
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
