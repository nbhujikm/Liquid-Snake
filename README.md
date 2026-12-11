# LIQUID SNAKE — ARCHITECTURE SPECIFICATION v0.5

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
    REQUESTS_FROM_NET:
      - Required media data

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
    - External service session and authentication context (planned)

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
  4: MEDIA determines required media data.
  5: MEDIA requests required data from NET.
  6: NET returns requested data.
  7: MEDIA checks request relevance.
  8: MEDIA prepares media resources.
  9: MEDIA starts playback.
  10: MEDIA publishes available commands to CONTROL.
  11: MEDIA provides playback information to UI.
```

Конкретный способ передачи медиапотока между NET, MEDIA и внешним медиадвижком зависит от выбранной технической реализации.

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
  6: FEED updates ordered content identifiers.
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
  MEDIA:
    - Playback request relevance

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

При необходимости активное медиавоспроизведение может иметь приоритет над необязательной предварительной загрузкой контента.

Конкретная политика приоритетов определяется при проектировании NET.

### 9.4. Работа в фоне

NET продолжает обслуживать необходимые запросы независимо от текущего графического контекста приложения в пределах возможностей платформы.

Прекращение необязательной сетевой активности определяется соответствующими функциональными инициаторами.

MEDIA продолжает инициировать необходимые медиазапросы.

FEED может прекращать необязательную предварительную загрузку.

Подписка NET на общие системные события определяется его реальной функциональной необходимостью.

### 9.5. Источники данных

Внешние реализации подключаются через внутренние адаптеры NET.

Первый целевой источник — YouTube. Управление сетевой сессией и авторизацией пользователя относится к NET. На текущем этапе реализуется анонимный режим. Конкретный поддерживаемый способ авторизации, получение реальных медиапотоков и телеметрия остаются TBD. См. §24.5.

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
| Доступность соседей и запрос данных запуска у FEED | application передавал методы и подключал наблюдателя | MEDIA подписывается на доступность очереди, запрашивает у FEED параметры потока и обращается к NET |
| Подтверждение или завершение медиасессии | application подписывал FEED на MEDIA | FEED подписывается на MEDIA для согласования очереди и освобождения коллекций |
| Выдача, поиск и настройки | application передавал зависимости конструкторам | FEED запрашивает коллекции у NET. SEARCH получает результаты у NET и передаёт выдачу FEED. SETTINGS применяет настройки через MEDIA и сохраняет их через PERSISTENT_STORAGE. MEDIA читает собственные настройки |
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

MEDIA-GET-NET/VID1
NET-SEND-MEDIA/MEDIA_DATA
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

Статус архитектуры: функциональная основа веб-прототипа реализована и принята автором; следующий этап — подключение реального NET. Проверки с локальными заглушками не подтверждают работу реального сервиса.

---

## 24. Актуальный контекст разработки для следующих чатов

**Обновлено: 11.12.2026.** Основной README — единая точка входа для разработчика и Codex. Разделы 1–23 сохраняют авторскую архитектурную спецификацию v0.5 с согласованными уточнениями; §24 фиксирует действующие контракты прототипа, принятые решения и следующие задачи. Исторический журнал экспериментов хранится в [README.experimental.md](https://github.com/nbhujikm/Liquid-Snake/blob/core/README.experimental.md). Если старый пример или журнал противоречит более позднему уточнению, применяется последнее согласованное правило; расхождение с кодом должно быть отмечено, а не скрыто.

### 24.1. Стадия и ветки

- `core` — основная ветка с принятой функциональной реализацией. Исходный коммит для данного обновления документации: `e56c3858983078a4ca4deae1117e7f6a2a19b2c4` (Let functional modules own their connections and lifecycle).
- `core(net)` — целевая ветка разработки реального NET. Она была очищена отдельным коммитом `4b3e699`; автор подтвердил, что результат текущей локальной работы Codex будет опубликован в неё. До этого ветка не является готовым исходным деревом приложения. Для локальной реализации следует использовать актуальный код `core`, а не пустую удалённую ветку.
- По состоянию на проверку 11.12.2026 GitHub возвращает только ветки `core` и `core(net)`; отдельный ref `main` не найден. Основной является `core`.
- Существуют полноценные функциональные модули и базовый браузерный UI. NET и MEDIA ещё используют тестовые данные и моделирование воспроизведения; интеграция реального видеосервиса, декодирование и системный PiP не подтверждены.
- После проверки реального NET и воспроизведения планируется платформенная реализация для Android, затем рассматривается iOS. Язык и платформенные библиотеки не утверждены.

### 24.2. Политика взаимодействия — действующая реализация

| Блок | Ответственность |
| --- | --- |
| CONTROL | Принимает пользовательские команды, проверяет доступность и направляет исполнителям; владеет навигацией, историей, областью просмотра и единственным BACK. Данные приложения через CONTROL не маршрутизируются без функциональной необходимости. |
| FEED | Универсальные коллекции и общий кеш метаданных, GLOBAL и PLAY, очередь и подбор соседнего элемента, продолжения, контекстные библиотеки, очистка по жизненному циклу. |
| MEDIA | Медиасессии, состояние воспроизведения, независимый кеш, идентичность запуска, NEXT/PREVIOUS, RETRY_STREAM, правила Shorts и мини-плеера. |
| SEARCH | Запуск и отмена поиска, актуальность запроса, передача результата FEED. |
| NET | Выполнение независимых запросов, транспорт и отмена, нормализация внешних данных, локальные сетевые ошибки; управление сетевой сессией и авторизацией — согласованная следующая задача. |
| SETTINGS | Изменение и сохранение конфигураций через публичные интерфейсы владельцев. |
| UI | Представление доступных действий и данных, жесты, прокрутка и графическое состояние; не определяет функциональную политику. |
| SUPERVISOR | Инициализация, технические ошибки, диагностика, восстановление, доставка применимых системных событий. |

- `src/application.mjs` только создаёт и регистрирует экземпляры, запускает SUPERVISOR. Связывание находится у самих потребителей в `connect(registry)`; отписка — в `disconnect()`. SUPERVISOR организует фазы connect/init и обратное освобождение. Реестр — пассивная инфраструктура адресов и экземпляров, не диспетчер функциональных запросов. Динамическая саморегистрация обсуждалась, но не утверждена.
- CONTROL обнаруживает исполнителей и поставщиков команд через публичные интерфейсы; поставщик может отличаться от исполнителя. Модуль определяет и отзывает свои предложения. Исполнитель повторно проверяет применимость команды.
- Блоки взаимодействуют напрямую, данные и состояния принадлежат их владельцам. Не вводить новое центральное ядро состояний, глобальный посредник или функциональные инструкции в application.mjs.
- FEED, MEDIA, SEARCH самостоятельно получают NET через реестр. SEARCH и FEED наблюдают навигацию CONTROL; MEDIA также наблюдает её для жизненного цикла сессий. MEDIA получает у FEED параметры запуска и соседний элемент, наблюдает доступность направлений очереди.
- В текущем коде FEED **подписан на события медиасессии MEDIA** (feed.mjs, connect → subscribeSession). Это не наблюдение за каждым изменением позиции или паузой: события согласуют подтверждение, замену и завершение PLAY, освобождение коллекций. Автор позднее уточнил, что FEED не должен наблюдать MEDIA и MEDIA запрашивает следующий ID; расхождение с кодом требует отдельного подтверждения новой схемы жизненного цикла. Не удалять действующую подписку и не перепроектировать контракты при реализации NET без отдельного утверждения.
- SUPERVISOR не запускает восстановление при штатном просмотре; recover применим только при зарегистрированной неисправности соответствующего блока. Диагностическая запись не обязательно означает неисправность, допускающую восстановление. Независимые ошибки и подписчики изолируются.

### 24.3. Актуальные функциональные сценарии

- FEED хранит единое хранилище коллекций. HOME, SUBSCRIPTIONS и SHORTS имеют стабильные корневые идентификаторы; SETTINGS не является коллекцией. GLOBAL — активная глобальная выдача, PLAY — отдельный контекст медиасессии. WATCH, SEARCH, CHANNEL, дочерние вкладки и COMMENTS создаются по необходимости.
- Контейнер содержит контекст запроса, упорядоченные вхождения, continuation, загрузку и ошибки; sections/defaultSection позволяют строить динамические вкладки без списка вкладок, зашитого в UI. Продолжение принадлежит конкретной коллекции. Метаданные FEED и MEDIA независимы.
- PLAY из карточки публикует FEED. CONTROL доставляет команду FEED и MEDIA; подготовка FEED связывает выбранный ID, контекст, очередь и запуск. Результат PLAY определяется MEDIA, а выдача сопутствующих данных загружается отдельно.
- NEXT/PREVIOUS исполняет MEDIA: запрашивает соседа у FEED, который владеет очередью и при необходимости загружает её продолжение. FEED переключает выбранную библиотеку и инициирует свой запрос NET; MEDIA отправляет отдельный запрос потока. Ответы обрабатываются независимо. Успешный поток подтверждает позицию очереди. RETRY_STREAM повторяет только запрос потока, а REFRESH — соответствующую библиотеку.
- FEED освобождает весь PLAY при окончательном завершении соответствующей медиасессии; пауза, сворачивание и временное сохранение обычного видео ради Shorts не уничтожают его. Поздние ответы не должны возобновлять завершённые сессии или подменять актуальные коллекции.
- Обычный BACK применяется только к иерархическому/модальному контексту. При pip=true выход из WATCH сохраняет обычную медиасессию, EXPAND возвращает к ней без нового запроса. При pip=false сессия завершается. Shorts ограничены областью просмотра и не переходят в мини-плеер. При допустимом PiP предшествующая обычная сессия может сохраняться и восстанавливаться. Системное фоновое воспроизведение и системный PiP зависят от платформы.
- SEARCH отменяет устаревшие запросы и передаёт выдачу FEED; FEED владеет коллекцией результатов. Возможность объединения SEARCH и NET обсуждалась, но не утверждена.
- Комментарии, каналы, динамические вкладки и Shorts уже представлены функциональными сценариями на тестовом источнике. Открытие отдельных плейлистов, ответы на комментарии, комментарии Shorts, реальная авторизация и автоматический переход по окончании ролика не заявляются реализованными.

### 24.4. Действующий контракт NET и задача интеграции

Исходная точка: `src/net/net.mjs`. Публичный метод текущей реализации:

```js
request(source, operation, value, signal)
```

| Потребитель | Операция | Текущий контракт |
| --- | --- | --- |
| FEED | collection | value.context; результат rows, continuation и дополнительные поля выдачи при необходимости |
| FEED | continuation | value.context, value.continuation; следующая страница той же коллекции |
| SEARCH | query | строка запроса; результат — массив элементов |
| MEDIA | stream | ID или объект параметров с id; текущая заглушка возвращает id, duration |

Поддерживаемые тестовой реализацией контексты: home, home_tab, subscriptions, shorts, short_library, comments, channel, channel_tab, watch. Для выдач применяются sections/defaultSection, channel, comments и контекстные параметры по существующим контрактам. Точные структуры проверять по актуальному коду и тестам, а не угадывать по примерам спецификации.

**Цель этапа:** заменить локальный источник реальными данными YouTube, сохранив публичные контракты и распределение функциональных обязанностей. NET адаптируется к приложению, а не наоборот.

- Использовать результаты исследования сетевых запросов настольной версии YouTube, сохранённые на компьютере автора в `C:\Users\perdu\LiquidSnake-InnerTube-Research` (путь из ранее переданного контекста; наличие файлов в текущем окружении не перепроверено). Изучить отчёты, каталог запросов и исходные ответы; при недоступности материалов явно сообщить об этом, не выдумывать результаты.
- Проверить применимость исследованных операций browse, search, next, player, get_watch, reel и resolve_url; выбирать по фактическим потребностям действующих блоков. Не считать все методы обязательными или доступными анонимно. Внешние JSON-структуры, URL, continuation и контекстные параметры нормализуются внутри NET; FEED хранит непрозрачные параметры своих коллекций.
- Транспортная отмена принадлежит NET, актуальность функционального результата проверяется инициатором. Последний конфликтующий запрос может вытеснять предыдущий только в соответствующей группе, не отменяя независимые операции. Не задерживать поток ожиданием рекомендаций и наоборот. Возможное объединение запросов (включая get_watch) допустимо только при сохранении независимости потребителей.
- Проверить браузерные ограничения CORS и возможности законного доступа; при необходимости использовать минимальный локальный адаптер внутри инфраструктуры NET. Не обходить ограничения сервиса и не подменять реальные ошибки тестовыми данными. Реальные параметры потока и фактическую воспроизводимость проверять отдельно.
- Не изменять CONTROL, FEED, MEDIA, SEARCH, UI и SUPERVISOR ради особенностей API. Если существующего контракта недостаточно (например, продолжения поиска), зафиксировать необходимое минимальное изменение для отдельного решения. Не вводить лишние модули, глобальные кеши или сторонние зависимости без необходимости.

### 24.5. Сетевая сессия и авторизация

**Согласовано 11.12.2026:** авторизация пользователя входит в ответственность NET. На первом этапе рабочий режим — анонимный, без фиктивного аккаунта.

NET владеет текущим сетевым контекстом и применяет его самостоятельно. Сетевая сессия и медиасессия независимы. Другие блоки не хранят и не передают cookies, токены и параметры авторизации. При необходимости NET может сообщать публичное состояние сессии и непрозрачный внутренний идентификатор; это предложение к проектированию контракта, а не утверждённый формат API. При смене сетевой сессии результаты предыдущей сессии не должны применяться к новой. Не создавать отдельный AUTH и не усложнять текущие контракты преждевременно.

Официальный OAuth для YouTube Data API и авторизованная браузерная сессия внутреннего интерфейса — разные механизмы. Их взаимозаменяемость не подтверждена. Способ поддерживаемого входа остаётся открытым; исследовать отдельно. HAR, токены, cookies, личные данные и секреты не включать в репозиторий, тестовые fixtures или журналы.

### 24.6. Проверки и критерии приёмки

Исторический [журнал проверок](https://github.com/nbhujikm/Liquid-Snake/blob/core/README.experimental.md#7-проверка-реализации) фиксирует последовательные результаты 26/26 → 30/30 → 37/37 → 44/44 → 51/51 → 58/58 → 68/68 → 76/76 → 86/86 → 91/91 → 105/105 → 112/112 тестов Node.js. При рефакторинге владельцев связей все 112 прежних тестов прошли до и после; добавлены семь проверок, всего 119. Журнал фиксирует одинаковый стресс-отчёт до и после рефакторинга: 6 000 серий, 26 447 активаций, 759 искусственных сетевых отказов. Это **ранее зафиксированные** результаты на локальном NET, не новый прогон от 11.12.2026 и не доказательство реальной работы YouTube.

Запуск из корня исходного дерева:
- `node --test` — функциональные и интеграционные тесты с контролируемыми зависимостями.
- `node scripts/architecture-stress.mjs` — стресс-тест, если скрипт присутствует в локальной версии; его наличие следует проверить, прежде чем заявлять о повторном прогоне.
- `py -m http.server 8000` или Live Server; браузер: http://localhost:8000/.

Для нового NET отдельно проверить реальными запросами анонимную выдачу, поиск, продолжения, доступные каналы/вкладки/комментарии, параметры потока, независимые запросы FEED/MEDIA, ошибки, отмену, быстрые пользовательские переключения и отсутствие применения устаревших результатов. Авторизованные операции (например, подписки) в анонимном режиме должны явно отражать ограничение, а не показывать искусственные персональные данные. Отдельно перечислить недоступные операции и причины. Не считать заглушку или получение метаданных доказательством успешного воспроизведения.

### 24.7. Открытые вопросы и дальнейшая работа

- Реальный транспорт, поддерживаемые анонимные запросы, форматы выдачи, сроки действия продолжений и параметры медиапотоков.
- Способ авторизации, смена сетевого контекста и безопасное хранение секретов.
- Уточнение связи FEED/MEDIA и возможное объединение SEARCH/NET — обсуждение, не поручение на рефакторинг.
- Продолжения поиска, кеш неактивных контейнеров, реальные вкладки, открытие плейлистов, autoplay, системный PiP.
- Реальный MEDIA и измерения памяти, CPU, трафика, задержек и энергии.

По завершении этапа Codex обновляет этот раздел по фактическому коду, указывает проверенный коммит и реальные результаты тестирования, коммитит и публикует работу в `core(net)`. Не сливать в `core` до отдельного утверждения. Не перезаписывать чужие незавершённые изменения. Перед публикацией проверить отсутствие секретов.
