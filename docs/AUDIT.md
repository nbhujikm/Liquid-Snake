# Liquid Snake · аудит SABR

| Назначение | Ревизия |
|---|---|
| Точка возврата | `d8e30eb8cd473ce0bad15a4baf1b54393fec7696` |
| Ядро | `e95de29873c3ce09188df27d02afaa46464e9962` |
| Пилот, только чтение | `9e77f0734a764caf8bb27fb602e958eb68974eee` |
| Основной iOS | `5718679c0b0a3e18b916cfb0c60fdbb5afeab0e3` |
| Общий предок SABR и coreios до синхронизации | `3d884dfb36ea01880c039176a25f2406a631b7c5` |
| Кандидат shared | `61df8296ad72173660ce032ed05f2ea77d5973de` |

Рабочее дерево experiment/ios-sabr было чистым. В другом дереве coreios оставлен локальный IOS_NATIVE_UI_AUDIT.md. До начала в SABR отсутствовал только §10 AGENTS.md. После слияния `ebeef69` штатная проверка прошла. После экспериментальных изменений она обнаруживает ожидаемую дельту в shared. Есть отдельный [контроль кандидата](../tools/check-sabr.sh). Штатный workflow сохранён.

## Карта операций

До изменений Delegate с HTTPS и представление находились в Screen.swift. NativeMovie отправлял строки прямо в Presentation. SUPERVISOR вёл отдельный оперативный список.

```text
SceneDelegate → Delegate → AppleHost → Application.create → SUPERVISOR → connect → init
MainUI / PlayerUI → AppleScreen → Ui.activate → CONTROL → исполнитель
SEARCH / FEED → NET → YouTubeSource → NetworkTransport → AppleServices
MEDIA → NativePlayerAdapter → NativeMovie → AppleHost → PilotStreams → NetworkTransport
AppleStreams → NativeMovie → AVPlayer → PlayerFrame → MEDIA
NET.Account → AppleAccountServices → GoogleAccount → OAuth / channels.list
Модули и адаптеры → SUPERVISOR → Ui.traces → AppleLogDisplay → LogSheet
LogSheet → Ui.activate → CONTROL → SUPERVISOR → TraceArchive → системное меню
```

| Инициатор и вход | Владелец и результат | Отмена и освобождение |
|---|---|---|
| Сцена и видимость | [AppHost.swift](../ios/app/AppHost.swift) Delegate.connect создаёт связку один раз. [Application.kt](../shared/src/commonMain/kotlin/liquidsnake/Application.kt) регистрирует блоки. Runtime.kt запускает UI последним | При повторном соединении меняется окно. AppleHost.close отменяет получение потоков. SUPERVISOR снимает подписки, вызывает disconnect и dispose в обратном порядке |
| Пользователь, опубликованный AppleItem | [AppleHost.kt](../ios/bridge/AppleHost.kt) сохраняет Command. [Control.kt](../shared/src/commonMain/kotlin/liquidsnake/Control.kt) activate 258 проверяет актуальность до и после подготовки. Завершение проверяется по снимку владельца | Отзыв предложения и смена scope исключают повтор старого действия. История принадлежит CONTROL |
| QUERY, вкладка, курсор | SEARCH подтверждает запрос, [Feed.kt](../shared/src/commonMain/kotlin/liquidsnake/Feed.kt) load 311 владеет коллекцией. NET проверяет сессию и нормализует ответ | Замена операции отменяет предыдущую. Проверяются ревизия и владелец. Временные коллекции освобождаются при снятии удержания |
| PLAY, ID и occurrence | [Media.kt](../shared/src/commonMain/kotlin/liquidsnake/Media.kt) start создаёт поколение, [NativePlayerAdapter.kt](../ios/bridge/NativePlayerAdapter.kt) load ждёт подтверждения. NativeMovie.refresh проверяет токен и готовность слоя. MEDIA сверяет кадр до confirm | stop отзывает токен. NativeMovie.clear снимает наблюдателей, отменяет получение потоков, подготовку дорожек и seek. restore сохраняет sessionId с новым поколением |
| Поверхность UIView | [Screen.swift](../ios/app/Screen.swift) MovieSlot 198, PlayerUI 1039, MainUI 1109. Геометрия и жесты локальны | Исчезновение экрана отсоединяет поверхность. При показе отсутствует вызов PLAY |
| Настройки и хранение | SETTINGS направляет изменение владельцу. Значение детализации публикует SUPERVISOR. PersistentStorage разделяет ключи блоков | Уход из настроек отзывает команды. Сохранение детализации между запусками пока не реализовано |
| Аккаунт | [Account.kt](../shared/src/commonMain/kotlin/liquidsnake/Account.kt) входит в NET. Вход, смена и выход доступны в SETTINGS. [GoogleAccount.swift](../ios/app/GoogleAccount.swift) проверяет state и PKCE. Подтверждение требует ответа channels.list | Своё поколение сессии, без кэша профиля. Отмена сохраняет предыдущую сессию. Выход удаляет локальный refresh token. При закрытии отзываются запросы |
| Диагностика | [Protocol.kt](../shared/src/commonMain/kotlin/liquidsnake/Protocol.kt) связывает операции через Dispatch. [DiagnosticJournal.kt](../shared/src/commonMain/kotlin/liquidsnake/DiagnosticJournal.kt) формирует снимок. Экспорт и очистка проходят CONTROL | Фоновая запись и ротация. Обычная отмена не вызывает alert. ZIP создаётся по действию пользователя |

