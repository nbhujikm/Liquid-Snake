# Liquid Snake

Общее ядро клиента YouTube на Kotlin Multiplatform. Ветка `core` определяет поведение для обеих платформ.

| Ветка | Состав |
| --- | --- |
| [core](https://github.com/nbhujikm/Liquid-Snake/tree/core) | [Общая логика](shared/src/commonMain/kotlin/liquidsnake), контракты и проверки |
| [coreapk](https://github.com/nbhujikm/Liquid-Snake/tree/coreapk) | Ядро и Android-приложение |
| [coreios](https://github.com/nbhujikm/Liquid-Snake/tree/coreios) | Ядро и подготовка интеграции iOS |

[Архитектура и правила разработки](AGENTS.md) · [Сценарии проверки](ACCEPTANCE.md)

## Проверка логики

Для JVM достаточно JDK 17 или 21. Команды запускаются из корня репозитория.

```sh
./gradlew :shared:desktopTest --tests 'liquidsnake.CoreContractsTest'
LIQUID_SNAKE_LIVE_NET=1 ./gradlew :shared:desktopTest
```

Для компиляции общего модуля под Android с SDK 35 выполни `./gradlew -PwithAndroid=true :shared:compileDebugKotlinAndroid`. Для целей Apple требуются macOS и Xcode.

## Перед работой над платформой

В `coreapk` и `coreios` обязательна сверка с исходниками актуального ядра по §1 AGENTS.md. Сверку ревизии и общих файлов выполняй до изменения и перед публикацией.

```sh
sh tools/check-core.sh
```

## Android

Ветка `coreapk` подключает `androidApp`. Хост предоставляет Android WebView с YouTube Player, HTTPS, хранилище и жизненный цикл приложения. Общая логика подключена как Gradle-модуль `:shared`.

Для сборки нужны JDK 17 или 21, Android SDK Platform 35 и Build Tools 35.0.0. Выполни `./gradlew :androidApp:assembleDebug`. Минимальная версия Android — API 24. Для воспроизведения требуется поддерживаемая версия Android System WebView.

Компиляция и упаковка не подтверждают реальное воспроизведение и поведение интерфейса.
