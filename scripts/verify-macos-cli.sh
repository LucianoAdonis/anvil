#!/bin/bash
# Usage: bash scripts/verify-macos-cli.sh ASSET_DIR VERSION [--unsigned]
# --unsigned is only for trusted local fixtures and unsigned development builds.
set -euo pipefail

out=${1:?missing asset directory}
version=${2:?missing version}
mode=${3:-}
[[ -z "$mode" || "$mode" == --unsigned ]] || exit 2
dmg="$out/anvil-cli-macos-universal.dmg"
zip="$out/anvil-cli-macos-universal.zip"
cmp "$zip" "$out/anvil-cli-macos-arm64.zip"
if [[ -z "$mode" ]]; then
  # Assess the container. The execute assessment expects an app bundle.
  bash "$(dirname "$0")/check-macos-dmg.sh" "$dmg"
fi

work=$(mktemp -d)
mount="$work/volume"
cleanup() {
  if [[ -d "$mount" ]]; then hdiutil detach -quiet "$mount" || return 1; fi
  rm -rf "$work"
}
trap cleanup EXIT
hdiutil attach -quiet -nobrowse -noautoopen -readonly -mountpoint "$mount" "$dmg"
ditto -x -k "$zip" "$work/zip"
cli="$mount/anvil"
for file in "$cli" "$work/zip/anvil"; do
  [[ -f "$file" && ! -L "$file" && -x "$file" ]] || { echo "Missing executable $file" >&2; exit 1; }
done
cmp "$cli" "$work/zip/anvil"
for arch in arm64 x86_64; do lipo "$cli" -verify_arch "$arch"; done
if [[ -z "$mode" ]]; then
  # Check the command itself, including both slices, independently of the DMG.
  codesign --verify --all-architectures --strict --check-notarization --verbose=2 \
    -R='notarized and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$cli"
fi
actual=$("$cli" --version)
[[ "$actual" == "anvil $version" ]] || { echo "Expected anvil $version, got $actual" >&2; exit 1; }
echo "Verified $actual (arm64 and x86_64) in the CLI disk image and both ZIPs."
