#!/bin/bash
# Run in an isolated copy so simulator settings cannot reach device packaging.
set -euo pipefail
cd "$(dirname "$0")/../.."
xcodebuild -version
sdk="$(xcrun --sdk iphonesimulator --show-sdk-version)"
echo "Simulator SDK $sdk"
[[ "${sdk%%.*}" == "$IOS_SDK_MAJOR" ]]
work="$(mktemp -d)"
cp -R ios/app ios/LiquidSnake.xcodeproj ios/tests/ShortsPanelUITests.swift ios/tests/SimulatorResponses.swift "$work/"
xcrun swift ios/MakeAppIcon.swift "$work/build/Assets.xcassets"
case "$(uname -m)" in
    arm64) target=iosSimulatorArm64 ;;
    x86_64) target=iosX64 ;;
esac
task="$(echo "$target" | sed 's/^i/I/')"
repo="$PWD"
export FRAMEWORK_DIR="$PWD/shared/build/bin/$target/debugFramework"
cd "$work"
if ! ruby -rxcodeproj -e 'exit'; then
    gem install --user-install --no-document xcodeproj -v 1.27.0
fi
ruby -rxcodeproj <<'RUBY'
project = Xcodeproj::Project.open('LiquidSnake.xcodeproj')
app = project.targets.first
app.add_file_references([project.main_group.new_file('SimulatorResponses.swift')])
app.build_configurations.each do |c|
  c.build_settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = '$(inherited) SABR_UI_TEST'
  c.build_settings['SUPPORTED_PLATFORMS'] = 'iphonesimulator'
  c.build_settings['FRAMEWORK_SEARCH_PATHS'] = [ENV.fetch('FRAMEWORK_DIR')]
end
ui = project.new_target(:ui_test_bundle, 'PanelUITests', :ios, '16.0')
ui.add_dependency(app)
project.root_object.attributes ||= {}
project.root_object.attributes['TargetAttributes'] = {ui.uuid => {'TestTargetID' => app.uuid}}
ui.add_file_references([project.main_group.new_file('ShortsPanelUITests.swift')])
ui.build_configurations.each do |c|
  c.build_settings.merge!('GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0',
    'PRODUCT_NAME' => 'PanelUITests', 'TARGETED_DEVICE_FAMILY' => '1',
    'PRODUCT_BUNDLE_IDENTIFIER' => 'com.nbhujikm.liquidsnake.paneltests', 'TEST_TARGET_NAME' => app.name)
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, ui)
scheme.test_action.build_configuration = 'Release'
scheme.save_as(project.path, 'Panel', true)
RUBY
(cd "$repo" && ./gradlew ":shared:linkDebugFramework$task")
device="$(xcrun simctl list devices available -j | python3 -c '
import json,sys
devices=json.load(sys.stdin)["devices"]
for runtime in sorted(devices,reverse=True):
    if ".iOS-" not in runtime: continue
    phones=[d for d in devices[runtime] if d["name"].startswith("iPhone")]
    if phones:
        print(next((d for d in phones if d["name"]=="iPhone 17 Pro Max"),phones[0])["udid"])
        break
else: raise SystemExit("No iPhone simulator")
')"
# Capture the moving junction as well as the settled XCTest attachments.
xcrun simctl bootstatus "$device" -b
xcrun simctl io "$device" recordVideo --codec=h264 "$RUNNER_TEMP/Panel.mp4" &
recorder=$!
trap 'kill -INT "$recorder" 2>/dev/null || true; wait "$recorder" || true' EXIT
xcodebuild test -project LiquidSnake.xcodeproj -scheme Panel -configuration Release \
    -sdk iphonesimulator -destination "platform=iOS Simulator,id=$device" \
    -parallel-testing-enabled NO -resultBundlePath "$RUNNER_TEMP/Panel.xcresult" \
    ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES
