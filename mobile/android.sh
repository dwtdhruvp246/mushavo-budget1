#!/usr/bin/env bash
# Run only on a clean checkout. No production signing material is accepted.
set -euo pipefail
cd "$(dirname "$0")"
test -s www/index.html
test -s capacitor.config.json
if [ -e android ]; then echo "Android directory already exists. Use a fresh checkout."; exit 1; fi
npx --no-install cap add android
python3 android-config.py
npx --no-install cap sync android
python3 check-icon.py
(
  cd android
  # On a busy hosted runner a dependency mirror can return a transient 429.
  # Retry downloads once with the same pinned coordinates and local Gradle cache.
  if ! ./gradlew --no-daemon --max-workers=2 :app:assembleRelease :app:assembleDebug :app:assembleDebugAndroidTest; then
    sleep 25
    ./gradlew --no-daemon --max-workers=2 :app:assembleRelease :app:assembleDebug :app:assembleDebugAndroidTest
  fi
)
tools=$(find "${ANDROID_HOME:?}/build-tools" -maxdepth 1 -mindepth 1 -type d | sort -V | tail -1)
unsigned=android/app/build/outputs/apk/release/app-release-unsigned.apk
test -s "$unsigned"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p out
version=$(node -p 'require("./package.json").version')
code=$(node -p 'require("./package.json").androidVersionCode')
apk=out/Mushavo-Budget-${version}-Pilot.apk
"$tools/zipalign" -f -P 16 4 "$unsigned" "$tmp/aligned.apk"
# Sign a disposable emulator copy. Only the unsigned aligned binary leaves CI.
# It cannot sign a future install over this one or a production release.
cp "$tmp/aligned.apk" out/release-unsigned.bin
export PILOT_PASS=$(openssl rand -hex 30)
keytool -genkeypair -keystore "$tmp/pilot.p12" -storetype PKCS12 -storepass:env PILOT_PASS \
  -alias pilot -keyalg RSA -keysize 3072 -sigalg SHA256withRSA -validity 365 \
  -dname 'CN=Mushavo Budget Test Build' -noprompt
"$tools/apksigner" sign --ks "$tmp/pilot.p12" --ks-key-alias pilot --ks-pass env:PILOT_PASS \
  --out "$apk" "$tmp/aligned.apk"
unset PILOT_PASS
"$tools/apksigner" verify --verbose --print-certs "$apk"
"$tools/zipalign" -c -P 16 4 "$apk"
"$tools/aapt" dump badging "$apk" > "$tmp/badging"
grep -E '^(package|sdkVersion|targetSdkVersion|uses-permission|launchable-activity):' "$tmp/badging"
grep -q "^package: name='com.mushavobudget.app'" "$tmp/badging"
grep -Fq "versionCode='$code' versionName='$version'" "$tmp/badging"
grep -q "^launchable-activity: name='com.mushavobudget.app.MainActivity'" "$tmp/badging"
! grep -q '^application-debuggable' "$tmp/badging" || exit 1
grep -Fq 'android.permission.POST_NOTIFICATIONS' "$tmp/badging"
python3 - "$apk" <<'PY'
import json, sys, zipfile, pathlib
with zipfile.ZipFile(sys.argv[1]) as apk:
    config=json.loads(apk.read('assets/capacitor.config.json'))
    assert config['appId']=='com.mushavobudget.app' and not config.get('server')
    assert config['loggingBehavior']=='none' and config['android']['webContentsDebuggingEnabled'] is False
    for path in pathlib.Path('www').rglob('*'):
        if path.is_file():
            assert apk.read('assets/public/'+str(path.relative_to('www')))==path.read_bytes(), path
    assert apk.read('assets/public/assets/pwa-icon-maskable-512.png') == pathlib.Path('assets/pwa-icon-maskable-512.png').read_bytes()
    code=[apk.read(name) for name in apk.namelist() if name.endswith('.dex')]
    assert all(any(item in dex for dex in code) for item in [b'MushavoPushPlugin', b'MushavoMessagingService', b'FirebaseMessagingService'])
    assert all(b'PushDeliveryTest' not in dex for dex in code)
    assert not any(name.endswith(('firebase-client.json','google-services.json','.p12','.pem','.jks')) for name in apk.namelist())
    installed={p['pkg'] for p in json.loads(apk.read('assets/capacitor.plugins.json'))}
    assert {'@capacitor/app','@capacitor/browser','@capacitor/share','@capacitor/filesystem'}<=installed
    print('The APK contains the tested pages and all required native plugins.')
PY
(cd out && sha256sum *.apk > SHA256SUMS && sha256sum --check SHA256SUMS)
