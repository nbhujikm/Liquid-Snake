import UIKit
import LiquidSnakeCore

@main
final class Delegate: UIResponder, UIApplicationDelegate, AppleServices {
    var window: UIWindow?
    private let movie = Movie()
    private let screen = Screen()
    private lazy var host = AppleHost(services:self, surface:movie, mount:movie, display:screen)
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey:Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        movie.host = host
        screen.ui = host.screen
        window.rootViewController = screen
        self.window = window
        window.makeKeyAndVisible()
        host.start()
        return true
    }
    func applicationDidEnterBackground(_ application: UIApplication) { host.foreground(active:false) }
    func applicationWillEnterForeground(_ application: UIApplication) { host.foreground(active:true) }
    func applicationWillTerminate(_ application: UIApplication) { host.close() }
    private var tasks = [Int32:URLSessionDataTask]()
    private let session = URLSession(configuration:.ephemeral)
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

final class Screen: UIViewController, AppleDisplay, UITableViewDataSource, UITableViewDelegate, UISearchBarDelegate {
    private let movie = UIView()
    var ui: AppleScreen!
    private let query = UISearchBar()
    private let status = UILabel()
    private let table = UITableView(frame:.zero, style:.plain)
    private let slider = UISlider()
    private let controls = UIStackView()
    private let icons = ["PAUSE":"pause.fill","RESUME":"play.fill","PREVIOUS":"backward.end.fill",
                         "NEXT":"forward.end.fill","STOP":"stop.fill","EXPAND":"arrow.up.left.and.arrow.down.right",
                         "RESTORE":"arrow.uturn.backward","RETRY_PLAYBACK":"arrow.clockwise"]
    private var items = [AppleItem]()
    private var seek: AppleItem?
    private var search: AppleItem?
    private let labels = ["SELECT_ROOT":"Раздел","HOME":"Главная","SEARCH":"Поиск","SETTINGS":"Настройки",
        "BACK":"Назад","LOAD_MORE":"Ещё","RETRY":"Повторить","REFRESH":"Обновить","PLAY":"▶",
        "PLAY_PLAYLIST":"Плейлист","NEXT":"Далее","PREVIOUS":"Назад по очереди","STOP":"Остановить",
        "PAUSE":"Пауза","RESUME":"Продолжить","RESTORE":"Восстановить","START_SHORTS":"Shorts",
        "PIP_ENABLED":"Мини-плеер","AUTOPLAY":"Автовоспроизведение","OPEN_CHANNEL":"Канал","EXPAND":"Развернуть",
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
        controls.axis = .horizontal
        controls.distribution = .fillEqually
        controls.isHidden = true
        let stack = UIStackView(arrangedSubviews:[heading,query,movie,status,slider,controls,table])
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
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        ui.attach(container:movie)
    }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        ui.detach(container:movie)
    }

    func display(items: [AppleItem], status: String, duration: Double) {
        self.status.text = status
        seek = items.first { $0.action == "SEEK" }
        search = items.first { $0.action == "QUERY" }
        query.isHidden = search == nil
        slider.isHidden = seek == nil || duration <= 0
        slider.maximumValue = Float(duration)
        let rows = items.filter { !["SEEK","QUERY"].contains($0.action) }
        controls.arrangedSubviews.forEach { $0.removeFromSuperview() }
        self.items = []
        for item in rows {
            guard item.group == "PLAYER", let icon = icons[item.action] else {
                self.items.append(item)
                continue
            }
            let action = UIAction(image: UIImage(systemName:icon)) { [weak self] _ in
                self?.ui.activate(item:item,text:"",seconds:0)
            }
            let button = UIButton(type:.system, primaryAction:action)
            button.accessibilityLabel = labels[item.action] ?? item.action
            button.heightAnchor.constraint(equalToConstant:44).isActive = true
            controls.addArrangedSubview(button)
        }
        controls.isHidden = controls.arrangedSubviews.isEmpty
        table.reloadData()
    }
    func progress(seconds: Double) { if !slider.isTracking { slider.value = Float(seconds) } }
    func report(message: String) { status.text = message }
    @objc private func scrub() {
        if let item = seek { ui.activate(item:item,text:"",seconds:Double(slider.value)) }
    }
    func searchBarSearchButtonClicked(_ bar: UISearchBar) {
        bar.resignFirstResponder()
        if let item = search { ui.activate(item:item,text:bar.text ?? "",seconds:0) }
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
        ui.activate(item:items[indexPath.row],text:"",seconds:0)
    }

}
