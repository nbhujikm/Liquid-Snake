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
# Use a clean single-display device. The first preinstalled phone can have two displays.
runtime="$(xcrun simctl list runtimes available -j | python3 -c '
import json,os,sys
prefix="com.apple.CoreSimulator.SimRuntime.iOS-" + os.environ["IOS_SDK_MAJOR"] + "-"
candidates=[r for r in json.load(sys.stdin)["runtimes"] if r["identifier"].startswith(prefix)]
if not candidates: raise SystemExit("No matching iOS simulator runtime")
print(max(candidates,key=lambda r: tuple(map(int,r["version"].split("."))))["identifier"])
')"
device="$(xcrun simctl create "SABR iPhone 17 Pro Max" com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max "$runtime")"
echo "Testing iPhone 17 Pro Max on $runtime ($device)"
cleanup() {
    if [[ -n "$recorder" ]]; then
        kill -INT "$recorder" 2>/dev/null || true
        wait "$recorder" || echo "Simulator recording failed" >&2
    fi
    if [[ -d "$RUNNER_TEMP/Panel.xcresult" ]]; then
        xcrun xcresulttool export attachments --path "$RUNNER_TEMP/Panel.xcresult" \
            --output-path "$RUNNER_TEMP/Attachments" || echo "Could not export XCTest attachments" >&2
    fi
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device" || true
}
recorder=""
trap cleanup EXIT
# Capture the moving junction as well as the settled XCTest attachments.
xcrun simctl bootstatus "$device" -b
xcrun simctl io "$device" recordVideo --codec=h264 "$RUNNER_TEMP/Panel.mp4" &
recorder=$!
xcodebuild test -project LiquidSnake.xcodeproj -scheme Panel -configuration Release \
    -sdk iphonesimulator -destination "platform=iOS Simulator,id=$device" \
    -parallel-testing-enabled NO -resultBundlePath "$RUNNER_TEMP/Panel.xcresult" \
    ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES
