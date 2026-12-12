#!/usr/bin/env bash
# Install the exact verified pilot and inspect its UI on a fresh Android device.
# No account is entered. No backend call is required to show the initial form.
set -euo pipefail
sdk=${ANDROID_HOME:?}
export PATH="$sdk/cmdline-tools/latest/bin:$sdk/emulator:$sdk/platform-tools:$PATH"
if [ -c /dev/kvm ] && [ ! -w /dev/kvm ]; then
  sudo setfacl -m "u:$(id -un):rw" /dev/kvm
fi
export ANDROID_USER_HOME="$RUNNER_TEMP/android-user"
export ANDROID_EMULATOR_HOME="$ANDROID_USER_HOME"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p "$ANDROID_AVD_HOME"
image='system-images;android-35;google_apis;x86_64'
sdkmanager --install "$image" >/dev/null
echo no | avdmanager create avd -n mushavo -k "$image" --device pixel_6 --force --path "$ANDROID_AVD_HOME/mushavo.avd"
test -s "$ANDROID_AVD_HOME/mushavo.avd/config.ini"
# Set the absolute path explicitly for SDKs whose AVD managers and emulators
# use different defaults for the directory that contains the device index.
printf 'avd.ini.encoding=UTF-8\npath=%s/mushavo.avd\ntarget=android-35\n' "$ANDROID_AVD_HOME" > "$ANDROID_AVD_HOME/mushavo.ini"
emulator -list-avds | grep -Fx mushavo
adb start-server
emulator -avd mushavo -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -gpu swiftshader -memory 2048 > "$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
trap 'adb emu kill > /dev/null 2>&1 || true' EXIT
for attempt in {1..90}; do
  kill -0 "$pid" 2>/dev/null || { tail -30 "$RUNNER_TEMP/emulator.log"; exit 1; }
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]]; then break; fi
  sleep 3
done
adb shell input keyevent 82
adb shell svc wifi disable
adb shell svc data disable
adb install out/Mushavo-Budget-1.3.1-Pilot.apk
adb shell am start -W -n com.mushavobudget.pilot/.MainActivity
for i in {1..12}; do
  sleep 2
  adb shell uiautomator dump /sdcard/launch.xml > /dev/null || continue
  adb pull /sdcard/launch.xml "$RUNNER_TEMP/launch.xml" >/dev/null
  if grep -qi 'Welcome back' "$RUNNER_TEMP/launch.xml" && grep -qi 'Sign in' "$RUNNER_TEMP/launch.xml" && grep -qi 'Email address' "$RUNNER_TEMP/launch.xml"; then
    echo "Confirmed the installed Android 15 app launches offline and displays its sign-in form."
    exit 0
  fi
done
adb logcat -d -s AndroidRuntime:E | tail -40
echo 'Sign-in screen did not appear.'
exit 1
