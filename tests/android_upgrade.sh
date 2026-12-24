#!/usr/bin/env bash
# Disposable GitHub-hosted runner. Upgrade, then launch offline without accounts.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true && test "${RUNNER_ENVIRONMENT:-}" = github-hosted || exit 1
: "${ANDROID_HOME:?}" "${RUNNER_TEMP:?}"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export ANDROID_AVD_HOME="$RUNNER_TEMP/upgrade-test-avd"
mkdir -p "$ANDROID_AVD_HOME"
image='system-images;android-35;google_apis;x86_64'
sdkmanager --install "$image" emulator platform-tools >"$RUNNER_TEMP/sdk-install.log" 2>&1 || {
  tail -15 "$RUNNER_TEMP/sdk-install.log"
  exit 1
}
echo no | avdmanager create avd -n business_upgrade -k "$image" --force
serial=emulator-5580
device() { adb -s "$serial" "$@"; }
finish() {
  device emu kill >/dev/null 2>&1 || true
  if [[ "${granted:-}" == y ]]; then sudo -n setfacl -x "u:$(id -un)" /dev/kvm; fi
}
trap finish EXIT
if [[ -c /dev/kvm && ! -w /dev/kvm ]]; then
  sudo -n setfacl -m "u:$(id -un):rw" /dev/kvm
  granted=y
fi
adb start-server
emulator -avd business_upgrade -port 5580 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 2048 -cores 2 >"$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
for n in {1..150}; do
  if ! kill -0 "$pid" 2>/dev/null; then tail -25 "$RUNNER_TEMP/emulator.log"; exit 1; fi
  if [[ "$(device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then break; fi
  sleep 2
done
test "$(device shell getprop sys.boot_completed | tr -d '\r')" = 1
device shell cmd connectivity airplane-mode enable
mapfile -t packages < <(find dist/downloads -name 'Mushavo-Budget-*.apk' | sort -V | tail -2)
app=com.mushavobudget.app
before=''
for file in "${packages[@]}"; do
  version=${file##*Budget-}
  version=${version%.apk}
  device install -r "$file" | grep -F 'Success'
  info=$(device shell dumpsys package "$app")
  grep -F "versionName=$version" <<<"$info"
  uid=$(device shell pm list packages -U "$app" | tr -d '\r')
  [[ "$uid" == "package:$app uid:"* ]]
  if [[ -n "$before" ]]; then test "$before" = "$uid"; fi
  before=$uid
done
echo 'Android 15 installed the previous signed APK and upgraded in place with the same application UID.'
# Verify the newly installed WebView can see the native plugin on a clean,
# offline device. Never submit the form, enrol a device or add an account.
device shell svc wifi disable
device shell svc data disable
device shell input keyevent KEYCODE_WAKEUP
device shell wm dismiss-keyguard
device logcat -c
device shell am start -W -n "$app/.MainActivity" >/dev/null
layout="$RUNNER_TEMP/login-tree.xml"
login_control() {
  device shell uiautomator dump /sdcard/mushavo-test.xml >/dev/null 2>&1 || return 1
  device exec-out cat /sdcard/mushavo-test.xml > "$layout" || return 1
  python3 - "$layout" <<'PY'
import sys,re,xml.etree.ElementTree as ET
for el in ET.parse(sys.argv[1]).iter('node'):
    if el.get('package')!='com.mushavobudget.app':continue
    if 'use saved password' not in (el.get('text','')+' '+el.get('content-desc','')).lower():continue
    if el.get('enabled')!='true':continue
    coords=list(map(int,re.findall('[0-9]+',el.get('bounds',''))))
    if len(coords)==4 and coords[2]>coords[0] and coords[3]>coords[1]:
        print((coords[0]+coords[2])//2,(coords[1]+coords[3])//2)
        sys.exit(0)
sys.exit(1)
PY
}
wait_button() {
  for attempt in {1..12}; do
    if pos=$(login_control); then return 0; fi
    sleep 1
  done
  echo 'Saved password control unavailable on signed app'
  if [[ -s "$layout" ]]; then
    grep -Eo 'android.widget.[A-Za-z]+|android.webkit.WebView|Welcome back|Sign in|Use saved password|Offline|Forgot password|Create account|System UI|Allow notifications' "$layout" |sort |uniq -c || true
  fi
  device logcat -d -s AndroidRuntime:E Capacitor:E MushavoPasswords:E | grep -Eo '[a-zA-Z0-9.$]+(Error|Exception)' |sort -u || true
  exit 1
}
wait_button
read -r x y <<< "$pos"
device shell input tap "$x" "$y"
sleep 4
# Empty providers may dismiss automatically, or show a chooser that can be cancelled.
if ! login_control >/dev/null; then device shell input keyevent KEYCODE_BACK; fi
wait_button
device shell pidof "$app" >/dev/null
if device logcat -d -s AndroidRuntime:E Capacitor:E MushavoPasswords:E | grep -E 'FATAL EXCEPTION|NoSuchMethodError|NoClassDefFoundError|Credential library unavailable|Unable to load plugin' >/dev/null; then
  echo 'Native launch or credential provider failed'
  exit 1
fi
echo 'Signed Android app launched offline, exposed the saved-password control and returned to sign-in on an empty device.'
