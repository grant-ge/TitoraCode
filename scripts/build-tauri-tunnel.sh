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
mkdir -p "$tools" "$payload/Library/LaunchDaemons" "$stage/scripts" release
npm run tauri:assets
engine="$tools/$label.mihomo"
install -m 755 dist/tauri-assets/mihomo/mihomo "$engine"
install -m 755 "$project/target/release/titora-tunnel" "$tools/$label"
install -m 644 "$plist" "$payload/Library/LaunchDaemons/$label.plist"
install -m 755 "$project/postinstall" "$stage/scripts/postinstall"
sign_component() {
  codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" --identifier "$1" "$2"
  codesign --verify --strict -R="anchor apple generic and certificate leaf[subject.OU] = \"3X5DVPNRS7\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier \"$1\"" "$2"
}
sign_component "$label.mihomo" "$engine"
sign_component "$label" "$tools/$label"
version="$(node -p "require('./package.json').version")"
pkg="release/TitoraCode-Network-$version-arm64.pkg"
pkgbuild --root "$payload" --ownership recommended \
  --scripts "$stage/scripts" --identifier "$label.installer" --version "$version" \
  --install-location / --sign "$TITORA_INSTALLER_IDENTITY" "$pkg"
pkgutil --check-signature "$pkg"
# A separate, fixed-path removal package never accepts an IPC request to delete files.
mkdir "$stage/remove"
install -m 755 "$project/uninstall" "$stage/remove/postinstall"
remove="release/TitoraCode-Remove-Network-$version-arm64.pkg"
pkgbuild --nopayload --scripts "$stage/remove" --identifier "$label.remove" --version "$version" \
  --install-location / --sign "$TITORA_INSTALLER_IDENTITY" "$remove"
pkgutil --check-signature "$remove"
