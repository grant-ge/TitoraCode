#!/bin/bash
# Build only. Installation and notarization are separate release operations.
set -euo pipefail
cd "$(dirname "$0")/../code"
label=com.titora.code.tunnel
project=helper/tunnel
plist="$project/$label.plist"
plutil -lint "$plist"
cargo build --release --locked --manifest-path "$project/Cargo.toml" --features service
if [ "${1:-}" = --check ]; then
  file "$project/target/release/titora-tunnel"
  exit 0
fi
: "${APPLE_SIGNING_IDENTITY:?Developer ID Application certificate required}"
: "${TITORA_INSTALLER_IDENTITY:?Developer ID Installer certificate required}"
test "$(uname -m)" = arm64
test "$APPLE_SIGNING_IDENTITY" != -
test "$TITORA_INSTALLER_IDENTITY" != -
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
payload="$stage/root"
tools="$payload/Library/PrivilegedHelperTools"
mkdir -p "$payload/Applications" "$tools" "$payload/Library/LaunchDaemons" "$stage/scripts" release
npm run tauri:assets
# Do not sign or notarize intermediate app bundles with production credentials.
APPLE_SIGNING_IDENTITY=- npm run tauri:build -- --config src-tauri/tauri.stable.conf.json --bundles app
app="$payload/Applications/TitoraCode.app"
ditto "src-tauri/target/release/bundle/macos/TitoraCode.app" "$app"
engine="$app/Contents/Resources/mihomo/mihomo"
install -m 755 "$project/target/release/titora-tunnel" "$tools/$label"
install -m 644 "$plist" "$payload/Library/LaunchDaemons/$label.plist"
install -m 755 "$project/postinstall" "$stage/scripts/postinstall"
sign_component() {
  codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" --identifier "$1" "$2"
  codesign --verify --strict -R="anchor apple generic and certificate leaf[subject.OU] = \"3X5DVPNRS7\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier \"$1\"" "$2"
}
sign_component "$label.mihomo" "$engine"
install -m 755 "$engine" "$tools/$label.mihomo"
sign_component "$label" "$tools/$label"
sign_component com.titora.code "$app"
codesign --verify --deep --strict "$app"
version="$(node -p "require('./package.json').version")"
pkg="release/TitoraCode-TUN-$version-arm64.pkg"
# Never relocate to another copy of TitoraCode.
pkgbuild --analyze --root "$payload" "$stage/bundles.plist"
/usr/libexec/PlistBuddy -c 'Set :0:BundleIsRelocatable false' "$stage/bundles.plist"
pkgbuild --root "$payload" --component-plist "$stage/bundles.plist" --ownership recommended \
  --scripts "$stage/scripts" --identifier "$label.installer" --version "$version" \
  --install-location / --sign "$TITORA_INSTALLER_IDENTITY" "$pkg"
pkgutil --check-signature "$pkg"
