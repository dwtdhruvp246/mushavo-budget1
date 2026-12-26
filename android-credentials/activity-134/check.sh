#!/usr/bin/env bash
# Public, disposable candidate tests. No production key or live account is used.
set -euo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true && test "${RUNNER_ENVIRONMENT:-}" = github-hosted || exit 1
: "${ANDROID_HOME:?}" "${RUNNER_TEMP:?}"
source_dir=android-credentials/activity-134
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
base=dist/downloads/Mushavo-Budget-1.3.33.apk
candidate="$temp/unsigned.apk"
python3 -B "$source_dir/build_candidate.py" "$base" . "$candidate"
mkdir -p "$temp/dist" "$temp/tests" "$temp/dist/downloads"
cp dist/{policy-content,policy-review}.js "$temp/dist/"
cp "$source_dir"/tests/*.cjs "$temp/tests/"
unzip -q "$base" 'assets/public/*' -d "$temp/prior"
unzip -q "$candidate" 'assets/public/*' -d "$temp/current"
node "$temp/tests/test-activity.cjs" "$temp/current/assets/public"
node "$temp/tests/check-source.cjs" "$temp/current/assets/public" "$temp/prior/assets/public"
sdk=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*' | grep -E '/[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)
"$sdk/zipalign" -c -P 16 4 "$candidate"
"$sdk/aapt" dump badging "$candidate" > "$temp/package"
grep -F "name='com.mushavobudget.app' versionCode='34' versionName='1.3.34'" "$temp/package"
# Install an isolated test build on a clean offline emulator. Never upload
# this build. It has a disposable signer and is ineligible for distribution.
openssl rand -hex 24 >"$temp/test.pass"
keytool -genkeypair -alias test -storepass:file "$temp/test.pass" -keystore "$temp/test.p12" -storetype PKCS12 \
  -keyalg RSA -keysize 2048 -validity 1 -dname 'CN=Disposable Android Test'
sign=( "$sdk/apksigner" sign --ks "$temp/test.p12" --ks-pass "file:$temp/test.pass" --v4-signing-enabled false )
test_apk="$temp/dist/downloads/Mushavo-Budget-1.3.34.apk"
"${sign[@]}" --out "$test_apk" "$candidate"
"$sdk/apksigner" verify --verbose "$test_apk"
"$sdk/zipalign" -c -P 16 4 "$test_apk"
rm -f "$temp/test.pass" "$temp/test.p12"
# Reuse the project's device launch and credential-provider checks for
# one fresh installation. The signed upgrade suite stays separate.
sed -e "s/Android 15 installed the previous signed APK and upgraded in place with the same application UID./Android 15 installed the isolated 1.3.34 test build on a clean device./" \
  -e "s/Signed Android app launched offline/Test build launched offline/" tests/android_upgrade.sh > "$temp/launch.sh"
(cd "$temp" && bash launch.sh)
echo 'Android 1.3.34 pre-signing checks passed. Release certificate and production upgrade still required.'
