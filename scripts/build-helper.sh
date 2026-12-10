#!/usr/bin/env bash
# Build the privileged helper daemon as a macOS universal binary.
# Output: code/build/helper/titoracode-helper (lipo'd arm64 + x86_64)
#
# Run after editing code/helper/src/*.rs. Bump the version in
# code/helper/Cargo.toml AND code/src/main/proxy/helper-installer.ts in lockstep
# so first-launch-after-upgrade prompts the user to re-authorize.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
HELPER_DIR="$ROOT/code/helper"
OUT="$ROOT/code/build/helper/titoracode-helper"

cd "$HELPER_DIR"

echo "→ building aarch64-apple-darwin"
cargo build --locked --release --target aarch64-apple-darwin

echo "→ building x86_64-apple-darwin"
cargo build --locked --release --target x86_64-apple-darwin

echo "→ lipo → $OUT"
mkdir -p "$(dirname "$OUT")"
lipo -create -output "$OUT" \
  target/aarch64-apple-darwin/release/titoracode-helper \
  target/x86_64-apple-darwin/release/titoracode-helper

file "$OUT"
"$OUT" --version
echo "done."
