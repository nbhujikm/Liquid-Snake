#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
number="${GITHUB_RUN_NUMBER:-1}.${GITHUB_RUN_ATTEMPT:-1}"
out="$PWD/build/ios"
mkdir -p "$out"
stage="$(mktemp -d "$out/package.XXXXXXXX")"
app="$stage/Payload/LiquidSnake.app"
mkdir -p "$stage/Payload"

# CI selects the same Xcode for the device and simulator.
xcodebuild -version
sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
echo "Device SDK $sdk"
[[ -z "${IOS_SDK_MAJOR:-}" || "${sdk%%.*}" == "$IOS_SDK_MAJOR" ]]
plutil -lint ios/LiquidSnake.xcodeproj/project.pbxproj
xcrun swiftc -parse-as-library ios/app/Controls.swift ios/tests/PanelChecks.swift -o "$stage/PanelChecks"
"$stage/PanelChecks"
xcrun swiftc -parse-as-library ios/app/PlaybackHistoryStore.swift ios/tests/PlaybackHistoryChecks.swift -o "$stage/PlaybackHistoryChecks"
"$stage/PlaybackHistoryChecks"
xcrun swiftc -parse-as-library ios/app/Controls.swift ios/app/UILayoutTelemetry.swift ios/tests/UILayoutChecks.swift -o "$stage/UILayoutChecks"
"$stage/UILayoutChecks"
xcrun swiftc -parse-as-library ios/app/PlaybackWire.swift ios/app/HLSIndex.swift ios/app/LocalHLSBridge.swift ios/app/PilotPlayback.swift ios/tests/PilotChecks.swift -o "$stage/PilotChecks"
"$stage/PilotChecks"
xcrun swiftc -parse-as-library ios/app/PlaybackWire.swift ios/tests/legacy/Sabr.swift ios/tests/legacy/LocalHLS.swift ios/tests/SabrChecks.swift -o "$stage/SabrChecks"
"$stage/SabrChecks"
xcrun swiftc -parse-as-library ios/app/GuestPolicy.swift ios/app/AccountRequests.swift ios/tests/GuestChecks.swift -o "$stage/GuestChecks"
"$stage/GuestChecks"
xcrun swiftc -parse-as-library ios/app/RequestSessionContext.swift ios/app/HeadlessPageEvaluator.swift ios/tests/RequestSessionChecks.swift -o "$stage/RequestSessionChecks"
"$stage/RequestSessionChecks"
xcrun swift ios/MakeAppIcon.swift "$PWD/ios/build/Assets.xcassets"
./gradlew :shared:linkReleaseFrameworkIosArm64
xcodebuild -quiet -project ios/LiquidSnake.xcodeproj -target LiquidSnake \
    -configuration Release -sdk iphoneos ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
    SOURCE_REVISION="$(git rev-parse HEAD)" CURRENT_PROJECT_VERSION="$number" CONFIGURATION_BUILD_DIR="$stage/products" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build

export COPYFILE_DISABLE=1
ditto --norsrc --noextattr "$stage/products/LiquidSnake.app" "$app"
plutil -lint "$app/Info.plist"
xcrun lipo "$app/LiquidSnake" -verify_arch arm64
otool -L "$app/LiquidSnake"
if otool -L "$app/LiquidSnake" | grep -q '@rpath/LiquidSnakeCore'; then exit 1; fi
if codesign -d "$app/LiquidSnake" 2>/dev/null; then echo "Unexpected signature"; exit 1; fi
file="$out/LiquidSnake-0.1.0-$number-sdk${sdk%%.*}-$(git rev-parse --short HEAD).ipa"
test ! -e "$file"
(cd "$stage" && /usr/bin/zip -Xqr "$file" Payload)
unzip -tq "$file"
python3 ios/tests/check_ipa.py "$file" "$number"
unzip -qq "$file" -d "$stage/readback"
xcrun swift ios/tests/ReadBundle.swift "$stage/readback/Payload/LiquidSnake.app" "$number"
shasum -a 256 "$file"
