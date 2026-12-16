#!/bin/bash
# Standalone AppKit lifecycle suite, isolated from the user's defaults.
set -euo pipefail
cd "$(dirname "$0")/../.."
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
clang -Wall -Wextra -Werror -Wno-unused-parameter -fobjc-arc -fblocks \
  -framework AppKit -framework WebKit -framework Network \
  src-tauri/tests/browser.m -o "$stage/check"
HOME="$stage" CFFIXED_USER_HOME="$stage" "$stage/check" "$@"
