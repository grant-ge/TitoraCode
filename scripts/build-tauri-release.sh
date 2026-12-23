#!/bin/bash
# Build and verify only. No installation, notarization submission or upload.
set -euo pipefail
cd "$(dirname "$0")/../code"
mode="${1:---check}"
channel=preview
case "$mode" in
  --check|--local|--prepare-preview|--verify-preview) ;;
  --prepare-stable|--verify-stable) channel=stable ;;
  *) echo "Unknown release mode" >&2; exit 2 ;;
esac
test "$(uname -s)-$(uname -m)" = Darwin-arm64
version="$(node -p "require('./package.json').version")"
node <<'NODE'
const { execFileSync } = require('node:child_process')
const { strict: assert } = require('node:assert')
const version = require('./package.json').version
const lock = require('./package-lock.json')
const conf = require('./src-tauri/tauri.conf.json')
const stable = require('./src-tauri/tauri.stable.conf.json')
const cargo = JSON.parse(execFileSync('cargo', ['metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--no-deps', '--format-version', '1']))
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
assert.ok(version.length <= 32)
for (const value of [conf.version, lock.version, lock.packages[''].version, cargo.packages.find(p => p.name === 'titora-desktop').version]) assert.equal(value, version)
assert.equal(conf.identifier, 'com.titora.code.preview')
assert.equal(stable.identifier, 'com.titora.code')
assert.equal(stable.version ?? version, version)
NODE
name="TitoraCode-$channel-$version-arm64.dmg"
identity="com.titora.code.update.$channel.arm64.$version"
requirement() {
  printf 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "3X5DVPNRS7" and identifier "%s"' "$1"
}
verify_image() {
  test -f "$1" && test ! -L "$1" || return 1
  test "$(stat -f%z "$1")" -le 536870912
  codesign --verify --strict -R="$(requirement "$identity")" "$1"
  hdiutil verify "$1"
}
if [[ "$mode" == --verify-* ]]; then
  image="${2:?Pass the notarized and stapled disk image path}"
  test "$(basename "$image")" = "$name"
  verify_image "$image"
  xcrun stapler validate "$image"
  spctl --assess --type open --context context:primary-signature --verbose "$image"
  shasum -a 256 "$image"
  exit 0
fi
if [[ "$mode" == --prepare-* ]]; then
  : "${APPLE_SIGNING_IDENTITY:?Developer ID Application required}"
  test "$APPLE_SIGNING_IDENTITY" != -
fi
# Intermediate builds must never submit anything to Apple automatically.
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_KEY_PATH APPLE_API_ISSUER
npm run tauri:assets
npx --no-install tsc --noEmit
export TITORA_TEST_MIHOMO="$PWD/dist/tauri-assets/mihomo/mihomo"
npm test
npm run tauri:ui
(
  cd src-tauri
  cargo fmt --check
  cargo clippy --locked --all-targets -- -D warnings
  SHELL=/bin/sh cargo test --locked
)
npm run tauri:check:tunnel
if [ "$mode" = --check ]; then exit 0; fi

mkdir -p release
stage="$(mktemp -d "$PWD/release/.tauri-stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/content"
config=src-tauri/tauri.mihomo.conf.json
product="TitoraCode Preview"
bundle_id=com.titora.code.preview
if [ "$channel" = stable ]; then
  config=src-tauri/tauri.stable.conf.json
  product=TitoraCode
  bundle_id=com.titora.code
fi
APPLE_SIGNING_IDENTITY=- npm run tauri:build -- --config "$config" --bundles app
app="$stage/content/$product.app"
ditto "src-tauri/target/release/bundle/macos/$product.app" "$app"
plist="$app/Contents/Info.plist"
test "$(plutil -extract CFBundleIdentifier raw "$plist")" = "$bundle_id"
test "$(plutil -extract CFBundleShortVersionString raw "$plist")" = "$version"
binary="$app/Contents/MacOS/titora-desktop"
test "$(lipo -archs "$binary")" = arm64
if LC_ALL=C grep -aEq 'TITORA_MOLIO_PREVIEW|TITORA_TAURI_SMOKE|TITORA_TEST_HOLD_LOGIN|TITORA_TEST_LOAD|TITORA_TEST_MODEL_PORT|TITORA_TEST_PASSIVE|TITORA_TEST_PANEL|TITORA_TEST_SAMPLE_ACK|TITORA_TEST_IMMEDIATE|tt_desktop_test_show|tt_desktop_test_click|private-login-fixture|Offline CLI stand-in|TitoraTest:' "$binary"; then
  echo "Debug hooks found in release" >&2; exit 1
fi
engine="$app/Contents/Resources/mihomo/mihomo"
test -x "$engine"
diff -qr dist/tauri-assets/mihomo "$app/Contents/Resources/mihomo"
if [[ "$mode" == --prepare-* ]]; then
  codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" --identifier "$bundle_id.mihomo" "$engine"
  codesign --verify --strict -R="$(requirement "$bundle_id.mihomo")" "$engine"
  if [ "$channel" = stable ]; then
    bash helper/titora-browser/build.sh --embed "$app"
    browser="$app/Contents/Frameworks/Titora Browser.app"
    codesign --verify --deep --strict -R="$(requirement "$bundle_id.browser") and info[CFBundleShortVersionString] = \"$version\"" "$browser"
    bash tests/bench/service-xpc.sh
    bash ../scripts/build-tauri-tunnel.sh --embed "$app"
  fi
  codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" --identifier "$bundle_id" "$app"
  codesign --verify --strict -R="$(requirement "$bundle_id")" "$app"
fi
codesign --verify --deep --strict "$app"
# Signing changes the engine digest. Exercise the actual packaged trust
# decision and process cleanup before creating the disk image.
python3 tests/bench/tauri-preview.py "$app"
if [ "$channel" = stable ]; then
  node tests/bench/titora-browser.mjs "$browser/Contents/MacOS/Titora Browser"
fi
ln -s /Applications "$stage/content/Applications"
if [ "$mode" = --local ]; then name="LOCAL-$name"; fi
image="$stage/$name"
hdiutil create -quiet -fs HFS+ -format UDZO -volname "TitoraCode $channel $version" -srcfolder "$stage/content" "$image"
if [ "$mode" = --local ]; then
  hdiutil verify "$image"
else
  codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" --identifier "$identity" "$image"
  verify_image "$image"
fi
out="$(mktemp -d "$PWD/release/tauri-$channel-$version.XXXXXX")"
mv "$image" "$out/"
mv "$app" "$out/"
shasum -a 256 "$out/$name"
echo "Build saved in $out"
