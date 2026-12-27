#!/bin/bash
# Usage: bash scripts/package-macos-cli.sh UNIVERSAL_BINARY OUTPUT_DIR VERSION [--unsigned]
# Sign a private copy once. Both ZIP names and the disk image ship those same bytes.
set -euo pipefail

bin=${1:?missing CLI}
out=${2:?missing output directory}
version=${3:?missing version}
mode=${4:-}
[[ -z "$mode" || "$mode" == --unsigned ]] || exit 2
scripts=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d)
kc="$work/signing.keychain-db"
cleanup() {
  if [[ -f "$kc" ]]; then security delete-keychain "$kc"; fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$work/image"
cli="$work/image/anvil"
install -m 755 "$bin" "$cli"
dmg="$out/anvil-cli-macos-universal.dmg"
zip="$out/anvil-cli-macos-universal.zip"

if [[ -z "$mode" ]]; then
  password=$(openssl rand -hex 24)
  printf '%s' "${APPLE_CERTIFICATE:?}" | base64 --decode > "$work/cert.p12"
  security create-keychain -p "$password" "$kc"
  security set-keychain-settings -lut 3600 "$kc"
  security unlock-keychain -p "$password" "$kc"
  security import "$work/cert.p12" -k "$kc" -P "${APPLE_CERTIFICATE_PASSWORD:?}" -T /usr/bin/codesign
  rm "$work/cert.p12"
  security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$kc" >/dev/null
  identity=${APPLE_SIGNING_IDENTITY:-}
  if [[ -z "$identity" ]]; then
    identity=$(security find-identity -v -p codesigning "$kc" | awk '/Developer ID Application:/ {print $2; exit}')
  fi
  sign=(--force --timestamp --keychain "$kc" --sign "${identity:?missing Developer ID Application identity}")
  codesign "${sign[@]}" --options runtime --identifier io.github.lucianoadonis.anvil.cli "$cli"
  codesign --verify --strict --all-architectures "$cli"
fi

cat > "$work/image/README.txt" <<'GUIDE'
Anvil CLI for Apple Silicon and Intel

Open Terminal and check the version while this disk image is open.

  "/Volumes/Anvil CLI/anvil" --version

To keep a copy in your home directory, run these commands. The copy
replaces an existing anvil command at the same destination.

  mkdir -p "$HOME/.local/bin"
  ditto "/Volumes/Anvil CLI/anvil" "$HOME/.local/bin/anvil"
  "$HOME/.local/bin/anvil" --help

You can now eject Anvil CLI. The desktop app has its own disk image.
GUIDE

hdiutil create -quiet -ov -volname 'Anvil CLI' -srcfolder "$work/image" -fs HFS+ -format UDZO "$dmg"
if [[ -z "$mode" ]]; then
  codesign "${sign[@]}" --identifier io.github.lucianoadonis.anvil.cli.dmg "$dmg"
  bash "$scripts/check-macos-dmg.sh" "$dmg" --notarize
fi
(cd "$work/image" && ditto -c -k anvil "$zip")
cp "$zip" "$out/anvil-cli-macos-arm64.zip"
bash "$scripts/verify-macos-cli.sh" "$out" "$version" "$mode"
