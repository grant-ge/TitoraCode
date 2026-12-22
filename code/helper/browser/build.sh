#!/bin/bash
# Build the browser independently. Only --embed signs for distribution.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == "Darwin arm64" ]]
src="$PWD/helper/browser"
export TITORA_CODE_ROOT="$PWD"
unset TITORA_CEF_DEST
if [[ $# -ne 0 ]]; then
  [[ $# -eq 2 && $1 == --embed && $2 == /* ]]
  [[ $(plutil -extract CFBundleIdentifier raw "$2/Contents/Info.plist") == com.titora.code ]]
  : "${APPLE_SIGNING_IDENTITY:?Developer ID Application required}"
  [[ "$APPLE_SIGNING_IDENTITY" != - ]]
  export TITORA_CEF_DEST="$2/Contents/Frameworks"
fi
mkdir -p release/cef
cd release/cef
sdk_name='cef_binary_158.0.7%2Bg8900448%2Bchromium-158.0.8127.108_macosarm64_minimal.tar.bz2'
digest=45a375d112040bd5b1aa38df1dedb6152b5bc44fd5cf5ee5fca85a3050aa7647
archive="$PWD/$digest.tar.bz2"
stage="$(mktemp -d "$PWD/build.XXXXXX")"
trap '/usr/bin/python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1])" "$stage"' EXIT
if ! echo "$digest  $archive" | shasum -a 256 -c - >/dev/null 2>&1; then
  curl -fsSL --max-time 300 --retry 2 "https://cef-builds.spotifycdn.com/$sdk_name" -o "$stage/sdk.part"
  echo "$digest  $stage/sdk.part" | shasum -a 256 -c -
  mv "$stage/sdk.part" "$archive"
fi
# A new SDK gets a new CMake cache. Only the verified archive is shared
# with release builds, never development binaries or unpacked headers.
if [[ -n ${TITORA_CEF_DEST:-} ]]; then
  cd "$stage"
else
  mkdir -p "$digest"
  cd "$digest"
fi
if [[ ! -d sdk ]]; then
  mkdir "$stage/extract"
  tar -xjf "$archive" -C "$stage/extract" --strip-components=1
  mv "$stage/extract" sdk
fi
cmake -G Ninja -S sdk -B build -DCMAKE_BUILD_TYPE=Release -DPROJECT_ARCH=arm64 -DUSE_SANDBOX=ON
cmake --build build --target libcef_dll_wrapper -j 4
for target in helper browser; do
  clang++ -std=c++20 -fno-exceptions -fno-rtti -fobjc-arc -DNDEBUG -DCEF_USE_SANDBOX \
    -mmacosx-version-min=13.0 -Wall -Werror -O2 -Isdk "$src/$target.mm" \
    build/libcef_dll_wrapper/libcef_dll_wrapper.a -framework Cocoa -framework IOSurface -o "$target"
done
/usr/bin/python3 "$src/bundle.py"
