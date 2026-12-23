#!/bin/bash
# Build the same locked sources for the local app and signed nested app.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == "Darwin arm64" ]] || { echo "This preview requires macOS arm64." >&2; exit 1; }
src="$PWD/helper/titora-browser/moli"
out="$PWD/release/titora-browser"
version=$(node -p "require('./package.json').version")
identifier=com.titora.code.browser.preview
destination="$out"
sign=(--sign -)
if [[ $# -ne 0 ]]; then
  [[ $# -eq 2 && "$1" == --embed && "$2" == /* ]]
  [[ $(plutil -extract CFBundleIdentifier raw "$2/Contents/Info.plist") == com.titora.code ]]
  [[ $(plutil -extract CFBundleShortVersionString raw "$2/Contents/Info.plist") == "$version" ]]
  : "${APPLE_SIGNING_IDENTITY:?Developer ID Application required}"
  [[ "$APPLE_SIGNING_IDENTITY" != - ]]
  identifier=com.titora.code.browser
  destination="$2/Contents/Frameworks"
  [[ ! -e "$destination/Titora Browser.app" ]]
  sign=(--timestamp --sign "$APPLE_SIGNING_IDENTITY")
fi
mkdir -p "$out" "$destination"
if ! command -v cmake >/dev/null || ! command -v ninja >/dev/null; then
  export PATH="$out/tools/bin:$PATH"
  if [[ ! -x "$out/tools/bin/cmake" || ! -x "$out/tools/bin/ninja" ]]; then
    command -v uv >/dev/null || { echo "Install CMake and Ninja or uv." >&2; exit 1; }
    uv venv "$out/tools"
    uv pip install --python "$out/tools/bin/python" cmake==3.31.10 ninja==1.13.2
  fi
fi
export CARGO_TARGET_DIR="$out/target"
export CARGO_HOME="$out/cargo"
export RUSTUP_HOME="$out/rustup"
(
  cd "$src"
  toolchain=$(cat rust-toolchain)
  if [[ ! -x "$RUSTUP_HOME/toolchains/$toolchain-aarch64-apple-darwin/bin/cargo" ]]; then
    rustup toolchain install "$toolchain" --profile minimal --no-self-update
  fi
  cargo build --locked --release -p molio -j "${TITORA_BROWSER_JOBS:-4}"
)
app="$destination/Titora Browser.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources/licenses"
cp resources/icon.icns "$contents/Resources/Titora.icns"
cp "$src"/LICENSE-* "$src/license-metadata.json" "$src"/licenses/*.txt "$contents/Resources/licenses/"
cp -R helper/titora-browser/notices/. "$contents/Resources/licenses/"
mkdir -p "$contents/Resources/licenses/devtools"
cp "$src"/client/molio/vendor/devtools/{LICENSE,NOTICE} "$contents/Resources/licenses/devtools/"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$identifier</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>CFBundleName</key><string>Titora Browser</string>
  <key>CFBundleDisplayName</key><string>Titora Browser</string>
  <key>CFBundleExecutable</key><string>Titora Browser</string>
  <key>CFBundleIconFile</key><string>Titora.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
plutil -lint "$contents/Info.plist"
install -m 755 "$CARGO_TARGET_DIR/release/molio" "$contents/MacOS/Titora Browser"
codesign --force --options runtime --entitlements helper/titora-browser/browser.entitlements "${sign[@]}" "$app"
codesign --verify --strict "$app"
echo "$app"
