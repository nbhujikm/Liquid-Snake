#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
./gradlew :shared:linkReleaseFrameworkIosArm64
framework="$PWD/shared/build/bin/iosArm64/releaseFramework"
out="$PWD/build/ios"
app="$out/Payload/LiquidSnake.app"
mkdir -p "$app"
test -f "$framework/LiquidSnakeCore.framework/LiquidSnakeCore"
cp ios/app/Player.html "$app/"
number="${GITHUB_RUN_NUMBER:-1}.${GITHUB_RUN_ATTEMPT:-1}"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.nbhujikm.liquidsnake</string>
<key>CFBundleExecutable</key><string>LiquidSnake</string>
<key>CFBundleDisplayName</key><string>Liquid Snake</string>
<key>CFBundleName</key><string>LiquidSnake</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleVersion</key><string>$number</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array>
<key>UIDeviceFamily</key><array><integer>1</integer></array>
<key>LSRequiresIPhoneOS</key><true/>
<key>MinimumOSVersion</key><string>15.0</string>
<key>UILaunchScreen</key><dict/>
<key>UISupportedInterfaceOrientations</key><array><string>UIInterfaceOrientationPortrait</string></array>
</dict></plist>
PLIST
plutil -lint "$app/Info.plist"
xcrun --sdk iphoneos swiftc -parse-as-library -swift-version 5 -O -target arm64-apple-ios15.0   -sdk "$(xcrun --sdk iphoneos --show-sdk-path)" -F "$framework" -framework LiquidSnakeCore   -framework UIKit -framework WebKit -framework Foundation -lsqlite3 -lz -lc++   ios/app/*.swift -o "$app/LiquidSnake"
xcrun lipo -verify_arch arm64 "$app/LiquidSnake"
otool -L "$app/LiquidSnake"
if otool -L "$app/LiquidSnake" | grep -q '@rpath/LiquidSnakeCore'; then exit 1; fi
cd "$out"
file="LiquidSnake-0.1.0-$number-$(git rev-parse --short HEAD).ipa"
zip -qr "$file" Payload
unzip -tq "$file"
shasum -a 256 "$file"
