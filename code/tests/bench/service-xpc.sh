#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${APPLE_SIGNING_IDENTITY:?Developer ID Application required}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$(cd "$stage" && pwd -P)/Check.app"
mkdir -p "$app/Contents/MacOS"
bin="$app/Contents/MacOS/check"
xcrun clang -mmacosx-version-min=13.0 -fobjc-arc -fblocks -Wall -Werror \
  src-tauri/tests/service-xpc.m -framework Security -framework ServiceManagement -framework Foundation -o "$bin"
for id in com.titora.code.xpctest com.titora.code.invalid; do
  file="$app/Contents/Info.plist"
  plutil -create xml1 "$file"
  plutil -insert CFBundleIdentifier -string "$id" "$file"
  plutil -insert CFBundleExecutable -string check "$file"
  plutil -insert CFBundlePackageType -string APPL "$file"
  codesign --force --timestamp=none --options runtime --sign "$APPLE_SIGNING_IDENTITY" "$app"
  if [ "$id" = com.titora.code.invalid ]; then
    "$bin" reject
    echo 'PASS rejected other signed identifier'
  else
    "$bin"
  fi
done
