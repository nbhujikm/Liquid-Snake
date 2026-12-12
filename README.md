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

## iOS

Ветка `coreios` настраивает статический XCFramework `LiquidSnakeCore` из модуля `:shared` для устройства arm64 и симуляторов arm64 и x86_64. Для сборки на macOS с Xcode выполни следующую команду.

```sh
./gradlew :shared:assembleLiquidSnakeCoreReleaseXCFramework
```

Результат ожидается в `shared/build/XCFrameworks/release/LiquidSnakeCore.xcframework`. Подключение к приложению потребует хоста, реализующего Storage, NetworkTransport, LifecycleSource и PlayerAdapter. Готового iOS-приложения в этой ветке пока нет.
