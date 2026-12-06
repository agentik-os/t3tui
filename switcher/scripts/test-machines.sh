#!/bin/bash
# Compile and run the machines-file tests (no AppKit, no window).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Applications/Xcode.app/Contents/Developer ]; then export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer; fi
TMP="$(mktemp -d)"
cp tests/machines_main.swift "$TMP/main.swift"
swiftc -o "$TMP/t" "$TMP/main.swift" Sources/T3Switcher/Machines.swift
"$TMP/t"
rm -rf "$TMP"
