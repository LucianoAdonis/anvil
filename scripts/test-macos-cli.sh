#!/bin/bash
# Exercise the actual packaging and mount steps without a signing identity.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
out="$work/CLI assets"
printf '%s\n' '#include <stdio.h>' 'int main(void) { puts("anvil 0.0.1"); }' > "$work/fixture.c"
xcrun clang -arch arm64 -arch x86_64 "$work/fixture.c" -o "$work/anvil"
bash scripts/package-macos-cli.sh "$work/anvil" "$out" 0.0.1 --unsigned
reject() {
  if bash scripts/verify-macos-cli.sh "$out" "$@"; then
    echo "Unexpected success verifying $*" >&2
    exit 1
  fi
}
reject 0.0.1 # unsigned image in strict mode
reject 0.0.2 --unsigned # wrong version
printf x >> "$out/anvil-cli-macos-arm64.zip"
reject 0.0.1 --unsigned # ZIP aliases diverged

# Simulate Apple's JSON responses in a child process without real credentials.
# In particular, "Invalid" can arrive with a successful command exit code.
mkdir "$work/stubs"
cat > "$work/stubs/xcrun" <<'STUB'
#!/bin/bash
case "$1 $2" in
  "notarytool submit") printf '{"status":"%s"}\n' "$VERDICT" ;;
  "stapler staple") touch "$TICKET" ;;
  "stapler validate") test -f "$TICKET" ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$work/stubs/xcrun"
ln -s /usr/bin/true "$work/stubs/codesign"
ln -s /usr/bin/true "$work/stubs/spctl"
submit_fixture() {
  env -i PATH="$work/stubs:/usr/bin:/bin" VERDICT="$1" TICKET="$work/ticket" \
    APPLE_ID=test APPLE_PASSWORD=test APPLE_TEAM_ID=test \
    /bin/bash scripts/check-macos-dmg.sh "$out/anvil-cli-macos-universal.dmg" --notarize
}
if submit_fixture Invalid || [[ -e "$work/ticket" ]]; then
  echo "An invalid notarization was accepted" >&2
  exit 1
fi
submit_fixture Accepted
test -f "$work/ticket"

# Exercise Apple's actual keychain and codesign commands, without trusting
# the disposable certificate or using release credentials or timestamp servers.
security list-keychains -d user > "$work/before"
(
  source scripts/keychain-macos-cli.sh
  kc="$work/Anvil fixture.keychain-db"
  trap 'if [[ -f "$kc" ]]; then security delete-keychain "$kc"; fi' EXIT
  identity="Anvil CLI fixture $(uuidgen)"
  export APPLE_CERTIFICATE_PASSWORD
  APPLE_CERTIFICATE_PASSWORD=$(openssl rand -hex 24)
  cat > "$work/openssl.cnf" <<CONF
[req]
prompt = no
distinguished_name = dn
x509_extensions = extensions
[dn]
CN = $identity
[extensions]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF
  /usr/bin/openssl req -x509 -config "$work/openssl.cnf" -newkey rsa:2048 -nodes -days 1 \
    -keyout "$work/key" -out "$work/cert" 2>/dev/null
  /usr/bin/openssl pkcs12 -export -inkey "$work/key" -in "$work/cert" \
    -passout env:APPLE_CERTIFICATE_PASSWORD -out "$work/fixture.p12"
  import_cli_identity "$kc" "$work/fixture.p12"
  security list-keychains -d user | grep -Fq 'Anvil fixture.keychain-db'
  codesign --force --timestamp=none --keychain "$kc" --sign "$identity" --options runtime "$work/anvil"
  codesign --verify --strict --all-architectures "$work/anvil"
  codesign --force --timestamp=none --keychain "$kc" --sign "$identity" \
    --identifier io.github.lucianoadonis.anvil.cli.fixture "$out/anvil-cli-macos-universal.dmg"
  codesign --verify --strict "$out/anvil-cli-macos-universal.dmg"
)
security list-keychains -d user > "$work/after"
cmp "$work/before" "$work/after"
echo "Signed the universal CLI fixture and disk image and restored the keychain search list."
