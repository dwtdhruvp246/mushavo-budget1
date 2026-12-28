#!/usr/bin/env bash
# Run from the repository root against either the unsigned candidate or the signed APK.
# The fixtures resolve every asset from the extracted package, including on CI.
set -euo pipefail
umask 077
apk=${1:?Specify a candidate APK}
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests"
unzip -q "$apk" 'assets/public/*' -d "$root"
mv "$root/assets/public" "$root/dist"
for screen in index app admin; do
  grep -qF '<meta name="application-version" content="1.3.35">' "$root/dist/$screen.html"
done
grep -qF "const androidDownloadVersion='1.3.35';" "$root/dist/staff.js"
node tests/android_activity.cjs "$root/dist"
cp tests/{renewal_dates,renewal_forms}.cjs "$root/tests/"
(cd "$root" && node tests/renewal_dates.cjs && node tests/renewal_forms.cjs)
echo 'Android 1.3.35 packaged recurrence and account activity tests passed.'
