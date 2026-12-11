# LIQUID SNAKE — ARCHITECTURE SPECIFICATION v0.5

## Текущая реализация NET и MEDIA (`core(net)`)

Приложение по умолчанию использует реальный анонимный источник YouTube через локальный сервер NET. Запуск: `node src/net/server.mjs`, затем открыть `http://localhost:8080` (конфигурация браузерного запуска в `.vscode/launch.json` использует тот же адрес). Требуется Node.js с глобальным `fetch` и доступ к `www.youtube.com`. Прямые запросы браузера к InnerTube ограничены CORS, поэтому сервер обслуживает файлы приложения и разрешённые сетевые методы с одного адреса. Сервер слушает только `127.0.0.1`.

`src/net/net.mjs` сохраняет публичный контракт `request(source, operation, value, signal)`. `src/net/normalize.mjs` преобразует ответы YouTube в коллекции, строки поиска и контексты переходов. `src/net/server.mjs` получает текущие параметры анонимного WEB клиента из стартовой страницы YouTube в памяти процесса и выполняет HTTP запросы. `src/net/http-response.mjs` проверяет HTTP статус и тип ответа до разбора JSON; тело HTML не выводится в ошибку. Проверка типа ответа применяется и на сервере, и в браузерном транспорте NET. Ключ клиента, visitor data и другие параметры сессии не записываются в репозиторий или журнал. Cookies, авторизационные заголовки и сохранённые исследовательские сессии не используются. `Net.session` предоставляет идентификатор и признак авторизации; `resetSession()` меняет идентификатор, отменяет активные запросы и отклоняет запоздавшие результаты. Сетевая сессия не связана с медиасессией.

Поддерживаемые запросы NET: поиск через `/search`; коллекции главной, подписок и каналов через `/browse`; рекомендации через `/next`; продолжение рекомендаций и комментарии через `/next`; продолжения выдачи по непрозрачным токенам, привязанным к контексту коллекции. При наличии сохранённого `sequenceParams` поддерживается `/reel/reel_watch_sequence`. Контекст плейлиста сохраняется для сетевых запросов FEED. Операция `MEDIA/stream`, маршрут `/player` и нормализация прямых медиапотоков удалены. MEDIA не зависит от NET: получение, декодирование и воспроизведение медиа принадлежат YouTube IFrame Player. Ошибки получения коллекций и поиска возвращаются их владельцам.

Браузерный MEDIA использует внутренний адаптер `src/media/youtube-iframe-engine.mjs` для официального YouTube IFrame Player API. UI один раз предоставляет постоянную поверхность, а MEDIA создаёт и управляет iframe, останавливает его при завершении сессии и уничтожает при освобождении UI. Команды проходят через CONTROL. Состояния `PLAYING`, `PAUSED`, `BUFFERING`, `ENDED` и ошибки обновляются по событиям плеера; успешная отправка команды не подтверждает воспроизведение. Позиция и длительность сверяются с плеером каждые 500 мс; обновление позиции изменяет только скрытый диагностический статус и не пересоздаёт карточки; видимые органы воспроизведения принадлежат YouTube. Первый запуск выполняется с отключённым звуком; пользователь может включить звук штатными элементами YouTube, и выбор сохраняется при смене видео. Каждый новый запуск получает собственное поколение плеера: события отменённого запуска не влияют на новую сессию, в том числе при совпадающем идентификаторе. При выходе из Shorts MEDIA восстанавливает позицию и состояние приостановленного обычного видео. MEDIA всегда использует единственный IFrame-адаптер. Node-тесты подставляют ответы и события YT.Player на границе внешнего API через test/support/test-application.mjs; отдельного тестового медиадвижка нет. Это проверяет реальный путь управления MEDIA, но не подтверждает декодирование видео.

При изменении навигационного представления одного видео экземпляр iframe сохраняется; при запуске другого видео создаётся новый экземпляр. Встроенные элементы YouTube остаются видимыми; область плеера имеет размер не менее 200 × 200 CSS пикселей. Мини-плеер является представлением внутри приложения, а не системным PiP. Системный PiP и фоновое воспроизведение не поддерживаются; настройка фонового воспроизведения удалена из браузерного контракта; старое сохранённое поле background игнорируется без сброса PiP и AUTOPLAY. При скрытии приложения MEDIA запрашивает паузу. Автозапуск конкретного видео, запрет встраивания владельцем, политики браузера и доступность YouTube остаются внешними ограничениями.

Фактические ограничения анонимного режима, проверенные на реальном YouTube: `/search`, рекомендации `/next`, продолжение рекомендаций, комментарии и страницы каналов возвращают данные. Главная выдаёт `feedNudgeRenderer` без видео; подписки выдают `backgroundPromoRenderer` и требуют входа. Прямые потоки не запрашиваются; браузерный IFrame API самостоятельно получает медиаданные. Корневая лента Shorts разрешает публичный URL через `navigation/resolve_url`, запрашивает первый ролик через `reel/reel_item_watch`, затем получает продолжение через `reel/reel_watch_sequence`. Для отдельной подборки ролика NET использует возвращённые сервисом `sequenceParams` либо получает их разрешением URL конкретного Short. Непрозрачные токены не генерируются клиентом.

В отдельном Chrome на ПК проверено фактическое воспроизведение после удаления демонстрационного движка: обычное видео, NEXT/PREVIOUS, Shorts, восстановление, отключение мини-плеера, нативный плейлист и переход без замены iframe. 13 локальных запросов NET, 0 запросов прямого потока, 0 исключений JavaScript; звук отключён. Ранее проверено фактическое воспроизведение через localhost:8082: поиск, загрузка превью, рост позиции, пауза, возобновление, перемотка, минимизация без пересоздания iframe, переключение на другое видео, остановка с освобождением iframe. Проверки выполнялись без звука; исключений JavaScript в этом сценарии не зафиксировано. В Chrome подтверждены запуск корневого Shorts и переход на следующий реальный ролик, отдельно проверены сетевые ответы последовательности. Переходы между обычным видео и Shorts также покрыты тестами с имитацией событий IFrame и демонстрационным NET. Авторизация и платформенное фоновое воспроизведение не входят в текущий этап.

Проверки: `node --test "test/*.test.mjs"` запускает сценарии архитектуры с фикстурой контента `test/support/demo-net.mjs` и имитацией внешних событий YT.Player, тесты событий IFrame-адаптера и проверки NET. `node scripts/architecture-stress.mjs` использует тот же путь MEDIA с двумя вариантами рекомендаций и контролируемыми задержками ответов. Для тестов реального источника запустить сервер и выполнить `$env:NET_REAL_URL='http://localhost:8080'; node --test test/net-real.test.mjs` в PowerShell. Реальные сетевые тесты подтверждают поиск, рекомендации, продолжение и комментарии, а также ограничения главной и подписок. Полный набор с NET_REAL_URL и явным шаблоном `node --test "test/*.test.mjs"`: 163 теста пройдено, 0 ошибок, 0 пропусков. Тесты старого прямого потока заменены проверкой запрета устаревшего контракта и сохранения контекста next; добавлены проверки неизменяемости вложенных данных и сессий. Архитектурный стресс-тест: 53 156 команд (26 722 с последовательной фикстурой, 26 434 с альтернативными рекомендациями), включая 1 032 имитированных сбоев, 0 нарушений проверяемых инвариантов. Это не заменяет тестирование всех сценариев реального YouTube.

Для последующей авторизации NET потребуется получать актуальный контекст из явно инициированной пользователем сессии: cookies или иной подтверждённый сервисом способ, связанные заголовки, текущие client/visitor параметры и обновление идентификатора сессии. Исследовательский HAR содержит персональные сведения и не подходит как постоянный источник учётных данных. Подтверждённого механизма входа в приложении пока нет.

NET нормализует превью обычных и коротких роликов из разных форматов ответов, а также аватарки каналов. FEED сохраняет ранее полученные непустые метаданные и изображения каналов. UI отображает доступные HTTPS-превью и аватарки, используя ленивую загрузку, браузерный кеш и заглушку при ошибке загрузки. Дополнительных зависимостей между функциональными блоками для превью нет.

### Согласование FEED и MEDIA

FEED хранит один незавершённый переход коллекций (выбор или переход по последовательности). Тип текущего контента определяется подтверждённым контекстом воспроизведения, а видимая WATCH-коллекция вычисляется из текущего перехода и подтверждённой коллекции. Отдельный одноразовый идентификатор доставки PLAY сохраняется до получения команды FEED: CONTROL вправе доставить её после подтверждения MEDIA. Запуск через CONTROL и переход по последовательности сообщают результат одним событием `play-settled`. Альтернативный прямой вызов media.play и его специальный сценарий удалены. MEDIA публикует единое событие sessions-changed с неизменяемыми снимками active и suspended при изменении состава сессий. FEED сопоставляет подтверждённые контексты по sessionId, containerId и ID контента одним методом reconcileSessions; специальные события play-settled и playlist-item сохраняются для подтверждения операций и смены содержимого. WATCH вычисляется из активного или сохранённого контекста. FEED не обрабатывает позицию и состояние декодера. Набор функциональных блоков не меняется. MODULE_REGISTRY остаётся пассивным. application.mjs только создаёт и регистрирует блоки, допуская передачу экземпляра MEDIA при сборке; это не переносит туда функциональные связи.

### Владение коллекциями FEED

Внутренний механизм очистки `collectUnused` сохраняет временные коллекции только при наличии владельца: активного или приостановленного контекста воспроизведения либо незавершённой операции. Коллекция поиска сохраняется только до следующего запроса поиска; PLAY не удерживает предыдущую поисковую выдачу. Корневые и канальные коллекции кешируются; вложенные вкладки и комментарии принадлежат родительской коллекции. Ссылки parent/sourceId сами по себе не означают владение. Кеш метаданных вынесен во внутренний `src/feed/metadata.mjs`, без регистрации и межблочных связей. NET нормализует плейлисты и записи канала, включая обложки, текст, изображения и продолжения; UI отображает их без имитации PLAY. Открытие содержимого плейлиста и интерактивные действия с постами пока не реализованы.

### Динамический PLAY и последовательности источника (актуальный контракт)

