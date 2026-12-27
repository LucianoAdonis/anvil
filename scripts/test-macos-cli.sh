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
