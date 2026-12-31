#!/bin/bash
# Exercise a published upgrade on a disposable Intel runner. The build of the
# UI test is separate from the app. Only Anvil can install or restart itself.
set -euo pipefail
test "$(uname -m)" = x86_64
test "$GITHUB_ACTIONS" = true
app="$RUNNER_TEMP/Anvil.app"
test "$EXE" = "$app/Contents/MacOS/anvil-app"
export ANVIL_HOME="$RUNNER_TEMP/anvil-data"
mkdir "$ANVIL_HOME"
# Use the saved first-run choice. Since v0.13.0 a new profile waits for the guide.
printf '%s\n' '{"onboarded":true,"update_checks":true,"experience":"expert","ports":[]}' > "$ANVIL_HOME/settings.json"
log="$ANVIL_HOME/logs/anvil.log"
cd "$RUNNER_TEMP"
"$EXE" > anvil-run.log 2>&1 &
original=$!
trap 'if [[ -f "$log" ]]; then grep -E "Anvil .* starting|update check:|update .* downloaded|installing update" "$log" || true; fi' EXIT
for _ in {1..60}; do
  kill -0 "$original"
  if grep -Fq "update ${LATEST#v} downloaded (" "$log" 2>/dev/null; then break; fi
  sleep 2
done
grep -F "Anvil ${TAG#v} starting on macos x86_64" "$log"
grep -F "update ${LATEST#v} downloaded (" "$log"
xcodebuild -scheme Upgrade -project upgrade-test/Upgrade.xcodeproj -destination platform=macOS \
  -derivedDataPath "$RUNNER_TEMP/test-build" -resultBundlePath upgrade.xcresult test-without-building

grep -F "installing update ${LATEST#v}" "$log"
grep -F "Anvil ${LATEST#v} starting on macos x86_64" "$log"
for _ in {1..45}; do
  if grep -Fq "update check: Anvil ${LATEST#v} is current" "$log"; then break; fi
  sleep 2
done
grep -F "update check: Anvil ${LATEST#v} is current" "$log"
if kill -0 "$original" 2>/dev/null; then echo "Original process is still running"; exit 1; fi
pid=$(pgrep -x anvil-app)
test "$pid" != "$original"
test "$(ps -p "$pid" -o comm=)" -ef "$EXE"
sleep 30
test "$(ps -p "$pid" -o comm=)" -ef "$EXE"
echo "New process $pid stayed up at least 30 seconds after replacing $original."
kill "$pid"
test "v$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$LATEST"
lipo "$EXE" -verify_arch x86_64 arm64
codesign --verify --deep --strict --all-architectures "$app"
spctl --assess --type execute -vv "$app"
xcrun stapler validate "$app"
if [[ -f target/THIRD-PARTY-NOTICES.txt ]]; then
  cmp target/THIRD-PARTY-NOTICES.txt "$app/Contents/Resources/THIRD-PARTY-NOTICES.txt"
  echo "Installed notices match the release"
fi
hdiutil attach target/Anvil-macos-universal.dmg -quiet -nobrowse -readonly -mountpoint "$RUNNER_TEMP/reference"
trap 'diskutil eject "$RUNNER_TEMP/reference" >/dev/null' EXIT
diff -qr reference/Anvil.app "$app"
echo "All updated bundle files match the fresh $LATEST disk image"
find "$app" -type f -exec shasum -a 256 {} +

# Export only our app-window attachment. Automatic XCTest screenshots can
# include the rest of the runner desktop and must stay on the runner.
xcrun xcresulttool export attachments --path upgrade.xcresult --output-path captures
capture=$(jq -er '[.[].attachments[] | select(.suggestedHumanReadableName | contains("Anvil-after-upgrade")) |
  .exportedFileName] | if length == 1 then .[0] else error("Expected one Anvil window capture") end' captures/manifest.json)
cp "captures/$capture" Anvil-after-upgrade.png
