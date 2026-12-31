#!/usr/bin/env bash
# Offline checks with a local Chromium and Playwright. No device or live account.
set -euo pipefail
: "${CHROME_BIN:?Set CHROME_BIN to the installed Chromium executable}"
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
unzip -q dist/downloads/Mushavo-Budget-1.3.41.apk 'assets/public/*' -d "$d"
export ANDROID_ASSETS="$d/assets/public"
node --test --test-concurrency=1 tests/accounts-141/native.cjs tests/accounts-141/push.cjs
node tests/accounts-141/forms.cjs
node tests/accounts-141/phone-companies.cjs
