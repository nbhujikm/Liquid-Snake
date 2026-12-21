# Liquid Snake

Общее ядро клиента YouTube на Kotlin Multiplatform. Ветка `core` определяет поведение для обеих платформ.

| Ветка | Состав |
| --- | --- |
| [core](https://github.com/nbhujikm/Liquid-Snake/tree/core) | [Общая логика](shared/src/commonMain/kotlin/liquidsnake), контракты и проверки |
| [coreapk](https://github.com/nbhujikm/Liquid-Snake/tree/coreapk) | Ядро и Android-приложение |
| [coreios](https://github.com/nbhujikm/Liquid-Snake/tree/coreios) | Ядро и приложение iOS, мост и сборка IPA |

## Документы

| Задача | Что открыть |
|---|---|
| Границы правок, архитектура, команды | [AGENTS.md](AGENTS.md) |
| Выбор проверок и критерии логики | [TESTING.md](TESTING.md) · [ACCEPTANCE.md](ACCEPTANCE.md) |
| Общие требования интерфейса | [Ui_Guidelines.md](Ui_Guidelines.md) |
| Целевое поведение нижней панели, варианты А/Б/В и аудит UI | [LIQUID_SNAKE_NATIVE_UI.md](LIQUID_SNAKE_NATIVE_UI.md) |

ТЗ описывает план реализации. Наличие документа не подтверждает готовность анимаций, сохранения настройки или восстановления ролика.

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

Результат — `shared/build/XCFrameworks/release/LiquidSnakeCore.xcframework`. Это отдельная цель, не сборка приложения.

### Приложение и неподписанный IPA

[SwiftUI и UIKit](ios/app/Screen.swift) используют [AppleHost](ios/bridge/AppleHost.kt) и общий модуль. Проект — [LiquidSnake.xcodeproj](ios/LiquidSnake.xcodeproj). Для локальной упаковки нужны macOS, Xcode с iOS 26 SDK, JDK 21 и Python 3. Для проверки веб-плеера нужен Node.js.

```sh
sh tools/check-core.sh
node --test ios/tests/player.test.cjs
./gradlew :shared:desktopTest
bash ios/package.sh
```

Запускай этот набор для полной проверки и упаковки iOS. Для точечных задач см. TESTING.md. [Скрипт](ios/package.sh) сам собирает arm64 framework, приложение и проверяет неподписанный файл в `build/ios/*.ipa`. Повторная упаковка с тем же именем не перезаписывает файл. Подпись и установка выполняются отдельно.

[GitHub Actions](.github/workflows/ios.yml) запускает сборку при push в `integration/ios-web-player`. Push в `coreios` сам по себе этот workflow не запускает. Перед сборкой интеграционная ветка должна включать актуальную ревизию core и совпадать с ней по проверяемым общим путям.

