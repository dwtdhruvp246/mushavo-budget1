#!/usr/bin/env bash
# Use the downloaded candidate and fictional accounts. The release suite
# checks the signing certificate and SDK upgrade separately.
set -euo pipefail
umask 077
apk=${1:?Specify a candidate APK}
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests"
unzip -q "$apk" 'assets/public/*' -d "$root"
mv "$root/assets/public" "$root/dist"
for screen in index app admin; do
  grep -qF '<meta name="application-version" content="1.3.40">' "$root/dist/$screen.html"
done
grep -qF "const androidDownloadVersion='1.3.40';" "$root/dist/staff.js"

# Compare the entire packaged application with the pinned prior download,
# allowing only reviewed checkout and version updates.
python3 -B - "$apk" <<'PY'
from pathlib import Path
from sys import argv, path
from zipfile import ZipFile

path.insert(0, 'android-credentials/checkout-140')
from build_candidate import REMOVE, update_manifest
from prepare_assets import prepare

prior = Path('dist/downloads/Mushavo-Budget-1.3.39.apk')
# Reproduce this signed download from the web assets used for its release.
changes = prepare(prior, Path('tests/fixtures/web-1.3.40'))
with ZipFile(prior) as src, ZipFile(argv[1]) as candidate:
    changes['AndroidManifest.xml'] = update_manifest(src.read('AndroidManifest.xml'))
    names = set(candidate.namelist())
    if len(names) != len(candidate.namelist()) or names - REMOVE != set(src.namelist()) - REMOVE:
        raise ValueError('Unexpected archive layout')
    for name in names - REMOVE:
        expected = changes[name] if name in changes else src.read(name)
        if candidate.read(name) != expected:
            raise ValueError('Unexpected packaged content in ' + name)
    print('Verified all', len(names - REMOVE), 'application files including native code, transport and phone policy.')
PY
node android-credentials/checkout-140/phone-checkout.cjs "$root/dist"
node tests/android_activity.cjs "$root/dist"
node tests/settings_order.cjs "$root/dist"
node tests/settings_reminders.cjs "$root/dist"
node tests/zone_labels.cjs "$root/dist"
node tests/reminder_prompt.cjs "$root/dist"
node android-credentials/reminder-prompt/phone_hooks.cjs "$root/dist"
cp tests/closure_ui.cjs "$root/tests/"
(cd "$root" && node tests/closure_ui.cjs --android)
checks=(renewal_dates spending_trends report_charts checkout_billing)
if [[ ${2:-} != --offline ]]; then
  node tests/reminder_prompt_browser.cjs "$root/dist"
  checks+=(renewal_forms business_delete delete_forms reports_trial_browser report_charts_browser checkout_billing_browser)
fi
for check in "${checks[@]}"; do
  cp "tests/$check.cjs" "$root/tests/"
  (cd "$root" && node "tests/$check.cjs")
done
echo "Android 1.3.40 packaged checkout and account checks passed (${checks[*]})."
