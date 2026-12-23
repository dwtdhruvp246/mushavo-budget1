#!/usr/bin/env bash
# Only on disposable GitHub-hosted runners. No app launch, account login,
# notification enrolment or credentials. Verify Package Manager retains the UID.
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
