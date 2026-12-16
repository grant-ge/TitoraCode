#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
clang -Wall -Wextra -Werror -Wno-unused-parameter -fobjc-arc -fblocks \
  -framework AppKit -framework ServiceManagement \
  src-tauri/tests/desktop.m -o "$stage/check"
HOME="$stage" CFFIXED_USER_HOME="$stage" "$stage/check"
