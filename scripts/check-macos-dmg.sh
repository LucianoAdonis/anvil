#!/bin/bash
# Verify a signed disk image. Only the release build may request notarization.
set -euo pipefail

dmg=${1:?missing disk image}
mode=${2:-}
[[ -z "$mode" || "$mode" == --notarize ]] || exit 2
codesign --verify --strict --verbose=2 \
  -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$dmg"

if [[ "$mode" == --notarize ]] && ! xcrun stapler validate "$dmg" >/dev/null 2>&1; then
  if [[ -n "${APPLE_API_KEY_PATH:-}" ]]; then
    auth=(--key "$APPLE_API_KEY_PATH" --key-id "${APPLE_API_KEY:?}" --issuer "${APPLE_API_ISSUER:?}")
  else
    auth=(--apple-id "${APPLE_ID:?missing notarization credentials}" --password "${APPLE_PASSWORD:?}" --team-id "${APPLE_TEAM_ID:?}")
  fi
  result=$(mktemp)
  trap 'rm -f "$result"' EXIT
  # Success requires both a successful submission and an explicit verdict.
  if ! xcrun notarytool submit "$dmg" "${auth[@]}" --wait --timeout 30m --output-format json > "$result"; then
    cat "$result" >&2
    exit 1
  fi
  cat "$result"
  [[ "$(plutil -extract status raw -o - "$result")" == Accepted ]] || {
    echo "Apple did not accept $dmg." >&2
    exit 1
  }
  xcrun stapler staple "$dmg"
fi

xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature -vv "$dmg"
