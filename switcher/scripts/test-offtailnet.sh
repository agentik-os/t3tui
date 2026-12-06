#!/bin/bash
# Classification tests for MCP Sign-in routing (no window, no browser).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Applications/Xcode.app/Contents/Developer ]; then export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer; fi
TMP="$(mktemp -d)"
cp tests/offtailnet_main.swift "$TMP/main.swift"
swiftc -o "$TMP/t" "$TMP/main.swift" Sources/T3Switcher/OffTailnet.swift Sources/T3Switcher/Machines.swift
"$TMP/t"
rm -rf "$TMP"