NET передаёт тип контента и непрозрачные параметры перехода. FEED выбирает последовательность по типу контента и наличию контекста нативного плейлиста. При обычном PLAY FEED создаёт одну WATCH-коллекцию, которая одновременно является контейнером PLAY: единственный идентификатор `containerId` связывает коллекцию и MEDIA. При NEXT/PREVIOUS сохраняется тот же идентификатор коллекции; меняются подтверждённый ролик, контекст запроса, рекомендации и комментарии. До подтверждения MEDIA предыдущая коллекция не заменяется. Старые запросы отменяются и не могут обновить новую ревизию. NET извлекает из next данные autoplayVideo/nextButtonVideo/previousButtonVideo и задержку. FEED хранит минимальную историю и обратную последовательность (не более 50 элементов на направление), а не копию исходной выдачи обычных видео. MEDIA по реальному ENDED запускает NEXT после задержки источника, если автовоспроизведение разрешено и приложение видимо; настройка AUTOPLAY хранится в MEDIA через SETTINGS (по умолчанию включена). STOP, новый запуск и изменение доступности отменяют ожидающий переход. Для Shorts один контейнер PLAY хранит последовательность и продолжение: из поисковой карточки загружается последовательность выбранного Short, из корневого/канального раздела используется сама исходная коллекция без копирования её элементов и continuation. Она остаётся кешированной после выхода из Shorts; обновление активной последовательности недоступно до завершения сессии. На каждом переходе отдельный SHORT_LIBRARY больше не создаётся. GLOBAL остаётся независимым; приостановленная обычная медиасессия и её контейнер сохраняются для восстановления.

Для карточек плейлистов NET извлекает playlistLaunch из реального watchEndpoint: ID плейлиста, ID первого доступного ролика и индекс. FEED публикует PLAY_PLAYLIST с тем же контрактом подготовки PLAY, создаёт один динамический WATCH/PLAY-контейнер и хранит только данные отображаемого ролика, рекомендации и комментарии. MEDIA передаёт playlistId/index в loadPlaylist; порядок, автоматический переход, NEXT/PREVIOUS принадлежат IFrame Player. MEDIA использует getPlaylist/getPlaylistIndex для подтверждения фактического элемента и доступности переходов; полный список не сохраняется в FEED/MEDIA. При подтверждённой смене элемента MEDIA публикует playlist-item, FEED обновляет тот же контейнер и отменяет старый запрос метаданных. При уходе в Shorts сохраняется идентификатор плейлиста, индекс и позиция для восстановления. Таймер автовоспроизведения рекомендаций не работает в режиме плейлиста; настройка AUTOPLAY относится только к рекомендациям. Нативная последовательность плейлиста доступна в интерфейсе IFrame; отдельный экран просмотра всех его элементов не реализован.

### Изоляция контрактов после нативной интеграции

MEDIA не проверяет имя WATCH или других разделов: FEED передаёт непрозрачный идентификатор области просмотра, MEDIA сравнивает его с опубликованной областью CONTROL и самостоятельно применяет правила PiP. SETTINGS делегирует изменение параметра владельцу, не читая и не записывая конфигурацию в хранилище. NET обслуживает только контентные и поисковые запросы. Дублирование playbackContext/collectionContext устранено; контекст коллекции используется только FEED и NET. MEDIA получает ID, область и при необходимости контекст нативного плейлиста. Параметры перехода сохраняются при запросе next; ключ continuation включает контекст конкретного появления ролика, в том числе индекс плейлиста. MODULE_REGISTRY не изменён. В CONTROL защищены параметры и привязки опубликованных команд, не изменены навигационные сценарии. SUPERVISOR выдаёт неизменяемые снимки ошибок; ошибки сохранения настроек регистрирует MEDIA. Правила привязки коллекций к навигации остаются у владельца контента. Устаревший режим ordered, отдельная очередь PLAY:QUEUE, диагностический selectedLibrary, дублирующий queueId, sourceContext и комбинированный запрос get_watch удалены; тестовый источник использует тот же контракт переходов, что и реальный NET.

### Изолированность публичных данных

FEED принимает отделённые неизменяемые копии ответов поставщика; коллекции, метаданные и параметры продолжений не предоставляют изменяемых ссылок на внутренние данные. CONTROL фиксирует вложенные параметры и привязки предложений с сохранением идентичности дескриптора. MEDIA публикует неизменяемые активную и приостановленную сессии и состояние ошибки. SEARCH владеет строкой запроса, SUPERVISOR владеет журналом. Общие freezeData/immutableData являются чистыми функциями без состояния. Реестр и навигационные сценарии сохранены.

### Комментарии и отображение заголовков

NET сопоставляет идентификаторы комментариев из commentViewModel с сущностями commentEntityPayload из frameworkUpdates, сохраняя порядок верхнеуровневых веток. Продолжение берётся из верхнего уровня comments-section, а не из ответов на отдельный комментарий. FEED загружает комментарии через существующую дочернюю коллекцию и обновляет полученный от источника счётчик и превью. UI отображает имя, текст, аватар, дату и счётчик лайков; названия видео отображаются без добавления ID. Ответы внутри отдельных веток и интерактивные действия пока не реализованы. Проверено в Chrome: 20 комментариев и ещё 20 после подгрузки, все с текстом и автором, 0 исключений JavaScript.

### Пагинация поиска и остальных коллекций

SEARCH получает первую страницу NET в общем формате rows/continuation и передаёт её FEED. FEED хранит токен в текущей SEARCH-коллекции и публикует стандартную команду LOAD_MORE. Последующие страницы загружаются общим загрузчиком FEED, без дополнительной очереди или отдельного состояния поиска. NET связывает токен с исходным запросом; новый поиск освобождает предыдущую коллекцию, запоздавший ответ не может изменить новую. Повторяющиеся элементы не добавляются. При исчерпании выдачи LOAD_MORE исчезает. Shorts продолжают последовательность через NEXT, комментарии — через LOAD_MORE_COMMENTS. Нативные плейлисты управляются IFrame. Проверены реальные страницы поиска, рекомендаций, Shorts, комментариев, видео и постов канала. Главная и подписки требуют доступной авторизованной выдачи; конечные вкладки без continuation не предлагают подгрузку. В браузере поиск: 54 → 79 → 100 уникальных элементов, видео канала: 30 → 60, посты: 10 → 20; ошибок JavaScript нет.

### Типы навигации и динамический нижний бар

Блоки объявляют раздел через navigationOffer(ID) либо дескриптор {group: 'NAV_BAR', action: ID}. CONTROL самостоятельно формирует команду перехода к корню, не зная конкретных названий разделов. Все элементы NAV_BAR равноправны: переход сбрасывает иерархическую историю и не создаёт BACK. В иерархических страницах NAV_BAR доступен на любой глубине; BACK возвращает на предыдущую страницу внутри текущего корня. При открытом модальном окне NAV_BAR недоступен, BACK закрывает контекстное окно. Корневой SEARCH не имеет BACK. UI отображает доступные команды NAV_BAR, подсвечивает корень на вложенных страницах, не определяет политику доступности. Порядок известных вкладок пока задаётся UI; настройка порядка и видимости через SETTINGS не реализована. Проверено в браузере: поиск без BACK, WATCH без бара, возврат в поиск, канал с баром и BACK, переход из канала в другой корень без истории. Автоматические тесты также проверяют произвольный новый раздел, объявленный только тегом NAV_BAR.


### Авторизация Google (локальный веб-прототип)

NET владеет авторизацией. Серверный адаптер google-auth.mjs выполняет официальный OAuth 2.0 authorization-code flow с state, PKCE S256 и проверкой origin. Запрашиваются openid, profile и youtube.readonly. Access/refresh tokens хранятся только в памяти локального сервера, браузер получает HttpOnly SameSite=Lax cookie и имя аккаунта. Сессия действует до 8 часов или перезапуска сервера; выход удаляет локальные токены, не отзывает разрешение Google. После входа/выхода выполняется полная перезагрузка приложения. Авторизация не передаётся в анонимный InnerTube и не меняет MEDIA.

