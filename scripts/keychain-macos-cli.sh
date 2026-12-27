#!/bin/bash
# Sourced by the Mac release and the disposable-identity fixture. The caller
# owns the private directory and deletes the keychain on EXIT.
import_cli_identity() {
  local kc=$1 p12=$2 password entry
  local -a keychains=("$kc")
  password=$(openssl rand -hex 24)
  # A file-backed keychain created outside ~/Library/Keychains can accept
  # imports while remaining invisible to signing tools. Keep the original
  # paths (including spaces) in order behind the temporary keychain.
  security list-keychains -d user > "$p12.search-list"
  while read -r entry; do
    entry=${entry#\"}
    entry=${entry%\"}
    if [[ -n "$entry" ]]; then keychains+=("$entry"); fi
  done < "$p12.search-list"
  security create-keychain -p "$password" "$kc"
  security list-keychains -d user -s "${keychains[@]}"
  security set-keychain-settings -lut 3600 "$kc"
  security unlock-keychain -p "$password" "$kc"
  security import "$p12" -k "$kc" -P "${APPLE_CERTIFICATE_PASSWORD:?}" -T /usr/bin/codesign
  rm "$p12"
  echo "Configuring access to the temporary signing identity"
  security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$kc" >/dev/null
}
