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
test "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
# Let the virtual device finish package provisioning before installing.
adb shell input keyevent KEYCODE_HOME
sleep 10
adb shell svc wifi disable
adb shell svc data disable
version=$(node -p 'require("./package.json").version')
adb install --no-incremental "out/Mushavo-Budget-${version}-Pilot.apk"
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell am start -W -n com.mushavobudget.pilot/.MainActivity
for i in {1..16}; do
  if [ "$i" -eq 5 ]; then
    adb shell input keyevent KEYCODE_WAKEUP
    adb shell wm dismiss-keyguard
    adb shell am start -W -n com.mushavobudget.pilot/.MainActivity
  fi
  sleep 2
  # During startup uiautomator can exit successfully with a null root and no
  # output file. Use a fresh path and retry until we have a complete hierarchy.
  snapshot="/sdcard/budget-launch-$i.xml"
  if ! adb shell uiautomator dump "$snapshot" >/dev/null ||
     ! adb pull "$snapshot" "$RUNNER_TEMP/launch.xml" >/dev/null ||
     ! grep -q '</hierarchy>' "$RUNNER_TEMP/launch.xml"; then
    echo "Screen hierarchy is not ready on attempt $i."
    continue
  fi
  # The runner is a fresh offline AVD with no accounts. Inspect just the visible
  # package and labels to distinguish system startup dialogs from the app.
  python3 - "$RUNNER_TEMP/launch.xml" <<'PYTHON'
import sys, re, subprocess
from xml.etree import ElementTree
nodes = list(ElementTree.parse(sys.argv[1]).iter('node'))
labels = [n.get('text') for n in nodes if n.get('text')]
print('Foreground packages', sorted(set(n.get('package','') for n in nodes)), 'First labels',labels[:6])
if any(s.startswith(('System UI ', 'Pixel Launcher ', 'Android System ', 'Google Play services ', 'Process system ')) for s in labels):
    for n in nodes:
        if n.get('resource-id') == 'android:id/aerr_wait' and n.get('text','').lower() == 'wait':
            a,b,c,d = map(int, re.findall(r'\d+', n.get('bounds')))
            subprocess.run(['adb','shell','input','tap',str((a+c)//2),str((b+d)//2)],check=True)
PYTHON
  if grep -q 'package="com.mushavobudget.pilot"' "$RUNNER_TEMP/launch.xml" && grep -qi 'Welcome back'  "$RUNNER_TEMP/launch.xml" && grep -qi 'Sign in' "$RUNNER_TEMP/launch.xml" && grep -qi 'Email address' "$RUNNER_TEMP/launch.xml"; then
    echo "Confirmed the installed Android 15 app launches offline and displays its sign-in form."
    # Only the clean emulator's system App info view is used to inspect the installed icon.
    adb shell am start -W -a android.settings.APPLICATION_DETAILS_SETTINGS -d package:com.mushavobudget.pilot
    sleep 3
    adb exec-out screencap -p > "$RUNNER_TEMP/budget-app-info.png"
    bash vault-smoke.sh
    (cd out && sha256sum --check SHA256SUMS)
    exit 0
  fi
done
adb shell dumpsys window | grep -E 'mCurrentFocus|mFocusedApp' || true
adb logcat -d -s AndroidRuntime:E | tail -40
echo 'Sign-in screen did not appear.'
exit 1
