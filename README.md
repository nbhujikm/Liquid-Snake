# Liquid Snake

Экспериментальный клиент YouTube с общей логикой Kotlin Multiplatform и нативным интерфейсом Android на Jetpack Compose. Доступность анонимных лент, видео и плейлистов зависит от YouTube.

- `shared/src/commonMain` — CONTROL, FEED, MEDIA, NET, SEARCH, SETTINGS, SUPERVISOR и инфраструктура.
- `androidApp` — интерфейс, HTTPS, плеер YouTube в Android WebView, настройки и жизненный цикл процесса.
- [AGENTS.md](AGENTS.md) — архитектура и методика проверки.
- [MIGRATION.md](MIGRATION.md) и [ACCEPTANCE.md](ACCEPTANCE.md) — требования переноса и результаты приёмки.

Ветка `coreapk` содержит Android-перенос. Веб-эталон зафиксирован в `core` на коммите `00e2aedf6ea6d39d9742961cb0fa33fe5021deb1`. Общий модуль объявляет цели iOS. Сборка и приёмка iOS не выполнялись.

## Сборка и запуск

Нужны JDK 17 или 21, Android SDK Platform 35 и Build Tools 35.0.0. Android-приложение рассчитано на API 24 и выше с актуальным Android System WebView.

```sh
./gradlew :androidApp:assembleDebug
adb install -r androidApp/build/outputs/apk/debug/androidApp-debug.apk
adb shell am start -n liquidsnake.android/.MainActivity
```

Контрактные проверки запускаются через `./gradlew :shared:desktopTest`. Чтобы заново проверить текущую выдачу YouTube, установи `LIQUID_SNAKE_LIVE_NET=1` и запусти `./gradlew :shared:desktopTest --tests '*LiveProviderTest' --rerun`. Результаты Android-приёмки приведены в отчёте.
