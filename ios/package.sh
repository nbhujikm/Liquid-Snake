#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
number="${GITHUB_RUN_NUMBER:-1}.${GITHUB_RUN_ATTEMPT:-1}"
out="$PWD/build/ios"
mkdir -p "$out"
stage="$(mktemp -d "$out/package.XXXXXXXX")"
app="$stage/Payload/LiquidSnake.app"
mkdir -p "$stage/Payload"

# Select the newest installed stable Xcode for the requested major version.
# Some runner images also alias release candidates as Xcode_<version>.app.
if [[ -n "${IOS_SDK_MAJOR:-}" ]]; then
    DEVELOPER_DIR="$(python3 - "$IOS_SDK_MAJOR" <<'PY'
import pathlib, re, sys
apps = []
for app in pathlib.Path("/Applications").glob("Xcode*.app"):
    match = re.fullmatch(r"Xcode_([0-9.]+)\.app", app.name)
    if not match or not re.fullmatch(r"Xcode_[0-9.]+\.app", app.resolve().name):
        continue
    version = tuple(map(int, match[1].split(".")))
    if version[0] == int(sys.argv[1]):
        apps.append((version, app))
if not apps:
    sys.exit("Requested stable Xcode is missing")
print(max(apps)[1] / "Contents/Developer")
PY
)"
    export DEVELOPER_DIR
fi
xcodebuild -version
sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
echo "Device SDK $sdk"
[[ -z "${IOS_SDK_MAJOR:-}" || "${sdk%%.*}" == "$IOS_SDK_MAJOR" ]]
plutil -lint ios/LiquidSnake.xcodeproj/project.pbxproj
xcrun swiftc -parse-as-library ios/app/Controls.swift ios/tests/PanelChecks.swift -o "$stage/PanelChecks"
"$stage/PanelChecks"
xcrun swiftc -parse-as-library ios/app/GuestPolicy.swift ios/tests/GuestChecks.swift -o "$stage/GuestChecks"
"$stage/GuestChecks"
xcrun swift ios/MakeAppIcon.swift "$PWD/ios/build/Assets.xcassets"
./gradlew :shared:linkReleaseFrameworkIosArm64
xcodebuild -quiet -project ios/LiquidSnake.xcodeproj -target LiquidSnake \
    -configuration Release -sdk iphoneos ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
    CURRENT_PROJECT_VERSION="$number" CONFIGURATION_BUILD_DIR="$stage/products" \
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
