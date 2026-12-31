#!/usr/bin/env bash
# Run from the project root after setting WEB_ASSETS and ANDROID_ASSETS to the
# unpacked web and signed native files. All requests are intercepted locally.
set -euo pipefail
: "${CHROME_BIN:?Path to local headless Chromium}"
: "${WEB_ASSETS:?Path to built web assets}"
: "${ANDROID_ASSETS:?Path to extracted Android assets}"
node --test --test-reporter=tap --test-concurrency=1 "$(dirname "$0")/profiles.cjs"
