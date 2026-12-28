#!/bin/bash
# Run on macOS after "pnpm tauri icon", which overwrites icon.icns.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Give the transparent mark its own white tile so macOS doesn't shrink it
# onto a gray background. Keep the 824 px tile centered on the 1024 px grid.
mark=$(cat assets/anvil-icon.svg)
cat > "$tmp/icon.svg" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <path fill="#fff" d="M362 100 H662
    C750 100 793 100 835 124 C862 139 885 162 900 189 C924 231 924 274 924 362 V662
    C924 750 924 793 900 835 C885 862 862 885 835 900 C793 924 750 924 662 924 H362
    C274 924 231 924 189 900 C162 885 139 862 124 835 C100 793 100 750 100 662 V362
    C100 274 100 231 124 189 C139 162 162 139 189 124 C231 100 274 100 362 100 Z"/>
  <g transform="translate(512 512) scale(0.86) translate(-512 -512)">
    $mark
  </g>
</svg>
SVG

mkdir "$tmp/Anvil.iconset"
for points in 16 32 128 256 512; do
  for scale in 1 2; do
    pixels=$((points * scale))
    suffix=''
    if [[ $scale == 2 ]]; then suffix=@2x; fi
    file="$tmp/Anvil.iconset/icon_${points}x${points}${suffix}.png"
    sips -s format png -z "$pixels" "$pixels" "$tmp/icon.svg" --out "$file" >/dev/null
  done
done
iconutil -c icns "$tmp/Anvil.iconset" -o "$tmp/Anvil.icns"
cp "$tmp/Anvil.icns" src-tauri/icons/icon.icns