## Дефекты

Строки до правок относятся к `d8e30eb`.

| Символ и проверка | Причина и влияние | Исправление и доказательство |
|---|---|---|
| Screen.swift 86–134 Delegate.fetch, AppleHost.kt 124–141 requestSession. Сопоставить локальный запрет, исключение, неверный UTF-8 и HTTP 503 | Заглушки 400/503 и пустая строка смешивали четыре исхода, нарушая §7 и §10 | `2ad7c3a` и `3c6d398`. AppHost.swift 145 и AppleHost.kt 255–279 разделяют ответы. Тест transportAndPolicyErrorsCannotBecomeHttpResponses активирует QUERY и сверяет ID с архивом |
| LocalHLS.swift 119–196 MediaResponse.failure, StreamHTTP.didReceive. Ответ 403 с Content-Length 0 | Отмена на заголовках не измеряет тело. Надпись «0 байт» допускала ошибочный вывод | `2ad7c3a`. UNREAD, bytesRead отсутствует, заявленная длина отдельно. [SabrChecks.swift](../ios/tests/SabrChecks.swift) проверяет срок, код и отсутствие чтения |
| Screen.swift 25, 240–252, 305–310, 1554–1559. Повторить событие или передать более 20 сообщений | Список экрана отбрасывал повторы и обрезал ошибку. SUPERVISOR не получал историю плеера | `f533c27` и `a14f7a9`. Убраны callback в экран и локальный список. [DiagnosticsTest.kt](../shared/src/desktopTest/kotlin/liquidsnake/DiagnosticsTest.kt) проверяет 145 записей, разные отказы, чтение и ротацию. Окно требует iOS |
| Screen.swift 8–158. Найти AppleServices, cookies и запуск хоста в файле представления | Смешение платформенной композиции и экрана затрудняло проверку границ | `2ad7c3a` и `a14f7a9`. Композиция в AppHost.swift. У MainUI нет прямого доступа к AVPlayer |

## Риски

- Delegate создаёт один NativeMovie. Старый HTML-плеер удалён. NativePlayerAdapter служит адаптером. DualSourcePlayer в AppleHost не подключён. Проверка native-player контролирует изоляцию нативного плеера.
- В исходном коде один вызов ShortsPanel. Дублирование на устройстве не воспроизведено. [Controls.swift](../ios/app/Controls.swift) PanelDriver 502–539 сверяет идентичность CADisplayLink. Экземпляр теперь хранится в Screen. Формулы PanelMotion, варианты А/Б/В, скорость и Reduce Motion не менялись.
- Исторический HTTP 403 №7 относится к первому POST SABR после получения страницы. Из ответа нельзя вывести необходимость входа Google. В 320676c старый механизм исключён из iOS. Доступ к удалённому HLS не проверяет прежний POST.
- Перед переносом в coreios сверить `fa7ac37`, `f405f6b` и `5718679` с изменениями поверхности, встроенных контролов и PiP. Перенос до приёмки не выполнялся.

## Пилот Android

Исходник [AndroidApp-Pilot](https://github.com/nbhujikm/Liquid-Snake/tree/9e77f0734a764caf8bb27fb602e958eb68974eee/AndroidApp-Pilot) извлекается в каталог сборки. app/libs, vendor, POM, архив исходников и текст лицензии проверены по дереву. README указывает NewPipeExtractor 0.27.2, GPL-3.0-or-later, Media3 1.5.1 и Google Play Services Auth 21.3.0. В iOS не добавлялись JAR/AAR и исходники библиотеки.

| Android | Владелец и путь iOS | Покрытие |
|---|---|---|
| Main.java, Api.java | NET, GoogleAccount, отдельный Keychain | Команды проверены на ПК. Профиль требует устройства |
| Streams.java | Публичные адреса пилота читает [PilotProbe.java](../tools/PilotProbe.java) на ПК. [PilotStreams.kt](../ios/bridge/PilotStreams.kt) реализует получение открытых форматов на устройстве через NetworkTransport | Проверены удалённые плейлисты и выбор резервной пары для Watch и Shorts на ПК |
| Playback.java | MEDIA, NativePlayerAdapter, NativeMovie, один AVPlayer | [PilotPlayback.swift](../ios/app/PilotPlayback.swift) готовит удалённый HLS, MP4 или единую композицию из AVC и AAC. Декодирование на iPhone ещё не проверено |
| NativePanel.java, VideoTime.java | PlayerUI и команды MEDIA | TimeTest прошёл с -ea. Скорость, выбор качества, режим аудио, закладки пилота и ссылка с временем пока не перенесены |
| Фильтр Shorts | FEED и CONTROL | Оставлены собственные вкладка, выбор и возврат. Фильтр пилота не переносился |

Запись в аккаунт, импорт файлов, кэш и расширение PiP и фона не выполнялись. Проверки звука, поворота, системных действий и переходов приведены в [плане приёмки](SABR.md).
