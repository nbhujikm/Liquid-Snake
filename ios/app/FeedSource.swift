import Foundation
import WebKit
import UIKit

struct SourceDraft: Codable {
    var address = ""
    var script = ""
    var enabled = false
    var status = ""
    var encoded: String {
        guard let data = try? JSONEncoder().encode(self) else { return "" }
        return String(decoding:data,as:UTF8.self)
    }
    init() {}
    init?(json:String) {
        guard let item = try? JSONDecoder().decode(Self.self,from:Data(json.utf8)) else { return nil }
        self = item
    }
    var url: URL? {
        guard let url = URL(string:address.trimmingCharacters(in:.whitespacesAndNewlines)),
              url.scheme == "https", let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.fragment == nil else { return nil }
        return url
    }
}

/// Lives for the app session. Only the data store survives completed reads.
@MainActor final class FeedSource: NSObject, WKNavigationDelegate {
    private var drafts = [Bool:SourceDraft]()
    private var runs = [Int32:SourceRun]()
    private var login: (ticket:Int32, nav:UINavigationController, done:(String)->Void)?
    private var store: WKWebsiteDataStore?
    private let profileKey = "feedSource.profile"
    private var clearing = false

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
    private func file(_ shorts:Bool) throws -> URL {
        let directory = try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,
                                                     appropriateFor:nil,create:true)
        return directory.appendingPathComponent(shorts ? "short-source.json" : "home-source.json")
    }
    private func draft(_ shorts:Bool) -> SourceDraft {
        if let value = drafts[shorts] { return value }
        let item = (try? JSONDecoder().decode(SourceDraft.self,from:Data(contentsOf:file(shorts)))) ?? SourceDraft()
        drafts[shorts] = item
        return item
    }
    func configuration(_ shorts:Bool) -> String { draft(shorts).encoded }

    func edit(_ ticket:Int32,_ shorts:Bool,_ operation:String,_ json:String,
              over presenter:UIViewController,done:@escaping (String)->Void) {
        guard !clearing, login == nil else { done("Дождитесь завершения операции."); return }
        if operation == "clear" { clearSession { done("") }; return }
        guard var value = SourceDraft(json:json), value.script.utf8.count <= 65536,
              value.address.utf8.count <= 2048 else { done("Проверьте URL и размер скрипта (до 64 КБ)."); return }
        value.status = ""
        if operation == "save" {
            guard !value.enabled || (value.url != nil && !value.script.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                else { done("Для включения нужны HTTPS-адрес и скрипт."); return }
            do {
                var path = try file(shorts)
                try JSONEncoder().encode(value).write(to:path,options:[.atomic,.completeFileProtection])
                var attributes = URLResourceValues()
                attributes.isExcludedFromBackup = true
                try? path.setResourceValues(attributes)
                drafts[shorts] = value
                drafts[shorts]?.status = value.enabled ? "Сохранено и включено" : "Сохранено, источник отключён"
                done("")
            } catch { done("Не удалось сохранить источник на устройстве.") }
            return
        }
        guard let url = value.url else { done("Укажите HTTPS-адрес без пароля и фрагмента."); return }
        if operation == "login" {
            if let alert = presenter.presentedViewController as? UIAlertController,
               let transition = alert.transitionCoordinator, alert.isBeingDismissed {
                let queued = transition.animate(alongsideTransition:nil) { [weak self] _ in
                    self?.edit(ticket,shorts,operation,json,over:presenter,done:done)
                }
                if queued { return }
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
        } else if operation == "test" {
            guard !value.script.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else {
                done("Вставьте скрипт для проверки."); return
            }
            start(ticket,url,value.script) { [weak self] ids,error,loggedIn in
                self?.drafts[shorts]?.status = !loggedIn ? "Требуется вход на сайт" : error.isEmpty ? "Проверка завершена. Уникальных ID — \(ids.count)" : error
                done(error)
            }
        } else { done("Неизвестная операция.") }
    }

    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url, url.scheme == "https", url.user == nil, url.password == nil,
              action.targetFrame != nil else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == true { login?.nav.topViewController?.title = url.host }
        decisionHandler(.allow)
    }
    @objc private func closeLogin() {
        guard let item = login else { return }
        login = nil
        (item.nav.topViewController?.viewIfLoaded as? WKWebView)?.stopLoading()
        item.nav.dismiss(animated:true) { item.done("") }
    }

    func load(_ ticket:Int32,_ shorts:Bool,done:@escaping ([String],String,Bool)->Void) {
        let value = draft(shorts)
        guard !clearing, value.enabled, let url = value.url, !value.script.isEmpty else { done([],"",true); return }
        start(ticket,url,value.script,done:done)
    }
    private func start(_ ticket:Int32,_ url:URL,_ script:String,done:@escaping ([String],String,Bool)->Void) {
        guard UIApplication.shared.applicationState != .background else { done([],"",true); return }
        let run = SourceRun(url:url,script:script) { [weak self] ids,error,loggedIn in
            self?.runs.removeValue(forKey:ticket)
            done(ids,error,loggedIn)
        }
        runs[ticket] = run
        run.start(session())
    }
    func cancel(_ ticket:Int32) {
        runs.removeValue(forKey:ticket)?.finish()
        if login?.ticket == ticket { closeLogin() }
    }
    func stop() {
        for item in Array(runs.values) { item.finish([],"Загрузка источника прервана.") }
    }
    func clearSession(_ done:@escaping ()->Void = {}) {
        clearing = true
        for key in [false,true] { drafts[key]?.status = "" }
        stop()
        closeLogin()
        let old = session()
        store = nil
        UserDefaults.standard.removeObject(forKey:profileKey)
        old.removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(),modifiedSince:.distantPast) { [weak self] in
            self?.clearing = false
            done()
        }
    }
}

