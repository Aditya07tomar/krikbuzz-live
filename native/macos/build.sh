#!/bin/sh
set -eu
cd "$(dirname "$0")"
app="../../build/Krikbuzz Score.app"
mkdir -p "$app/Contents/MacOS"
export CLANG_MODULE_CACHE_PATH="${TMPDIR:-/tmp}/krikbuzz-swift-cache"
swiftc -swift-version 6 -module-cache-path "$CLANG_MODULE_CACHE_PATH" Score.swift -o "$app/Contents/MacOS/KrikbuzzScore"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>KrikbuzzScore</string>
  <key>CFBundleIdentifier</key><string>live.krikbuzz.score</string>
  <key>CFBundleName</key><string>Krikbuzz Score</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>LSUIElement</key><true/>
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>live.krikbuzz.score.pin</string>
    <key>CFBundleURLSchemes</key><array><string>krikbuzz-score</string></array>
  </dict></array>
</dict></plist>
PLIST
codesign --force --sign - "$app"
echo "$app"
