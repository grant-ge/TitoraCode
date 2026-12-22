#!/bin/bash
# Build only. Installation and notarization are separate release operations.
set -euo pipefail
cd "$(dirname "$0")/../code"
label=com.titora.code.network
project=helper/tunnel
plist="$project/$label.plist"
plutil -lint "$plist"
test "$(plutil -extract Label raw "$plist")" = "$label"
test "$(plutil -extract BundleProgram raw "$plist")" = "Contents/Library/LaunchServices/$label"
export MACOSX_DEPLOYMENT_TARGET=13.0
unset TT_SIGNED_ENGINE_SHA256 TT_SERVICE_BUILD
case "${1:-}" in
  --check) ;;
  --embed)
    : "${APPLE_SIGNING_IDENTITY:?Developer ID Application required}"
    test "$APPLE_SIGNING_IDENTITY" != -
    app="$2"
    test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = com.titora.code
    engine="$app/Contents/Resources/mihomo/mihomo"
    test -x "$engine" && test ! -L "$engine" || exit 1
    TT_SIGNED_ENGINE_SHA256="$(shasum -a 256 "$engine" | cut -d ' ' -f1)"
    TT_SERVICE_BUILD="$(node -p "require('./package.json').version")"
    test "$TT_SERVICE_BUILD" = "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
    export TT_SERVICE_BUILD TT_SIGNED_ENGINE_SHA256
    ;;
  *) echo 'Expected --check or --embed <app>' >&2; exit 2 ;;
esac
cargo build --release --locked --manifest-path "$project/Cargo.toml" --features service
bin="$project/target/release/titora-tunnel"
test "$(lipo -archs "$bin")" = arm64
if [ "$1" = --check ]; then exit 0; fi
lib="$app/Contents/Library"
helper="$lib/LaunchServices/$label"
mkdir -p "$lib/LaunchServices" "$lib/LaunchDaemons"
install -m 644 "$plist" "$lib/LaunchDaemons/$label.plist"
install -m 755 "$bin" "$helper"
codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" --identifier "$label" "$helper"
codesign --verify --strict -R="anchor apple generic and certificate leaf[subject.OU] = \"3X5DVPNRS7\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier \"$label\"" "$helper"
LC_ALL=C grep -aqF "$TT_SIGNED_ENGINE_SHA256" "$helper"
