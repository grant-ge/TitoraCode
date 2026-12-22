#!/bin/bash
# Build only. Invoke the probe explicitly from /Applications on a test Mac.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${APPLE_SIGNING_IDENTITY:?Developer ID Application required}"
app="$PWD/release/Titora Network Check.app"
test ! -e "$app"
label=com.titora.code.smcheck
lib="$app/Contents/Library"
mkdir -p "$lib/LaunchDaemons" "$lib/LaunchServices" "$app/Contents/MacOS"
cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$label</string>
<key>CFBundleName</key><string>Titora Network Check</string>
<key>CFBundleExecutable</key><string>check</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
EOF
sed "s/com.titora.code.network/$label.network/g" helper/tunnel/com.titora.code.network.plist > "$lib/LaunchDaemons/$label.network.plist"
compile() {
  xcrun clang -mmacosx-version-min=13.0 -fobjc-arc -fblocks -DTT_SM_PROBE -Wall -Werror \
    helper/tunnel/src/bridge.m src-tauri/tests/service-probe.m -framework Foundation -framework ServiceManagement -framework Security "$@"
}
object="$(mktemp)"
trap 'rm -f "$object"' EXIT
xcrun clang -mmacosx-version-min=13.0 -fobjc-arc -fblocks -DTT_SM_PROBE -DTT_DAEMON \
  -Wall -Werror -c helper/tunnel/src/bridge.m -o "$object"
MACOSX_DEPLOYMENT_TARGET=13.0 rustc --edition 2021 -O src-tauri/tests/service-probe.rs \
  -C link-arg="$object" -l framework=Foundation -l framework=Security -l objc \
  -o "$lib/LaunchServices/$label.network"
compile -o "$app/Contents/MacOS/check"
codesign --force --timestamp --options runtime --identifier "$label.network" -s "$APPLE_SIGNING_IDENTITY" "$lib/LaunchServices/$label.network"
codesign --force --timestamp --options runtime -s "$APPLE_SIGNING_IDENTITY" "$app"
codesign --verify --deep --strict "$app"
