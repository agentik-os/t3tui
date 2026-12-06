#!/bin/bash
# Build + install T3 Switcher.app (needs Xcode for SwiftUI macros).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Applications/Xcode.app/Contents/Developer ]; then export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer; fi
INSTALL=1; [ "${1:-}" = "--no-install" ] && INSTALL=0
swift build -c release
BIN="$(swift build -c release --show-bin-path)/T3Switcher"
APP="build/T3 Switcher.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/T3Switcher"
cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>T3 Switcher</string>
<key>CFBundleDisplayName</key><string>T3 Switcher</string>
<key>CFBundleIdentifier</key><string>dev.t3tui.switcher</string>
<key>CFBundleExecutable</key><string>T3Switcher</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${T3SWITCHER_VERSION:-1.1.1}</string>
<key>CFBundleVersion</key><string>${T3SWITCHER_VERSION:-1.1.1}</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
PL
# icon
TMP="$(mktemp -d)"
swiftc scripts/make_icon.swift -o "$TMP/mk" && "$TMP/mk" "$TMP/icon.png"
IS="$TMP/AppIcon.iconset"; mkdir "$IS"
for s in 16 32 64 128 256 512; do
  sips -z $s $s "$TMP/icon.png" --out "$IS/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$TMP/icon.png" --out "$IS/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$IS" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$TMP"
codesign --force --deep --sign - "$APP"
if [ "$INSTALL" = 0 ]; then echo "Built: $APP"; exit 0; fi
DEST="${T3SWITCHER_DEST:-$HOME/Applications}"
mkdir -p "$DEST"
rm -rf "$DEST/T3 Switcher.app"
cp -R "$APP" "$DEST/T3 Switcher.app"
echo "Installed: $DEST/T3 Switcher.app"
