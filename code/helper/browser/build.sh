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
mkdir -p release/a8
cd release/a8
if [[ ! -f sdk.tar.bz2 ]]; then
  curl -fsSL --retry 2 'https://cef-builds.spotifycdn.com/cef_binary_158.0.7%2Bg8900448%2Bchromium-158.0.8127.108_macosarm64_minimal.tar.bz2' -o sdk.part
  mv sdk.part sdk.tar.bz2
fi
echo '45a375d112040bd5b1aa38df1dedb6152b5bc44fd5cf5ee5fca85a3050aa7647  sdk.tar.bz2' | shasum -a 256 -c -
archive="$PWD/sdk.tar.bz2"
if [[ -n ${TITORA_CEF_DEST:-} ]]; then
  # Do not sign a previously unpacked SDK, wrapper or development executable.
  cd "$(mktemp -d "$PWD/build.XXXXXX")"
  trap 'cd ..; /usr/bin/python3 -c "import shutil,sys; shutil.rmtree(sys.argv[1])" "$work"' EXIT
  work="$PWD"
fi
if [[ ! -d sdk ]]; then
  dir="$(mktemp -d "$PWD/sdk.XXXXXX")"
  tar -xjf "$archive" -C "$dir" --strip-components=1
  mv "$dir" sdk
fi
cmake -G Ninja -S sdk -B build -DCMAKE_BUILD_TYPE=Release -DPROJECT_ARCH=arm64 -DUSE_SANDBOX=ON
cmake --build build --target libcef_dll_wrapper -j 4
for target in helper browser; do
  clang++ -std=c++20 -fno-exceptions -fno-rtti -fobjc-arc -DNDEBUG -DCEF_USE_SANDBOX \
    -mmacosx-version-min=13.0 -Wall -Werror -O2 -Isdk "$src/$target.mm" \
    build/libcef_dll_wrapper/libcef_dll_wrapper.a -framework Cocoa -framework IOSurface -o "$target"
done
/usr/bin/python3 "$src/bundle.py"