Настройка в Google Cloud Console (https://console.cloud.google.com/):
1. Создать проект и включить YouTube Data API v3.
2. Настроить Google Auth Platform, аудиторию External/Testing и добавить свой аккаунт в Test users (если требуется).
3. Создать OAuth Client типа Web application. Authorized redirect URI: http://localhost:8082/api/auth/callback. При другом порте использовать тот же порт в сервере и redirect URI.
4. Сохранить Client ID и Client Secret только локально в .env (не коммитить):
   GOOGLE_OAUTH_CLIENT_ID=...
   GOOGLE_OAUTH_CLIENT_SECRET=...
   PORT=8082
5. Запуск: node --env-file=.env src/net/server.mjs. Открывать http://localhost:8082/; выбрать «Войти через Google» в SETTINGS или SUBSCRIPTIONS.

Подписки загружаются официальным subscriptions.list (mine=true, part=snippet, maxResults=50, order=alphabetical), FEED хранит страницы в общей коллекции; OPEN_CHANNEL открывает подписанный канал. Это список подписок, а не хронологическая лента их новых видео. Персонализированная главная не доступна через официальный Data API, home activity feed deprecated. Вход в Google OAuth не авторизует IFrame автоматически. Авторизация и подписки покрыты тестами с подставным ответом OAuth; живой вход требует реальных реквизитов проекта и явного согласия пользователя. Браузерная проверка подтверждает состояние без настройки, кнопки в двух разделах, отказ 401 для приватных данных, отсутствие ошибок JS. Документация: https://developers.google.com/identity/protocols/oauth2/web-server ; https://developers.google.com/youtube/data/reference/rest/v3/subscriptions/list.

## 1. Общий принцип устройства

Liquid Snake представляет собой модульный монолит с прямым межмодульным взаимодействием, событийным наблюдением, централизованным пользовательским управлением и распределённой функциональной ответственностью.

Каждый модуль является самостоятельным логическим компонентом, владеющим определённой функциональностью, необходимыми для её выполнения данными, локальными состояниями и ресурсами.

Основные архитектурные принципы:

- Каждый модуль имеет определённую функциональную ответственность.
- Каждый модуль предоставляет публичный программный интерфейс.
- Внутреннее устройство модуля определяется его функциональными требованиями.
- Модули взаимодействуют напрямую через публичные интерфейсы.
- Пользовательские функциональные команды передаются через CONTROL.
- Системное управление осуществляется SUPERVISOR.
- Функциональные состояния принадлежат непосредственным владельцам функциональности.
- Конфликты разрешаются владельцами соответствующей функциональности или ресурса.
- Графическое представление отделено от функционального исполнения.
- Межмодульные зависимости устанавливаются при инициализации.
- Наблюдение за изменениями осуществляется преимущественно событийным способом.
- Тяжёлые ресурсы выделяются по мере необходимости.
- Внешние реализации подключаются через внутренние адаптеры соответствующих модулей.
- Каждый модуль допускает независимое тестирование через публичный интерфейс.
- Расширение функциональности должно затрагивать только необходимые компоненты.

Логическая независимость компонентов не подразумевает обязательного выделения отдельного процесса, потока исполнения или постоянного рабочего цикла каждому модулю.

Минимизация потребления памяти, вычислительных ресурсов, сетевого трафика и энергии является одним из основных требований проекта.

Архитектурные преимущества должны подтверждаться практической реализацией и измерениями.

## 2. Состав приложения

```yaml
APPLICATION: Liquid Snake
ARCHITECTURE: Modular monolith

MODULES:
  CONTROL:
    ROLE: User interaction management

  MEDIA:
    ROLE: Media playback and session management

  FEED:
    ROLE: Temporary content collections and metadata

  SEARCH:
    ROLE: Search execution

  NET:
    ROLE: External data retrieval

  SETTINGS:
    ROLE: Configuration management

  UI:
    ROLE: Graphical representation and animation

  SUPERVISOR:
    ROLE: Technical system management

INFRASTRUCTURE:
  MODULE_REGISTRY:
    ROLE: Module identification and dependency binding

  COMMAND_PROTOCOL:
    ROLE: Common intermodule communication convention

  PERSISTENT_STORAGE:
    ROLE: Persistent configuration and data storage
```

Внутренние контейнеры, кеши, реестры команд, буферы, адаптеры и алгоритмы являются составными частями соответствующих модулей.

## 3. Принцип взаимодействия

Следующее описание отражает назначение логических связей. Оно не определяет порядок исполнения, потоки, конкретные программные интерфейсы или способ асинхронной обработки.

```yaml
COMMUNICATION:

  UI:
    SENDS_TO_CONTROL:
      - User actions
      - Selected commands
      - Command parameters

    RECEIVES_FROM_CONTROL:
      - Available commands
      - Navigation context

    RECEIVES_FROM_FEED:
      - Content collections
      - Content metadata

    RECEIVES_FROM_MEDIA:
      - Playback information
      - Media presentation data

  CONTROL:
    SENDS_TO_MEDIA:
      - Playback commands

    SENDS_TO_FEED:
      - Activation commands
      - Collection-related commands

    SENDS_TO_SEARCH:
      - Search commands

    SENDS_TO_SETTINGS:
      - Configuration commands

    OBSERVES:
      - MEDIA
      - FEED
      - SEARCH
      - SETTINGS
      - Additional command providers

  MEDIA:
    REQUESTS_FROM_FEED:
      - Launch and adjacent content identifiers
    USES_EXTERNAL_ADAPTER:
      - YouTube IFrame Player API

    PROVIDES_TO_CONTROL:
      - Available playback commands

    PROVIDES_TO_UI:
      - Playback information
      - Media presentation data

  FEED:
    REQUESTS_FROM_NET:
      - Content batches
      - Required content metadata

    PROVIDES_TO_CONTROL:
      - Action templates
      - Content identifiers
      - Collection-related commands

    PROVIDES_TO_UI:
      - Ordered content collections
      - Content metadata

    RECEIVES_FROM_SEARCH:
      - Search results

  SEARCH:
    REQUESTS_FROM_NET:
      - Search results

    PROVIDES_TO_FEED:
      - Search result collections
      - Associated metadata

    PROVIDES_TO_CONTROL:
      - Available search commands

  NET:
    RECEIVES_REQUESTS_FROM:
      - MEDIA
      - FEED
      - SEARCH
      - Other functional consumers when required

    PROVIDES:
      - External data
      - Request results
      - Network errors

  SETTINGS:
    READS_FROM:
      - PERSISTENT_STORAGE

    WRITES_TO:
      - PERSISTENT_STORAGE

    NOTIFIES:
      - Configuration owners

    PROVIDES_TO_CONTROL:
      - Configuration commands

  SUPERVISOR:
    COMMUNICATES_WITH:
      - System interfaces of all applicable modules

    RECEIVES:
      - Technical events
      - Technical errors
      - Diagnostic information
      - Relevant platform lifecycle events

    PROVIDES:
      - Initialization requests
      - Diagnostic requests
      - Recovery requests
      - Common lifecycle notifications

  PERSISTENT_STORAGE:
    PROVIDES:
      - Persistent data read interface
      - Persistent data write interface

    CONSUMERS:
      - Modules requiring persistent data
```

Команды и функциональные данные могут передаваться различными прямыми связями.

CONTROL отвечает за передачу пользовательских команд, а не за обязательную передачу всего содержимого приложения.

SUPERVISOR использует системные интерфейсы для технического управления.

Конкретные дополнительные связи определяются функциональной необходимостью при проектировании соответствующих модулей.

## 4. Принадлежность данных

```yaml
DATA_OWNERSHIP:

  CONTROL:
    - Command registry
    - Available command groups
    - Navigation contexts
    - Transition buffer

  MEDIA:
    - Active media sessions
    - Suspended media session metadata
    - Playback state
    - Playback position
    - Playback parameters
    - Media cache
    - Active media request context

  FEED:
    - Temporary content collections
    - Ordered content identifiers
    - Action templates
    - Shared content metadata cache
    - Collection loading information

  SEARCH:
    - Current search query
    - Search execution context
    - Search request relevance
    - Search request lifecycle

  NET:
    - Active external requests
    - Network transport resources
    - Network request execution context

  SETTINGS:
    - Configuration editing context
    - Editable configuration copies
    - Configuration modification operations

  UI:
    - Graphical state
    - Element geometry
    - Gesture state
    - Animation state
    - Media presentation state

  SUPERVISOR:
    - Technical lifecycle information
    - Diagnostic information
    - Technical errors
    - Recovery context

  PERSISTENT_STORAGE:
    - Persistent module configurations
    - Persistent animation parameters
    - Other explicitly required persistent data
```

Каждый модуль управляет принадлежащими ему данными.

Другие компоненты получают необходимую информацию через публичные интерфейсы соответствующих владельцев.

Рабочие конфигурации принадлежат соответствующим модулям. Постоянные копии конфигураций находятся в PERSISTENT_STORAGE.

## 5. CONTROL

### 5.1. Назначение

CONTROL является главным модулем пользовательского управления.

```yaml
CONTROL:
  COMPONENTS:
    - MODULE_OBSERVER
    - COMMAND_REGISTRY
    - COMMAND_DISPATCH
    - NAVIGATION
    - TRANSITION_BUFFER

  RESPONSIBILITIES:
    - Observe command providers
    - Maintain available commands
    - Group commands by functional sections
    - Activate user-selected modules
    - Receive user actions
    - Resolve command context and parameters
    - Dispatch commands to execution targets
    - Maintain navigation contexts
    - Maintain transition history
```

CONTROL активирует модуль, функциональность которого выбрал пользователь.

Остальные модули могут продолжать собственную работу и предоставлять применимые пользовательские команды.

CONTROL отвечает за доступность пользовательских действий в соответствующих навигационных контекстах.

Внутреннее исполнение функциональных операций принадлежит их непосредственным исполнителям.

### 5.2. Наблюдение

CONTROL подписывается на модули, предоставляющие пользовательские команды.

Наблюдение осуществляется пассивно, посредством уведомлений об изменении доступных действий.

Каждый функциональный поставщик самостоятельно определяет доступность предоставляемых им команд.

При подключении поставщика CONTROL получает первоначальную информацию о доступных командах и последующие обновления.

Объектом наблюдения являются публичные пользовательские возможности модуля.

```yaml
COMMAND_OBSERVATION:
  OBSERVER: CONTROL

  PROVIDERS:
    - MEDIA
    - FEED
    - SEARCH
    - SETTINGS
    - Additional command providers

  OBSERVED_DATA:
    - Available commands
    - Command contexts
    - Command availability changes

  METHOD: Event-driven
```

Точный механизм подписки и согласования первоначальной информации с последующими обновлениями определяется при проектировании CONTROL.

### 5.3. Реестр команд

Реестр команд является динамической внутренней структурой CONTROL.

Команды организуются по функциональным разделам и пользовательским контекстам.

Условный пример:

```yaml
COMMAND_REGISTRY:

  HOME:
    - PLAY
    - REFRESH

  SHORTS:
    - PLAY
    - NEXT

  SEARCH:
    - QUERY
    - PLAY

  PLAYER:
    - PAUSE
    - RESUME
    - SEEK
    - STOP

  SETTINGS:
    - GET_CONFIGURATION
    - SET_PARAMETER

  ADDITIONAL_SECTIONS:
    - Commands provided by additional modules
```

Данная структура иллюстрирует принцип организации команд. Окончательный перечень разделов и операций определяется функциональными требованиями.

Основные правила:

- Несколько групп команд могут быть доступны одновременно.
- Одна группа может содержать команды нескольких функциональных модулей.
- Один функциональный модуль может предоставлять команды нескольким группам.
- Группы команд определяют пользовательские возможности в соответствующих контекстах.
- Сервисные компоненты подключаются через функциональные интерфейсы.
- Новые пользовательские разделы добавляются через расширение реестра.
- Алгоритм работы CONTROL должен оставаться универсальным относительно состава зарегистрированных групп.

Пример одновременной доступности команд:

```yaml
SCENARIO: Active PiP while browsing HOME

AVAILABLE_COMMAND_GROUPS:
  - HOME
  - PLAYER
  - Applicable navigation commands

ACTIVE_FUNCTIONAL_OPERATIONS:
  MEDIA: Playback
  FEED: Content collection access
```

### 5.4. Поставщик и исполнитель команды

Поставщик пользовательского действия и исполнитель соответствующей операции могут быть разными модулями.

FEED предоставляет контекст выбора видео, а MEDIA исполняет воспроизведение.

Условная структура действия:

```yaml
COMMAND_TEMPLATE:
  CONTEXT: HOME
  PROVIDER: FEED
  TARGET: MEDIA
  ACTION: PLAY
  PARAMETER: CONTENT_ID

AVAILABLE_CONTENT:
  - VID1
  - VID2
  - VID3
```

Пользователь выбирает VID2.

CONTROL подставляет выбранный идентификатор в шаблон команды.

```text
CONTROL-CTLR-MEDIA/PLAY/VID2
```

Под составной командой на текущем этапе подразумевается шаблон операции с подставляемым идентификатором или необходимыми параметрами.

Функциональный исполнитель самостоятельно реализует последовательность внутренних операций.

Точный формат описания команды является TBD.

### 5.5. Исполнение команды

```yaml
SEQUENCE: USER_COMMAND_EXECUTION

STEPS:
  1: UI receives user action.
  2: UI sends selected action to CONTROL.
  3: CONTROL resolves command context.
  4: CONTROL resolves target and required parameters.
  5: CONTROL sends command directly to target.
  6: Target validates current applicability.
  7: Target executes or rejects command.
  8: Relevant provider publishes command changes when necessary.
  9: CONTROL updates command registry.
  10: UI receives updated available actions.
```

Исполнитель проверяет актуальность и допустимость команды непосредственно при её получении.

Доступность действия может измениться между его предоставлением и фактическим исполнением.

Форматы подтверждений, отклонений и ошибок определяются при проектировании публичных контрактов.

### 5.6. Пример изменения пользовательских возможностей

```yaml
SEQUENCE: PAUSE_PLAYBACK

INITIAL:
  MEDIA_STATE: PLAYING
  AVAILABLE_COMMAND: PAUSE

STEPS:
  1: UI sends PAUSE to CONTROL.
  2: CONTROL dispatches PAUSE to MEDIA.
  3: MEDIA validates and pauses playback.
  4: MEDIA updates its available commands.
  5: MEDIA notifies CONTROL.
  6: CONTROL updates PLAYER command group.
  7: UI receives RESUME availability.

RESULT:
  MEDIA_STATE: PAUSED
  AVAILABLE_COMMAND: RESUME
```

MEDIA является владельцем фактического состояния воспроизведения.

CONTROL хранит информацию о доступных пользовательских командах.

### 5.7. Навигация

CONTROL управляет функциональными навигационными контекстами.

```yaml
NAVIGATION_TYPES:

  ROOT:
    DESCRIPTION: Independent primary section

  HIERARCHICAL:
    DESCRIPTION: Child navigation context

  MODAL:
    DESCRIPTION: Temporary additional context
```

Правила:

- Корневые разделы являются самостоятельными навигационными контекстами.
- Переключение корневых разделов не формирует обычную последовательность обратной навигации.
- Действие «Назад» применяется к иерархическим и модальным переходам.
- Модальный контекст принадлежит разделу, из которого был открыт.
- Одновременно предусмотрен один активный модальный контекст.
- Новое модальное содержимое обновляет или заменяет существующий модальный контекст.
- Закрытие модального контекста возвращает пользователя к соответствующему исходному контексту.
- Графическое представление навигации принадлежит UI.

Точные правила сложных переходов и замены модальных контекстов определяются при проектировании CONTROL.

### 5.8. Буфер переходов

```yaml
TRANSITION_BUFFER:
  OWNER: CONTROL

  CONTENT:
    - Previous navigation context identifiers
    - References required for backward navigation

  UPDATE_CONDITIONS:
    - Accepted hierarchical transition
    - Accepted modal transition

  CLEAR_CONDITIONS:
    - Relevant root context change

  PURPOSE:
    - Hierarchical return
    - Modal return
```

Буфер содержит идентификаторы навигационных контекстов, а не полные копии содержимого страниц.

Обновление буфера осуществляется после фактически выполненного перехода.

Точная структура буфера является TBD.

### 5.9. Расширяемость CONTROL

Новый пользовательский модуль предоставляет собственные команды через публичный интерфейс.

Интеграция осуществляется посредством:

- Регистрации модуля.
- Установления необходимых зависимостей.
- Подключения наблюдения.
- Добавления применимых групп команд.
- Подключения необходимого графического представления.

Основной алгоритм CONTROL должен оставаться неизменным при подключении обычной независимой пользовательской функциональности.

## 6. MEDIA

### 6.1. Назначение

MEDIA является владельцем всей функциональности медиавоспроизведения.

```yaml
MEDIA:
  DEPENDENCIES:
    - NET
    - External media implementation when selected
    - Relevant platform media interfaces
    - PERSISTENT_STORAGE when required

  RESPONSIBILITIES:
    - Ordinary video playback
    - Shorts playback
    - Audio playback
    - Background playback
    - Media session management
    - Playback position
    - Pause and resume
    - Seeking
    - Buffering
    - Media request management
    - Session conflict resolution
    - Media resource management
    - Media cache management
    - Session metadata preservation
    - Session restoration
    - Available playback commands
```

MEDIA самостоятельно инициирует необходимые операции получения медиаданных.

Конкретный медиадвижок подключается через внутренний адаптер.

### 6.2. Собственный кеш MEDIA

MEDIA владеет самостоятельным кешем медиаданных и метаданных медиасессий.

```yaml
MEDIA_CACHE:
  OWNER: MEDIA

  CONTENT:
    MEDIA_DATA:
      - Required media data
      - Playback buffers
      - Other temporary media resources

    SESSION_METADATA:
      - Content identifier
      - Playback position
      - Playback state
      - Required playback parameters
      - Additional session information
```

MEDIA самостоятельно определяет необходимые данные, получает их и управляет их жизненным циклом.

Кеш MEDIA существует независимо от кеша FEED.

Медиасессия содержит собственный минимально необходимый набор данных для выполнения соответствующей функциональности.

Очистка FEED не должна нарушать активное воспроизведение, существование медиасессий или возможность их восстановления.

MEDIA должен иметь возможность выполнить воспроизведение по идентификатору контента независимо от наличия соответствующей записи в FEED.

Допустимо хранение необходимых MEDIA метаданных, даже если аналогичные сведения присутствуют в FEED.

Конкретные размеры, форматы и политика очистки кеша MEDIA являются TBD.

### 6.3. Медиасессия

Медиасессия представляет собой функциональный контекст воспроизведения определённого контента.

Условная структура:

```yaml
MEDIA_SESSION:
  SESSION_ID: Session identifier
  CONTENT_ID: Content identifier
  PLAYBACK_POSITION: Current position
  PLAYBACK_STATE: Local playback state
  PLAYBACK_PARAMETERS: Required parameters
```

Условные состояния:

```yaml
PLAYBACK_STATES:
  - LOADING
  - PLAYING
  - PAUSED
  - BUFFERING
  - ERROR
```

Окончательная структура медиасессии и модель состояний определяются при проектировании MEDIA.

Функциональное существование медиасессии независимо от способа её графического отображения.

### 6.4. Запуск воспроизведения

```yaml
SEQUENCE: PLAY_CONTENT

STEPS:
  1: UI receives content selection.
  2: CONTROL receives selected content identifier.
  3: CONTROL sends PLAY to MEDIA.
  4: MEDIA reads the prepared launch from FEED.
  5: MEDIA requests playback through its IFrame adapter.
  6: YouTube Player emits the playback result.
  7: MEDIA checks request relevance.
  8: MEDIA confirms the media session.
  9: FEED reconciles its collection ownership.
  10: MEDIA publishes available commands to CONTROL.
  11: MEDIA provides playback information to UI.
```

В текущей реализации медиапоток не передаётся через NET: его получает и воспроизводит IFrame Player.

### 6.5. Приоритет медиазапросов

Последний актуальный запрос имеет приоритет над предыдущими взаимозаменяемыми запросами.

```yaml
SCENARIO: Competing playback requests

REQUEST_SEQUENCE:
  - PLAY/VID1
  - PLAY/VID2

CURRENT_REQUEST: PLAY/VID2

RESPONSE_POLICY:
  VID1_RESPONSE: Obsolete for current playback
  VID2_RESPONSE: Applicable if still current
```

MEDIA определяет актуальность запросов и результатов.

Отмена предыдущего запроса может выполняться через NET при наличии технической возможности.

Даже если отмена невозможна, устаревший ответ не должен инициировать ранее выбранное воспроизведение.

Независимые операции сохраняют собственные контексты исполнения.

### 6.6. Внутриприкладной PiP

Внутриприкладной PiP является альтернативным графическим представлением существующей медиасессии.

```yaml
IN_APP_PIP:

  MEDIA:
    - Preserve current media session
    - Continue applicable playback
    - Provide playback commands

  CONTROL:
    - Update applicable command groups
    - Maintain navigation context

  UI:
    - Close full modal presentation
    - Display minimized player
    - Manage position
    - Manage size
    - Manage dragging
    - Manage corner snapping
    - Execute visual transitions
```

При сворачивании обычного плеера MEDIA продолжает соответствующую медиасессию.

При разворачивании используется та же медиасессия, если пользователь не запросил изменение контента.

Перемещение PiP является локальной графической операцией UI.

Закрытие PiP может сопровождаться функциональной командой прекращения воспроизведения.

Системный PiP за пределами приложения реализуется через соответствующие платформенные механизмы.

### 6.7. Запуск Shorts при активном PiP

MEDIA самостоятельно управляет конкуренцией двух медиасессий.

```yaml
SEQUENCE: PIP_TO_SHORTS

INITIAL:
  SESSION_A:
    TYPE: Ordinary video
    STATUS: Active playback
    PRESENTATION: PiP

TRIGGER:
  CONTROL sends Shorts playback command to MEDIA.

STEPS:
  1: MEDIA preserves SESSION_A metadata.
  2: MEDIA stops SESSION_A playback.
  3: MEDIA creates or activates SESSION_B.
  4: MEDIA obtains required Shorts media data.
  5: MEDIA starts SESSION_B playback.
  6: MEDIA updates available commands.
  7: UI displays corresponding media presentation.

RESULT:
  SESSION_A:
    STATUS: Preserved session metadata

  SESSION_B:
    TYPE: Shorts
    STATUS: Active playback
```

Данные первой сессии сохраняются внутри MEDIA.

Для остановленной сессии необязательно сохранять активный декодер и полный медиабуфер.

Восстановление может потребовать повторного получения медиаданных и восстановления позиции.

Точные условия восстановления, автоматического возобновления и поведения при ошибке запуска новой сессии являются TBD.

### 6.8. Фоновое воспроизведение

Переход интерфейса приложения в фон является системным событием.

MEDIA продолжает активное воспроизведение в пределах возможностей и ограничений операционной системы и используемого источника данных.

```yaml
BACKGROUND_PLAYBACK:
  APPLICATION_CONTEXT: BACKGROUND
  MEDIA_SESSION: PLAYING

  MEDIA:
    - Continue required playback operations
    - Request required media data
    - Maintain necessary playback resources

  NET:
    - Continue servicing applicable media requests
```

MEDIA самостоятельно определяет необходимые аудио- и видеоданные.

При наличии технической возможности может прекращаться ненужная обработка видеопотока с сохранением аудиовоспроизведения.

Окончательная политика загрузки и декодирования в фоне определяется при проектировании MEDIA.

Фоновое воспроизведение и системный PiP используют соответствующие платформенные механизмы.

## 7. FEED

### 7.1. Назначение

FEED является универсальным функциональным модулем временных коллекций контента.

```yaml
FEED:
  DEPENDENCIES:
    - NET

  COMPONENTS:
    - CONTENT_CONTAINERS
    - METADATA_CACHE
    - COLLECTION_LOADING
    - COLLECTION_LIFECYCLE

  RESPONSIBILITIES:
    - Store temporary content collections
    - Maintain content order
    - Maintain shared content metadata
    - Provide action templates
    - Provide content identifiers
    - Load content batches
    - Update collections
    - Release unnecessary temporary data
```

FEED обслуживает коллекции различных разделов приложения.

### 7.2. Внутренние контейнеры

Условный состав:

```yaml
FEED_CONTAINERS:
  - HOME
  - SHORTS
  - SEARCH_RESULTS
  - SUBSCRIPTIONS
  - HISTORY
  - PLAYLISTS
  - ADDITIONAL_COLLECTIONS
```

Контейнер является функциональной коллекцией, определяющей состав и порядок контента.

Условная структура:

```yaml
CONTENT_CONTAINER:
  CONTEXT_ID: Functional context identifier
  CONTENT_IDS: Ordered content identifiers
  ACTION_TEMPLATE: Applicable command template
  LOADING_INFORMATION: Collection loading context
```

Однородная коллекция может использовать общий шаблон команды.

Для неоднородных коллекций могут использоваться различные шаблоны действий.

Отображение коллекции принадлежит UI.

### 7.3. Кеш метаданных FEED

FEED содержит собственный общий кеш временных метаданных контента.

Условная структура записи:

```yaml
CONTENT_METADATA:
  CONTENT_ID: Content identifier
  TITLE: Content title
  AUTHOR: Content author
  DESCRIPTION: Content description
  DURATION: Content duration
  THUMBNAIL_REFERENCE: Thumbnail reference
  VIEW_COUNT: View count
  PUBLICATION_DATE: Publication date
```

Конкретный состав метаданных определяется при проектировании.

Различные коллекции могут ссылаться на одинаковые записи внутри кеша FEED.

```yaml
CONTENT_CONTAINERS:
  HOME: [VID1, VID2, VID3]
  SEARCH_RESULTS: [VID2, VID4]
  HISTORY: [VID1, VID4]

METADATA_CACHE:
  VID1: METADATA_RECORD_1
  VID2: METADATA_RECORD_2
  VID3: METADATA_RECORD_3
  VID4: METADATA_RECORD_4
```

Контейнеры определяют последовательность и принадлежность элементов.

Кеш хранит сведения о соответствующих элементах.

Общие записи позволяют избегать ненужного дублирования метаданных между коллекциями FEED.

### 7.4. Первоначальная загрузка

```yaml
SEQUENCE: LOAD_CONTENT_COLLECTION

TRIGGER:
  CONTROL activates corresponding FEED context.

STEPS:
  1: FEED checks its corresponding collection.
  2: If usable data exists, FEED may provide existing content.
  3: If required data is unavailable, FEED requests content from NET.
  4: NET obtains and returns requested content batch.
  5: FEED updates its metadata cache.
  6: FEED updates the existing playback collection from provider data.
  7: FEED provides action context to CONTROL.
  8: FEED provides content data to UI.
```

Необходимость получения первоначальной пачки определяется FEED.

Временные метаданные поступают из NET соответствующему функциональному потребителю и сохраняются в его собственном кеше.

### 7.5. Подгрузка

FEED определяет необходимость получения следующей пачки обычной коллекции.

```yaml
SEQUENCE: LOAD_NEXT_CONTENT_BATCH

STEPS:
  1: Applicable collection requires more content.
  2: FEED requests next batch from NET.
  3: NET returns requested batch.
  4: FEED updates metadata cache.
  5: FEED extends or updates corresponding collection.
  6: FEED publishes updated content.
```

Точные условия запуска подгрузки, размер пачки и механизм пагинации являются TBD.

Поисковые запросы следующей страницы относятся к поисковой функциональности SEARCH.

### 7.6. Результаты поиска

SEARCH выполняет поисковые операции и передаёт соответствующие результаты в FEED.

FEED сохраняет временную коллекцию поисковых результатов и необходимые метаданные.

Порядок результатов предоставляется соответствующей поисковой операцией.

### 7.7. Подписки и история

FEED может хранить отображаемые временные коллекции подписок, истории и других разделов.

Постоянная история просмотров, если она необходима, относится к постоянным пользовательским данным.

Временная коллекция отображаемой истории относится к FEED.

Источник истории, подписок и необходимость локального постоянного хранения являются TBD.

### 7.8. Жизненный цикл кеша

FEED самостоятельно управляет собственными временными данными.

Кеш должен иметь ограниченный жизненный цикл и не увеличиваться бесконечно при прокрутке.

Очистка выполняется с учётом потребностей собственных коллекций.

MEDIA самостоятельно сохраняет необходимые медиаданные и метаданные медиасессий.

Кеш FEED не является обязательной зависимостью воспроизведения.

```yaml
CACHE_RELATIONSHIP:
  FEED_CACHE_OWNER: FEED
  MEDIA_CACHE_OWNER: MEDIA

  LIFECYCLE: Independent

  FEED_CACHE_EVICTION:
    EFFECT_ON_MEDIA_SESSION: None
    EFFECT_ON_MEDIA_CACHE: None
```

Размеры кеша FEED, срок актуальности метаданных, условия удаления и возможность постоянного дискового кеширования являются TBD.

## 8. SEARCH

### 8.1. Назначение

SEARCH отвечает за выполнение поисковых операций.

```yaml
SEARCH:
  DEPENDENCIES:
    - NET
    - FEED

  RESPONSIBILITIES:
    - Receive search queries
    - Maintain current search context
    - Execute search requests
    - Process search responses
    - Determine request relevance
    - Cancel superseded requests when possible
    - Transfer valid results to FEED
    - Provide search-related commands
```

SEARCH владеет исполнением поиска.

FEED владеет соответствующими временными коллекциями результатов и их метаданными.

### 8.2. Выполнение поиска

```yaml
SEQUENCE: SEARCH_QUERY

STEPS:
  1: UI receives search query.
  2: UI sends search action to CONTROL.
  3: CONTROL dispatches query to SEARCH.
  4: SEARCH creates corresponding request context.
  5: SEARCH requests search results from NET.
  6: NET returns search results.
  7: SEARCH checks result relevance.
  8: SEARCH transfers applicable results to FEED.
  9: FEED updates metadata cache.
  10: FEED updates search result collection.
  11: FEED provides updated content to UI.
```

При выборе результата для воспроизведения команда передаётся через CONTROL в MEDIA.

### 8.3. Замещение запросов

```yaml
SCENARIO: Search query replacement

REQUESTS:
  - QUERY_A
  - QUERY_B

CURRENT_QUERY: QUERY_B

RESULT_POLICY:
  QUERY_A_RESULT: Obsolete
  QUERY_B_RESULT: Applicable if still current
```

Новый взаимозаменяемый поисковый запрос делает предыдущий неактуальным.

SEARCH может инициировать его отмену через NET.

При невозможности отмены устаревший результат игнорируется.

Независимые сетевые операции других модулей продолжают собственное исполнение.

Точные механизмы идентификации запросов, поисковой пагинации, подсказок, сортировки и фильтрации являются TBD.

## 9. NET

### 9.1. Назначение

NET является сервисным модулем получения внешних данных.

```yaml
NET:
  RESPONSIBILITIES:
    - Execute external data requests
    - Maintain active request contexts
    - Process concurrent requests
    - Return results to corresponding initiators
    - Support applicable request cancellation
    - Handle local network errors
    - Manage network resources
    - Adapt external data sources
```

Функциональный потребитель определяет, какие данные ему необходимы и когда их необходимо получить.

NET обеспечивает техническое получение соответствующих данных.

### 9.2. Независимость запросов

```yaml
REQUEST_OWNERSHIP:
  FEED:
    - Collection request relevance

  SEARCH:
    - Search request relevance

  NET:
    - Transport execution
    - Transport cancellation
    - Result delivery
```

NET обслуживает параллельные запросы различных функциональных компонентов.

Отмена операции относится к соответствующему запросу или группе взаимозаменяемых запросов.

Каждый функциональный инициатор самостоятельно проверяет актуальность полученного результата.

### 9.3. Конкуренция за ресурсы

Распределение сетевых ресурсов относится к ответственности NET.

Управление медиатрафиком в текущей реализации принадлежит YouTube IFrame Player, а не NET.

Конкретная политика приоритетов определяется при проектировании NET.

### 9.4. Работа в фоне

NET продолжает обслуживать необходимые запросы независимо от текущего графического контекста приложения в пределах возможностей платформы.

Прекращение необязательной сетевой активности определяется соответствующими функциональными инициаторами.

В текущем веб-прототипе MEDIA запрашивает паузу при скрытии приложения. Фоновое воспроизведение отложено до платформенной реализации.

FEED может прекращать необязательную предварительную загрузку.

Подписка NET на общие системные события определяется его реальной функциональной необходимостью.

### 9.5. Источники данных

Внешние реализации подключаются через внутренние адаптеры NET.

Текущий источник данных — анонимный YouTube InnerTube для FEED и SEARCH, медиавоспроизведение — YouTube IFrame Player. Авторизация и дальнейшая платформенная интеграция являются TBD.

Возможность подключения дополнительных видеосервисов рассматривается как направление расширения.

При поддержке нескольких источников потребуется различать принадлежность контента соответствующим поставщикам.

Точный формат идентификаторов источников определяется при утверждении соответствующей функциональности.

## 10. SETTINGS

### 10.1. Назначение

SETTINGS является функциональным модулем редактирования конфигураций других компонентов.

```yaml
SETTINGS:
  DEPENDENCIES:
    - PERSISTENT_STORAGE
    - Public configuration interfaces

  RESPONSIBILITIES:
    - Retrieve editable configurations
    - Provide available configuration parameters
    - Provide configuration commands
    - Process user modifications
    - Persist configuration changes
    - Notify configuration owners
```

### 10.2. Владение конфигурациями

Каждый настраиваемый модуль самостоятельно определяет:

- Структуру конфигурации.
- Доступные параметры.
- Значения по умолчанию.
- Допустимые значения.
- Функциональное значение параметров.
- Способ применения изменений.
- Необходимость реинициализации.

```yaml
CONFIGURATION_OWNERSHIP:

  CONFIGURATION_OWNER:
    - Configuration structure
    - Parameter semantics
    - Validation rules
    - Working configuration
    - Configuration application

  SETTINGS:
    - Editable configuration copy
    - User modification operations

  PERSISTENT_STORAGE:
    - Persistent configuration
```

### 10.3. Загрузка конфигурации

```yaml
SEQUENCE: MODULE_CONFIGURATION_LOADING

STEPS:
  1: Module requests own configuration from PERSISTENT_STORAGE.
  2: Module receives stored configuration.
  3: Module loads corresponding working configuration.
  4: Module initializes according to its configuration.
```

Каждый модуль самостоятельно загружает свою конфигурацию при инициализации.

### 10.4. Редактирование конфигурации

```yaml
SEQUENCE: CONFIGURATION_UPDATE

STEPS:
  1: CONTROL activates SETTINGS.
  2: SETTINGS retrieves required configuration copies.
  3: SETTINGS provides editable parameters and commands.
  4: UI receives user parameter modification.
  5: CONTROL dispatches modification to SETTINGS.
  6: SETTINGS processes modification according to owner-defined rules.
  7: SETTINGS persists valid modification.
  8: SETTINGS notifies configuration owner.
  9: Configuration owner applies corresponding change.
```

Изменения сохраняются непосредственно при редактировании.

Владелец самостоятельно определяет необходимость внутренней реинициализации.

Обработка ошибок сохранения, ошибок применения и возврата к предыдущей конфигурации является TBD.

## 11. UI

### 11.1. Назначение

UI объединяет графическое представление, обработку пользовательского ввода, графические жесты и анимации.

```yaml
UI:
  COMPONENTS:
    - GRAPHICAL_RENDERER
    - INPUT_HANDLER
    - GESTURE_HANDLER
    - PRESENTATION_STATE
    - ANIMATION_ENGINE

  RESPONSIBILITIES:
    - Render functional content
    - Render available commands
    - Capture user input
    - Forward functional actions
    - Manage graphical gestures
    - Manage graphical state
    - Manage visual transitions
    - Execute animations
    - Render media presentations
```

### 11.2. Функциональные и графические действия

```yaml
ACTION_CLASSIFICATION:

  FUNCTIONAL_ACTIONS:
    DISPATCH: UI to CONTROL

    EXAMPLES:
      - Play
      - Pause
      - Seek
      - Search
      - Change section
      - Change configuration

  GRAPHICAL_ACTIONS:
    EXECUTION: Inside UI

    EXAMPLES:
      - PiP dragging
      - Element positioning
      - Visual interpolation
      - Animation progress
```

Функциональные команды передаются CONTROL.

Чисто графические операции исполняются внутри UI.

### 11.3. Графические данные

UI получает доступные действия от CONTROL.

Содержимое коллекций и метаданные могут поступать непосредственно от FEED.

Информация о воспроизведении может поступать непосредственно от MEDIA.

UI использует публичные интерфейсы соответствующих владельцев функциональности.

### 11.4. Анимационный движок

Анимационный движок является внутренним компонентом UI.

```yaml
ANIMATION_OWNERSHIP:

  UI:
    - Executable animation algorithms
    - Animation execution
    - Current animation state
    - Graphical transitions

  PERSISTENT_STORAGE:
    - Persistent animation configuration
    - Configurable animation parameters
    - Declarative animation definitions if required
```

Функциональная корректность приложения должна сохраняться независимо от декоративных анимаций.

Графические переходы отображают функциональные изменения.

Конкретные алгоритмы, сценарии и параметры анимаций определяются при проектировании интерфейса.

### 11.5. Медиапредставления

UI определяет графическое представление обычного плеера, PiP и Shorts.

Обсуждавшиеся представления Shorts:

- Корневой раздел с адаптированной навигационной панелью.
- Модальное представление, открываемое из другого контекста.

Функциональное воспроизведение принадлежит MEDIA.

Различия графических представлений сами по себе не определяют необходимость отдельных медиадвижков.

### 11.6. Заменяемость представления

Функциональная система должна допускать исполнение и тестирование через минимальный тестовый или консольный интерфейс.

Полноценная графическая реализация подключается к определённым публичным функциональным контрактам.

## 12. SUPERVISOR

### 12.1. Назначение

SUPERVISOR является самостоятельным модулем технического системного управления.

```yaml
SUPERVISOR:
  MODE: SEMI_PASSIVE

  RESPONSIBILITIES:
    - Module initialization
    - Technical observation
    - Technical diagnostics
    - Error collection
    - Logging
    - Recovery initiation
    - Module reinitialization
    - Internal system reinitialization
    - Common system lifecycle event distribution when required
```

SUPERVISOR взаимодействует с техническими интерфейсами соответствующих модулей.

Внутренняя функциональная обработка принадлежит самим модулям.

### 12.2. Полупассивная диагностика

В нормальном режиме SUPERVISOR пассивно получает технические события и сообщения об ошибках.

Активная диагностика выполняется целенаправленно при возникновении соответствующей необходимости.

```yaml
SUPERVISOR_DIAGNOSTICS:

  DEFAULT_MODE: PASSIVE

  ACTIVE_DIAGNOSTIC_TRIGGERS:
    - Reported technical failure
    - Operation timeout
    - Failed recovery attempt
    - Explicit diagnostic request

  ACTIVE_MODE:
    SCOPE: Affected components
    DURATION: Limited by diagnostic necessity

  AFTER_DIAGNOSTICS:
    MODE: PASSIVE
```

Перечень событий является обсуждавшимся вариантом оснований для диагностики.

Точные условия запуска активных проверок, таймауты и ограничения частоты являются TBD.

Полупассивный режим предполагает отсутствие постоянного безусловного опроса всех модулей.

Скрытая неисправность неактивного компонента может оставаться необнаруженной до появления соответствующего события или целевой проверки.

### 12.3. Системные команды

Условный перечень:

```yaml
SYSTEM_OPERATIONS:
  - INIT
  - STATUS
  - PING
  - RESET
  - STOP
```

Примеры:

```text
SUPERVISOR-SYS-MEDIA/STATUS
SUPERVISOR-SYS-NET/RESET
```

Модули самостоятельно реализуют внутреннюю реакцию на системные операции.

Окончательный словарь системных команд является TBD.

### 12.4. Ошибки

Функциональные модули самостоятельно обнаруживают и обрабатывают доступные им локальные ошибки.

При необходимости технические сведения передаются SUPERVISOR.

SUPERVISOR собирает диагностическую информацию, журналирует технические неисправности и определяет необходимость дальнейшего технического восстановления.

Форматы кодов ошибок и журналов являются TBD.

### 12.5. Восстановление

```yaml
RECOVERY_LEVELS:

  LEVEL_1:
    ACTION: Local recovery
    EXECUTOR: Affected module

  LEVEL_2:
    ACTION: Module reinitialization
    INITIATOR: SUPERVISOR
    EXECUTOR: Affected module

  LEVEL_3:
    ACTION: HARD_REBOOT
    INITIATOR: SUPERVISOR
    DESCRIPTION: Internal application component reinitialization

  LEVEL_4:
    ACTION: TERMINATION
    CONDITION: Safe recovery is impossible
```

Переход на следующий уровень выполняется при невозможности восстановления на предыдущем.

Hard Reboot означает повторную внутреннюю инициализацию компонентов приложения.

Завершение процесса выполняется в пределах возможностей соответствующей платформы.

Автоматический перезапуск процесса не является обязательной функциональностью.

Информация о критическом отказе сохраняется при наличии технической возможности.

### 12.6. Восстановление связей

При реинициализации учитываются существующие зависимости и подписки.

Потребители должны получать действительные публичные интерфейсы восстановленных компонентов.

В веб-прототипе правила восстановления экземпляров и освобождения подписок описаны в §15.2.

### 12.7. Инициализация

SUPERVISOR осуществляет техническую инициализацию компонентов.

MODULE_REGISTRY предоставляет необходимые сведения для связывания зависимостей.

Функциональная готовность модуля к получению команды может существовать до выделения тяжёлых рабочих ресурсов.

Например, MEDIA может быть доступен для получения PLAY до создания активного видеодекодера.

Точный порядок запуска компонентов определяется при реализации.

## 13. Системный жизненный цикл

### 13.1. Получение системной информации

Источник информации о переходе приложения в фон и возвращении интерфейса является операционная система.

Используются системные API жизненного цикла.

```yaml
LIFECYCLE_DISTRIBUTION:
  SOURCE: Operating system

  RECEIVER:
    SUPERVISOR when common event distribution is required

  CONSUMERS:
    - Interested modules

  METHOD: Event-driven
```

Специфические платформенные события могут обрабатываться непосредственно соответствующими владельцами функциональности.

Заинтересованным модулям предоставляется текущее системное состояние и последующие изменения.

### 13.2. Системные контексты

Условные обозначения:

```yaml
APPLICATION_LIFECYCLE:
  - FOREGROUND
  - BACKGROUND
```

Системный контекст характеризует состояние интерфейса или приложения в соответствии с платформенным жизненным циклом.

Функциональные состояния модулей определяются отдельно.

Пример:

```yaml
APPLICATION_LIFECYCLE: BACKGROUND

MEDIA:
  PLAYBACK_STATE: PLAYING

NET:
  ACTIVITY: Required media request execution
```

### 13.3. Реакция модулей

```yaml
BACKGROUND_EVENT:

  MEDIA:
    - Continue permitted active playback
    - Maintain required media resources
    - Request required media data

  NET:
    - Continue necessary network operations

  UI:
    - Suspend unnecessary invisible rendering
    - Maintain required visible presentation when applicable

  FEED:
    - Suspend unnecessary content preloading when applicable

  SEARCH:
    - Suspend unnecessary search activity when applicable

  CONTROL:
    - Remain available for applicable commands and events

  SUPERVISOR:
    - Continue applicable semi-passive technical management
```

Каждый модуль самостоятельно реализует соответствующую реакцию.

Продолжение исполнения зависит от предоставляемых операционной системой возможностей.

Конкретные платформенные инструкции определяются при разработке Android- и iOS-реализаций.

## 14. PERSISTENT_STORAGE

### 14.1. Назначение

PERSISTENT_STORAGE является пассивной общей инфраструктурой постоянного хранения.

```yaml
PERSISTENT_STORAGE:
  TYPE: Shared infrastructure

  INTERFACE:
    - Read persistent data
    - Write persistent data

  PRIMARY_CONTENT:
    - Module configurations
    - Persistent animation parameters

  OPTIONAL_CONTENT:
    - Persistent user data
    - Local history
    - Cross-launch session restoration data
    - Disk cache
    - Declarative animation definitions
```

Дополнительные категории добавляются при наличии соответствующих функциональных требований.

### 14.2. Правила использования

Каждый модуль самостоятельно определяет необходимость постоянного сохранения собственных данных.

Чтение конфигураций доступно соответствующим модулям напрямую.

SETTINGS использует общее хранилище для редактирования конфигураций.

Временные данные принадлежат соответствующим функциональным владельцам.

FEED самостоятельно обслуживает кеш временных метаданных и коллекций.

MEDIA самостоятельно обслуживает кеш медиаданных и метаданных медиасессий.

Хранилище выполняет операции чтения и записи по запросам потребителей.

Чувствительные данные при необходимости сохраняются через защищённые платформенные механизмы.

Конкретная технология хранения, формат данных, сериализация и согласованность параллельных операций являются TBD.

## 15. MODULE_REGISTRY

### 15.1. Назначение

MODULE_REGISTRY является пассивной инфраструктурной структурой в оперативной памяти.

Она предназначена для идентификации модулей и установления зависимостей.

Каждая запись связывает адрес с экземпляром блока. Потребитель указывает нужные ему адреса в собственном методе `connect(registry)` и использует публичные интерфейсы полученных объектов.

### 15.2. Запуск и подписки

1. `createApplication` создаёт и регистрирует блоки. Браузер передаёт экземпляр UI до запуска. Дополнительный блок можно зарегистрировать парой `[адрес, экземпляр]` в параметре `modules`.
2. SUPERVISOR закрывает регистрацию и вызывает синхронный `connect(registry)` у каждого участника. Публичные интерфейсы всех экземпляров уже существуют. Подписчик сохраняет функцию отписки. Инициализацию другого блока запускает только SUPERVISOR.
3. После подключения всех участников SUPERVISOR вызывает и ожидает `init()` каждого блока. Повторный запуск на том же экземпляре SUPERVISOR возвращает уже созданную операцию запуска.
4. CONTROL находит исполнителей по методу `execute`, затем подписывается на публичный `commandOffers` поставщиков. Эти роли может выполнять один блок или два разных блока. Каждый поставщик публикует свои предложения либо функцию выбора предложений для текущего контекста. CONTROL проверяет получателей и доставляет команду по сохранённому адресу исполнителя.
5. При техническом восстановлении экземпляр блока сохраняется. SUPERVISOR вызывает его специализированное восстановление или повторяет функциональную инициализацию. Подписки фазы подключения действуют в течение жизни экземпляра. Подписки, созданные представлением при монтировании, освобождаются при его демонтаже.
6. При остановке `supervisor.dispose()` и при неудачном старте каждый начавший подключение блок освобождает свои связи через `disconnect()`. Затем SUPERVISOR освобождает ресурсы блоков, у которых начался `init()`. Оба обхода идут в обратном порядке. Новый запуск приложения создаёт новые экземпляры.

### 15.3. Владельцы связей в веб-прототипе

| Взаимодействие | До рефакторинга | Кто организует теперь |
|---|---|---|
| Поставщики и исполнители пользовательских команд | application передавал метод публикации и привязывал исполнителей | CONTROL обнаруживает исполнителей и наблюдает за публикациями FEED, MEDIA, SEARCH и SETTINGS. Собственную команду BACK публикует CONTROL |
| Изменение навигации CONTROL | application подписывал три блока | MEDIA управляет областью медиасессии, SEARCH отменяет запрос при выходе, FEED переключает активную выдачу. Каждый подписывается сам |
| Доступность соседей и запрос данных запуска у FEED | application передавал методы и подключал наблюдателя | MEDIA подписывается на доступность переходов, запрашивает у FEED идентификатор запуска и обращается к собственному IFrame-адаптеру |
| Подтверждение или завершение медиасессии | application подписывал FEED на MEDIA | FEED подписывается на MEDIA для согласования владения коллекциями по снимкам active/suspended |
| Выдача, поиск и настройки | application передавал зависимости конструкторам | FEED запрашивает коллекции у NET. SEARCH получает результаты у NET и передаёт выдачу FEED. SETTINGS публикует доступные команды владельца и передаёт изменение через updateSetting; MEDIA единолично проверяет, применяет, сохраняет и загружает собственную конфигурацию через PERSISTENT_STORAGE |
| Интерфейс и системная видимость | demo собирал данные, монтировал UI и подписывался на документ | Браузерный UI читает публичные данные FEED, MEDIA и SEARCH и наблюдает за CONTROL. SUPERVISOR принимает изменение видимости от хоста и доставляет его через `lifecycle` |
| Диагностика и восстановление | application передавал связанные методы SUPERVISOR | CONTROL, MEDIA и FEED обращаются к публичной диагностике SUPERVISOR. SUPERVISOR обходит зарегистрированные блоки по их техническим интерфейсам |

Проверки запускаются из корня проекта командами `node --test` и `node scripts/architecture-stress.mjs`. Стресс-тест использует фиксированные начальные значения генератора и проверяет завершившиеся группы пользовательских команд при разном порядке сетевых ответов.

## 16. COMMAND_PROTOCOL

### 16.1. Общий формат

Универсальный протокол определяет общую концепцию формирования межмодульных операций.

```text
SOURCE-OPERATION-TARGET/DATA
```

```yaml
COMMAND_FIELDS:
  SOURCE: Initiating component
  OPERATION: Operation category
  TARGET: Receiving component
  DATA: Action, identifiers or required parameters
```

### 16.2. Предварительные категории

```yaml
OPERATION_CATEGORIES:

  FUNCTIONAL:
    - GET
    - SET
    - SAVE
    - SEND
    - DELETE
    - START
    - STOP
    - CANCEL
    - UPDATE

  USER_CONTROL:
    CATEGORY: CTLR

  SYSTEM_CONTROL:
    CATEGORY: SYS
```

### 16.3. Примеры

```text
CONTROL-CTLR-MEDIA/PLAY/VID1
CONTROL-CTLR-MEDIA/PAUSE
CONTROL-CTLR-SEARCH/QUERY

MEDIA-GET-FEED/LAUNCH
MEDIA-CALL-IFRAME/VID1
FEED-GET-NET/NEXT_BATCH
SEARCH-SEND-FEED/RESULTS

SUPERVISOR-SYS-MEDIA/STATUS
SUPERVISOR-SYS-NET/RESET
```

Строковая запись используется как условная архитектурная нотация.

Техническая реализация может использовать типизированные структуры и прямые вызовы публичных интерфейсов.

Общий формат взаимодействия дополняется конкретными семантическими контрактами соответствующих модулей.

Публичные контракты определяют необходимые команды, параметры, результаты, события и ошибки.

Точные форматы, словарь операций и идентификаторы асинхронных запросов разрабатываются при проектировании функциональных компонентов.

## 17. EXTERNAL_ADAPTERS

### 17.1. Принцип устройства

Готовые библиотеки, фреймворки и внешние реализации подключаются внутри соответствующих модулей.

```yaml
MODULE_INTERNAL_STRUCTURE:

  PUBLIC_CONTRACT:
    ROLE: Communication with other Liquid Snake components

  FUNCTIONAL_LOGIC:
    ROLE: Module-owned functional behavior

  ADAPTER:
    ROLE: Interface and data translation

  EXTERNAL_IMPLEMENTATION:
    ROLE: Required technical functionality
```

Данная структура применяется там, где используется внешняя реализация.

### 17.2. Адаптация

```yaml
ADAPTER_TRANSLATION:

  OUTBOUND:
    - Internal commands to external API methods
    - Internal parameters to external data formats

  INBOUND:
    - External results to internal data formats
    - External events to module events
    - External errors to module error representation
```

Адаптер принадлежит соответствующему модулю.

Модуль сохраняет ответственность за функциональные сценарии, локальные состояния и публичный контракт.

При замене внешней библиотеки адаптер обеспечивает совместимость с существующим контрактом при условии эквивалентной функциональности новой реализации.

### 17.3. Возможные технологии

Ранее рассматривались:

```yaml
TECHNOLOGY_CANDIDATES:
  MEDIA:
    - Media3 / ExoPlayer
    - MPV

  EXTERNAL_DATA:
    - NewPipeExtractor
    - YouTube.js

  STORAGE:
    - SQLite

  OTHER:
    - Existing network libraries
    - Dependency injection frameworks
    - Existing event observation mechanisms
```

Это обсуждавшиеся варианты, а не утверждённый технологический стек.

Выбор производится на основании функциональных возможностей, совместимости, ограничений и измеряемого потребления ресурсов.

## 18. Разрешение конфликтов

Конфликт разрешается непосредственным владельцем соответствующей функциональности или ресурса.

```yaml
CONFLICT_OWNERSHIP:

  MEDIA_SESSION_COMPETITION:
    OWNER: MEDIA

  PLAYBACK_REQUEST_REPLACEMENT:
    OWNER: MEDIA

  NAVIGATION_CONFLICT:
    OWNER: CONTROL

  COMMAND_APPLICABILITY:
    OWNER: Command execution target

  SEARCH_REQUEST_REPLACEMENT:
    OWNER: SEARCH

  NETWORK_RESOURCE_COMPETITION:
    OWNER: NET

  CONTENT_COLLECTION_LIFECYCLE:
    OWNER: FEED

  CONTENT_METADATA_CACHE:
    OWNER: FEED

  MEDIA_CACHE:
    OWNER: MEDIA

  GRAPHICAL_CONFLICT:
    OWNER: UI

  ANIMATION_CONFLICT:
    OWNER: UI

  CONFIGURATION_APPLICATION:
    OWNER: Configuration owner

  TECHNICAL_FAILURE:
    OWNERS:
      - Affected module
      - SUPERVISOR
```

При обнаружении нового межмодульного ограничения необходимо определить принадлежащую ему функциональность или общий ресурс.

Дополнительные механизмы координации рассматриваются при наличии конкретной функциональной необходимости.

Количество модулей само по себе не определяет потребность в дополнительной координации.

## 19. Управление ресурсами

```yaml
RESOURCE_MANAGEMENT:

  EXECUTION:
    - Event-driven observation
    - Lazy allocation of expensive resources
    - Release unused resources

  CACHE:
    - Independent MEDIA cache lifecycle
    - Independent FEED cache lifecycle
    - Bounded temporary data retention
    - Avoid unnecessary metadata duplication

  NETWORK:
    - Preserve independent requests
    - Cancel obsolete requests when applicable
    - Reject obsolete results

  GRAPHICS:
    - Render required content
    - Suspend unnecessary invisible rendering

  MEDIA:
    - Allocate required playback resources
    - Prefer hardware acceleration when supported
    - Preserve minimal session metadata when sufficient

  DIAGNOSTICS:
    - Semi-passive observation
    - Targeted active checks
```

Логическая доступность модуля не требует постоянного выделения всех его рабочих ресурсов.

Например, остановленная медиасессия может сохранять необходимые метаданные без удержания активного видеодекодера.

Функциональная независимость MEDIA и FEED имеет приоритет над устранением небольшого необходимого дублирования данных между их кешами.

## 20. Расширяемость

Каждая новая функциональность размещается в компоненте соответствующей ответственности.

Самостоятельный модуль создаётся при наличии отдельной функциональной задачи.

```yaml
NEW_MODULE:
  REQUIRED:
    - Unique module identifier
    - Functional responsibility
    - Public contract
    - Required dependencies
    - Functional implementation
    - Independent testability

  WHEN_APPLICABLE:
    - User command provider
    - System interface
    - Internal cache
    - Configuration
    - External adapter
    - Graphical representation
```

Принцип интеграции:

```yaml
MODULE_INTEGRATION:
  1: Define responsibility.
  2: Define public contract.
  3: Register module.
  4: Bind required dependencies.
  5: Connect applicable command observation.
  6: Extend command groups.
  7: Connect required presentation.
  8: Validate interaction.
```

Расширение пользовательской функциональности осуществляется через соответствующие группы команд CONTROL.

Основные алгоритмы независимых компонентов должны сохраняться при добавлении несвязанной функциональности.

## 21. Тестирование

### 21.1. Принцип

Каждый модуль тестируется через публичный интерфейс по принципу чёрного ящика.

Реальные зависимости могут заменяться тестовыми реализациями с контролируемым поведением.

```yaml
MODULE_TEST:
  INPUT: Public test command
  TARGET: Module under test
  DEPENDENCIES: Controlled test implementations

  VERIFY:
    - Functional result
    - Applicable state changes
    - Returned data
    - Published events
    - Error handling
    - Resource lifecycle
```

### 21.2. Уровни

```yaml
TEST_LEVELS:
  - Isolated module testing
  - External adapter testing
  - Public contract testing
  - Intermodule integration testing
  - Functional system testing without full UI
  - Lifecycle testing
  - Recovery testing
  - Resource consumption measurement
  - UI testing
  - Animation testing
```

### 21.3. Основные сценарии

```yaml
TEST_SCENARIOS:

  CONTROL:
    - Initial command availability
    - Dynamic command updates
    - Command dispatch
    - Obsolete command validation
    - Simultaneous command groups
    - Root navigation
    - Hierarchical return
    - Modal return
    - New command group integration

  MEDIA:
    - Playback start
    - Pause and resume
    - Competing playback requests
    - Obsolete media responses
    - PiP minimization and expansion
    - Shorts session replacement
    - Session restoration
    - Background playback

  FEED:
    - Initial collection loading
    - Additional content loading
    - Shared metadata references
    - Collection update
    - Temporary metadata eviction

  CACHE_INDEPENDENCE:
    - Playback without corresponding FEED metadata
    - FEED cache eviction during active playback
    - MEDIA session restoration after FEED cache eviction

  SEARCH:
    - Search execution
    - Query replacement
    - Obsolete search results
    - Result transfer to FEED

  NET:
    - Concurrent independent requests
    - Applicable request cancellation
    - Correct result delivery
    - Background media requests

  SETTINGS:
    - Configuration loading
    - Parameter modification
    - Immediate persistence
    - Configuration owner notification
    - Persistence failure
    - Configuration application failure

  SUPERVISOR:
    - Passive observation
    - Targeted active diagnostics
    - Local recovery
    - Module reinitialization
    - Dependency and subscription restoration
    - Recovery escalation
```

Окончательные критерии приёмки определяются при проектировании соответствующих модулей.

### 21.4. Производительность

```yaml
PERFORMANCE_METRICS:
  - RAM consumption
  - CPU load
  - GPU load
  - Energy consumption
  - Network traffic
  - Startup latency
  - Command execution latency
  - Playback stability
  - Resource release
  - UI rendering performance
```

Целевые значения определяются после появления измеряемой реализации.

Архитектурная эффективность подтверждается практическими результатами.

## 22. Стратегия реализации

Первоначальная задача — создание работоспособной функциональной основы приложения без полноценного графического интерфейса.

Функциональные модули проектируются и тестируются через публичные контракты.

Реальные межмодульные сценарии проверяются по мере реализации.

После проверки функциональной основы разработка ориентируется на Android-приложение.

В дальнейшем рассматривается реализация под iOS.

Переносимость архитектурных контрактов и переносимость программного кода рассматриваются отдельно.

Конкретные язык программирования, фреймворки и платформенные реализации определяются по функциональным требованиям.

## 23. Правила интерпретации спецификации

Данный документ определяет согласованную логическую архитектуру Liquid Snake.

Указанные владельцы функциональности, данных и ресурсов являются основными архитектурными требованиями.

Структурированные описания демонстрируют назначение компонентов и направление взаимодействия.

Примеры команд, структур данных и последовательностей операций являются концептуальными описаниями, если соответствующий программный контракт ещё не утверждён.

TBD обозначает технический или функциональный вопрос, требующий определения при проектировании соответствующего модуля.

Архитектурное изменение требует конкретного функционального или технического обоснования.

При реализации необходимо сохранять определённое распределение ответственности, независимость кешей, прямые межмодульные связи, событийное пользовательское управление и полупассивное системное наблюдение.

Статус архитектуры: концептуально определена; практическая реализация и проверка предстоят.

---

## 24. Контекст разработки для следующих чатов

README начинается с полного авторского промта «LIQUID SNAKE — ARCHITECTURE SPECIFICATION v0.5» (разделы 1–23). При обновлении контекста сохраняйте промт в самом начале файла. Записывайте прогресс и открытые вопросы ниже. Меняйте текст промта только при явном пересмотре спецификации автором проекта.

### Текущий этап — навигация CONTROL

Рабочая ветка — `core`. Предыдущий веб-прототип и его история сохранены в `archive/web-prototype` на коммите `0b01355`. Ветка `main` содержит исходную точку нового этапа. Сначала проверяем функциональные сценарии без полноценного интерфейса, далее ориентируемся на Android.

Первая исполняемая версия навигации находится в [src/control/navigation.mjs](src/control/navigation.mjs). Для проверки контракта выбраны JavaScript ES-модули и встроенный тестовый раннер Node.js. Выбор языка и библиотек для Android остаётся открытым. FEED, MEDIA и SEARCH в проверках заменены тестовыми исполнителями.

#### Решение автора о доступности команд

Каждый модуль сам определяет и предоставляет набор доступных пользовательских команд. CONTROL хранит наборы отдельно по поставщикам. При переходе между разделами поставщики, которым важен контекст, определяют, какие действия продолжать предоставлять. Набор модуля медиасессии доступен во всех контекстах, пока модуль активен. При приостановке модуль отзывает свой набор. Пауза воспроизведения у активной сессии может менять состав действий (например, PAUSE на RESUME).

| Операция прототипа | Наблюдаемое поведение |
| --- | --- |
| `publish(provider, offers)` | Модуль публикует текущие действия. Они доступны при переходах между разделами до следующего обновления этого модуля. Пустой массив отзывает набор. |
| `publish(provider, offersForContext)` | Если набор зависит от раздела, модуль передаёт собственную синхронную функцию от идентификатора контекста. CONTROL вызывает её при публикации и при принятом переходе. Функция только возвращает набор. При изменении внутреннего состояния поставщик может сразу опубликовать обновление. |
| `selectRoot`, `push`, `openModal`, `back` | Смена корня очищает историю. Замена модального содержимого сохраняет исходную страницу. Пока модальный контекст открыт, попытки перейти в корень или дочернюю страницу возвращают `false`. |
| `snapshot()`, `subscribe(onChange)` | После уведомления получатель может прочитать корень, контекст, доступность возврата и карту `commandsByProvider`: идентификатор модуля → его действия. Поле `commands` сохраняет общий список для существующих потребителей. |
| `activate(command, parameters)` | CONTROL принимает выбор, пока модуль продолжает предоставлять соответствующее действие, и передаёт операцию и параметры исполнителю. Исполнитель проверяет применимость. Отозванный выбор получает `unavailable`. |

Для текущего прототипа модуль сохраняет объект описания действия, пока считает это тем же предложением. Если состав группы меняется частично, объекты оставшихся действий можно использовать дальше. После отзыва и повторного появления действия UI получает новый объект выбора. Это рабочее соглашение JavaScript-прототипа. Формат контракта для других платформ остаётся открытым.

Проверка из корня ветки: `node --test` (выполнена на Node.js 24). В [тестах навигации](test/navigation.test.mjs) поставщики и исполнители тестовые. Проверены переключение FEED и SEARCH, сохранение выбора MEDIA при навигации, отзыв команд при приостановке и их повторная публикация, независимость одноимённых действий разных поставщиков и проверка применимости исполнителем. Следующие правила доступности определяются при проектировании каждого функционального модуля.

### Наблюдение UI за CONTROL

При создании `new UI(control, render)` UI подписывается на CONTROL, сохраняет начальный снимок в `ui.view` и вызывает `render(view)`. Каждое уведомление CONTROL обновляет снимок и вызывает отрисовку. Параметр `render` необязателен. Пользовательский выбор передаётся через `ui.activate(command, parameters)`. При закрытии представления `ui.dispose()` снимает подписку.

Из корня проекта запустите `node --test test/ui.test.mjs`. Первый тест проверяет обновления при навигации и отключение подписки. Второй проверяет передачу PLAY и отказ CONTROL при повторном выборе отозванной команды.

### Как передавать работу следующему чату

В конце этапа обновляйте этот раздел. Указывайте рабочую ветку и последний проверенный коммит реализации, какие решения принял автор, что реализовано и проверено, какие вопросы остались и с какого сценария продолжить. Если решение пока обсуждается, указывайте его как открытый вопрос.

### Простое отображение UI в браузере

Запустите `node src/net/server.mjs` и откройте `http://localhost:8080/`. Обычный статический сервер не обслуживает запросы NET.

Страница использует реальные ответы YouTube в анонимном режиме. Поиск доступен через раздел SEARCH. Главная, подписки, Shorts и воспроизведение имеют ограничения, описанные в начале README.

### Исполняемые модули прототипа

Сборка модулей находится в `src/application.mjs`, браузерная точка входа — `demo/main.mjs`. Используются штатные ES-модули и API браузера. Все тесты запускаются командой `node --test`.

| Компонент | Реализованное поведение |
| --- | --- |
| CONTROL | Корни, дочерние контексты, модальное окно, публикация и отзыв действий. Выбранная ссылка связывает PLAY с конкретным ID. |
| FEED | Упорядоченные коллекции HOME, SHORTS и SEARCH, постраничная замена и общий временный кеш метаданных. Записи освобождаются после удаления последней ссылки из коллекций. |
| SEARCH | Запросы к NET, отмена и отбрасывание устаревших ответов, передача результата FEED. |
| NET | Анонимные запросы к YouTube через локальный адаптер, нормализация ответов, независимая отмена запросов и идентификация сетевой сессии. |
| MEDIA | Единственный IFrame Player, подтверждение состояния по событиям, приоритет последнего запуска, позиция, мини-плеер, автовоспроизведение и восстановление сессии после Shorts. |
| SETTINGS | Публикация команд изменения параметров владельца MEDIA; проверка и сохранение принадлежат MEDIA. |
| UI | Наблюдение за CONTROL, отображение ссылок и медиасессии, ввод запроса и позиции, передача действий. |
| SUPERVISOR | Инициализация, журнал технических ошибок, диагностика по имени, повторная инициализация через существующие интерфейсы, распределение событий видимости. |
| Инфраструктура | Реестр интерфейсов, дескрипторы команд и ответов, постоянная конфигурация через адаптер localStorage. |

Демонстрационный каталог сохранён только в тестовой фикстуре. Производственный MEDIA использует IFrame Player; системный PiP и платформенное фоновое воспроизведение не реализованы.