/// A single read. The network page sees a fixed collector only. User code
/// runs in a different, offline document which has no site session.
@MainActor private final class SourceRun: NSObject, WKNavigationDelegate {
    private let url:URL
    private let script:String
    private var done: (([String],String,Bool)->Void)?
    private var web:WKWebView?
    private var offline = false
    private var timeout:DispatchWorkItem?
    private var sampling = false

    init(url:URL,script:String,done:@escaping ([String],String,Bool)->Void) {
        self.url = url
        self.script = script
        self.done = done
    }
    private func deadline(_ seconds:Double) {
        timeout?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.finish([],"Истекло время ожидания источника.") }
        timeout = item
        DispatchQueue.main.asyncAfter(deadline:.now()+seconds,execute:item)
    }
    private func releaseWeb() {
        web?.navigationDelegate = nil
        web?.stopLoading()
        web?.removeFromSuperview()
        web = nil
    }
    func finish(_ ids:[String] = [],_ error:String = "",loggedIn:Bool = true) {
        guard let completion = done else { return }
        done = nil
        timeout?.cancel()
        timeout = nil
        releaseWeb()
        completion(ids,error,loggedIn)
    }
    private func create(_ store:WKWebsiteDataStore, rules:WKContentRuleList? = nil) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        if let rules { config.userContentController.add(rules) }
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.allowsPictureInPictureMediaPlayback = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:844),configuration:config)
        view.navigationDelegate = self
        web = view
        return view
    }
    func start(_ store:WKWebsiteDataStore) {
        deadline(23)
        create(store).load(URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:18))
    }
    private func allowed(_ other:URL?) -> Bool {
        guard let other else { return false }
        return other.scheme == "https" && other.host == url.host && (other.port ?? 443) == (url.port ?? 443)
            && other.user == nil && other.password == nil
    }
    func webView(_ view:WKWebView, decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        let main = action.targetFrame?.isMainFrame == true
        let ok = offline ? action.request.url?.absoluteString == "about:blank" : allowed(action.request.url)
        decisionHandler(main && ok ? .allow : .cancel)
        if main && !ok { finish([],"Переход на другой сайт заблокирован. Проверьте веб-вход.") }
    }
    func webView(_ view:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        if view === web { finish([],"Не удалось загрузить страницу.") }
    }
    func webView(_ view:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        if view === web { finish([],"Сайт не ответил. Проверьте URL и соединение.") }
    }
    func webViewWebContentProcessDidTerminate(_ view:WKWebView) {
        if view === web { finish([],"Выполнение скрипта прервано.") }
    }
    func webView(_ view:WKWebView,didFinish navigation:WKNavigation!) {
        guard view === web else { return }
        if offline { execute(view); return }
        if !sampling { sampling = true; sample(0) }
    }

    private func sample(_ attempt:Int) {
        DispatchQueue.main.asyncAfter(deadline:.now()+0.55) { [weak self] in
            guard let self, let page = self.web, !self.offline else { return }
            guard self.allowed(page.url) else { self.finish([],"Проверьте URL источника."); return }
            page.evaluateJavaScript(Self.collect,in:nil,in:.defaultClient) { [weak self,weak page] result in
                guard let self, let page, page === self.web else { return }
                guard case .success(let value) = result, let data = value as? String else {
                    self.finish([],"Не удалось прочитать структуру страницы."); return
                }
                if data.isEmpty && attempt < 6 { self.sample(attempt+1); return }
                self.releaseWeb()
                self.offline = true
                self.deadline(6)
                let policy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'"
                let header = "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\"><body>"
                // Deny external loads independently of the document CSP.
                let rules = #"[{"trigger":{"url-filter":"^https?://"},"action":{"type":"block"}},{"trigger":{"url-filter":"^wss?://"},"action":{"type":"block"}}]"#
                WKContentRuleListStore.default().compileContentRuleList(forIdentifier:"LiquidSnakeOfflineSourceV1",
                    encodedContentRuleList:rules) { [weak self] list,_ in
                    guard let self, self.done != nil else { return }
                    guard let list else { self.finish([],"Не удалось изолировать скрипт."); return }
                    self.create(.nonPersistent(),rules:list).loadHTMLString(header+data+"</body>",baseURL:nil)
                }
            }
        }
    }

    private func execute(_ page:WKWebView) {
        deadline(4)
        let body = script.trimmingCharacters(in:.whitespacesAndNewlines)
        let source = """
        (() => {
            const result = (function() {
                "use strict";
                \(body)
            })();
            if (result == null || result.loggedIn === false || (Array.isArray(result) && !result.length))
                return { loggedIn:false, ids:[] };
            const ids = Array.isArray(result) ? result : result.loggedIn === true ? result.ids : null;
            if (!Array.isArray(ids) || ids.length > 500 ||
                !ids.every(item => typeof item === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(item))) return null;
            return {loggedIn:true,ids:Array.from(new Set(ids))};
        })()
        """
        page.evaluateJavaScript(source,in:nil,in:.defaultClient) { [weak self,weak page] result in
            guard let self, let page, page === self.web else { return }
            guard case .success(let value) = result, let object = value as? [String:Any],
                  let loggedIn = object["loggedIn"] as? Bool, let strings = object["ids"] as? [String], strings.count <= 500,
                  strings.allSatisfy({ $0.utf8.count == 11 && $0.range(of:"^[a-zA-Z0-9_-]{11}$",options:.regularExpression) != nil })
            else { self.finish([],"Проверьте return, loggedIn и ids. Допустимо до 500 ID по 11 символов."); return }
            self.finish(strings,loggedIn:loggedIn)
        }
    }

    // Rebuild an inert tree of link ancestors. No HTML from the source,
    // form values, text nodes, event handlers or arbitrary URL parameters.
    private static let collect = #"""
    (() => {
        if (document.querySelector('input[type=password]')) return '';
        const output = document.implementation.createHTMLDocument('');
        const nodes = new Map([[document.body, output.body]]);
        const safe = new Set(['div','main','section','article','li','ol','ul','span','nav','header','footer','aside','a']);
        function clone(node, depth) {
            if (nodes.has(node)) return nodes.get(node);
            if (!node || depth > 24) return output.body;
            const tag = node.localName;
            const element = output.createElement(safe.has(tag) || /^[a-z][a-z0-9]*-[a-z0-9-]{1,60}$/.test(tag) ? tag : 'div');
            for (const key of ['class','id']) {
                const value = node.getAttribute(key) || '';
                if (/^[a-zA-Z0-9 _-]{1,160}$/.test(value)) element.setAttribute(key,value);
            }
            clone(node.parentElement,depth+1).appendChild(element);
            nodes.set(node,element);
            return element;
        }
        for (const a of document.querySelectorAll('a[href]')) {
            if (nodes.size >= 4000) break;
            if (a.closest('form,[hidden],template,script,style') || !a.getClientRects().length) continue;
            let link;
            try { link = new URL(a.href,location.href); } catch { continue; }
            if (link.protocol !== 'https:' || link.username || link.password || link.pathname.length > 256) continue;
            const dest = new URL(link.origin);
            dest.pathname = link.pathname;
            for (const [key,val] of link.searchParams)
                if (/^[a-zA-Z0-9_-]{1,24}$/.test(key) && /^[a-zA-Z0-9_-]{11}$/.test(val)) dest.searchParams.set(key,val);
            clone(a,0).setAttribute('href',dest.href);
        }
        return output.body.innerHTML;
    })()
    """#
}
