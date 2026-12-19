import UIKit
import LiquidSnakeCore

@main
final class Delegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    let screen = Screen()
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey:Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = screen
        self.window = window
        window.makeKeyAndVisible()
        return true
    }
    func applicationDidEnterBackground(_ application: UIApplication) { screen.host.foreground(active:false) }
    func applicationWillEnterForeground(_ application: UIApplication) { screen.host.foreground(active:true) }
    func applicationWillTerminate(_ application: UIApplication) { screen.host.close() }
}

final class Screen: UIViewController, AppleServices, UITableViewDataSource, UITableViewDelegate, UISearchBarDelegate {
    let movie = Movie()
    lazy var host = AppleHost(services:self, surface:movie)
    private let query = UISearchBar()
    private let status = UILabel()
    private let table = UITableView(frame:.zero, style:.plain)
    private let slider = UISlider()
    private var items = [AppleItem]()
    private var seek: AppleItem?
    private var search: AppleItem?
    private var tasks = [Int32:URLSessionDataTask]()
    private let session = URLSession(configuration:.ephemeral)
    private let labels = ["SELECT_ROOT":"Раздел","HOME":"Главная","SEARCH":"Поиск","SETTINGS":"Настройки",
        "BACK":"Назад","LOAD_MORE":"Ещё","RETRY":"Повторить","REFRESH":"Обновить","PLAY":"▶",
        "PLAY_PLAYLIST":"Плейлист","NEXT":"Далее","PREVIOUS":"Назад по очереди","STOP":"Остановить",
        "PAUSE":"Пауза","RESUME":"Продолжить","RESTORE":"Восстановить","START_SHORTS":"Shorts",
        "AUTOPLAY":"Автовоспроизведение","OPEN_CHANNEL":"Канал","EXPAND":"Развернуть",
        "OPEN_COMMENTS":"Комментарии","CLOSE_COMMENTS":"Закрыть комментарии","SELECT_SECTION":"Подборка",
        "RETRY_PLAYBACK":"Повторить запуск","MORE_COMMENTS":"Ещё комментарии","RETRY_COMMENTS":"Повторить"]

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let heading = UILabel()
        heading.text = "Liquid Snake"
        heading.font = .preferredFont(forTextStyle:.title2).withSize(24)
        status.font = .preferredFont(forTextStyle:.footnote)
        status.textColor = .secondaryLabel
        status.numberOfLines = 2
        movie.isHidden = true
        movie.backgroundColor = .black
        movie.availability = { [weak self] show in
            self?.movie.isHidden = !show
            self?.view.layoutIfNeeded()
        }
        let size = movie.heightAnchor.constraint(equalTo: movie.widthAnchor, multiplier:9/16)
        size.priority = .defaultHigh
        let minimum = movie.heightAnchor.constraint(greaterThanOrEqualToConstant:200)
        minimum.priority = UILayoutPriority(999)
        query.placeholder = "Поиск видео"
        query.delegate = self
        query.isHidden = true
        slider.accessibilityLabel = "Позиция видео"
        slider.addTarget(self, action:#selector(scrub), for:[.touchUpInside,.touchUpOutside])
        slider.isHidden = true
        table.delegate = self
        table.dataSource = self
        table.keyboardDismissMode = .onDrag
        let stack = UIStackView(arrangedSubviews:[heading,query,movie,status,slider,table])
        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([size, minimum,
            stack.topAnchor.constraint(equalTo:safe.topAnchor,constant:6),
            stack.bottomAnchor.constraint(equalTo:safe.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo:safe.leadingAnchor,constant:12),
            stack.trailingAnchor.constraint(equalTo:safe.trailingAnchor,constant:-12)])
        movie.host = host
        host.start()
    }

    func display(items: [AppleItem], status: String, duration: Double) {
        self.status.text = status
        seek = items.first { $0.action == "SEEK" }
        search = items.first { $0.action == "QUERY" }
        query.isHidden = search == nil
        slider.isHidden = seek == nil || duration <= 0
        slider.maximumValue = Float(duration)
        let rows = items.filter { !["SEEK","QUERY","PIP_ENABLED"].contains($0.action) }
        self.items = rows.filter { $0.group == "PLAYER" } + rows.filter { $0.group != "PLAYER" }
        table.reloadData()
    }
    func progress(seconds: Double) { if !slider.isTracking { slider.value = Float(seconds) } }
    func report(message: String) { status.text = message }
    @objc private func scrub() {
        if let item = seek { host.activate(item:item,text:"",seconds:Double(slider.value)) }
    }
    func searchBarSearchButtonClicked(_ bar: UISearchBar) {
        bar.resignFirstResponder()
        if let item = search { host.activate(item:item,text:bar.text ?? "",seconds:0) }
    }
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { items.count }
    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier:"item") ?? UITableViewCell(style:.subtitle,reuseIdentifier:"item")
        let item = items[indexPath.row]
        let label = labels[item.action] ?? item.action
        cell.textLabel?.numberOfLines = 2
        cell.textLabel?.text = item.title.isEmpty ? label : (labels[item.title] ?? item.title)
        cell.detailTextLabel?.text = item.title.isEmpty ? nil : label
        cell.textLabel?.textColor = item.group == "PLAYER" ? .systemBlue : .label
        cell.accessibilityTraits = .button
        return cell
    }
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at:indexPath,animated:true)
        host.activate(item:items[indexPath.row],text:"",seconds:0)
    }

    func read(key: String) -> String? { UserDefaults.standard.string(forKey:key) }
    func save(key: String, value: String) { UserDefaults.standard.set(value,forKey:key) }
    func cancel(ticket: Int32) { tasks.removeValue(forKey:ticket)?.cancel() }
    func fetch(ticket: Int32, url: String, headers: [String:String], body: String?) {
        guard let endpoint = URL(string:url), endpoint.scheme == "https", endpoint.host == "www.youtube.com" else {
            host.reply(ticket:ticket,status:400,text:"")
            return
        }
        var request = URLRequest(url:endpoint, timeoutInterval:20)
        request.allHTTPHeaderFields = headers
        if let payload = body {
            request.httpMethod = "POST"
            request.httpBody = Data(payload.utf8)
        }
        let task = session.dataTask(with:request) { [weak self] data, response, _ in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 503
            let text = data.flatMap { String(data:$0, encoding:.utf8) } ?? ""
            DispatchQueue.main.async {
                guard let self = self, self.tasks.removeValue(forKey:ticket) != nil else { return }
                self.host.reply(ticket:ticket,status:Int32(code),text:text)
            }
        }
        tasks[ticket] = task
        task.resume()
    }
}
