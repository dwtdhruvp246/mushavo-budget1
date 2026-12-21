#!/usr/bin/env bash
# Two CI stages in the same Linux job. Run from a disposable mobile checkout.
# Expose only the 512-byte encrypted registration between prepare and wait.
set +x
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
: "${ANDROID_HOME:?}" "${RUNNER_TEMP:?}" "${GITHUB_ACTIONS:?}"
[[ "$GITHUB_ACTIONS" == true ]]
package=com.mushavobudget.app
tmp="$RUNNER_TEMP/mb-fcm-test"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
export ANDROID_USER_HOME="$tmp/home" ANDROID_EMULATOR_HOME="$tmp/home" ANDROID_AVD_HOME="$tmp/home/avd"
export ANDROID_SERIAL=emulator-5554
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$tmp/gradle}"
device() { adb -s "$ANDROID_SERIAL" "$@"; }
check_emulator() {
    [[ -f "$ANDROID_AVD_HOME/mb-fcm.avd/config.ini" ]]
    device emu avd name | tr -d '\r' | grep -Fx mb-fcm >/dev/null
}
cleanup() {
    set +e
    rm -f "$RUNNER_TEMP/token.bin"
    if check_emulator >/dev/null 2>&1; then
        timeout 24s adb -s "$ANDROID_SERIAL" shell am instrument -w -e class "$package.PushTrial#revoke" \
          "$package.test/androidx.test.runner.AndroidJUnitRunner" >/dev/null 2>&1
        device emu kill >/dev/null 2>&1
    fi
}
skip() {
    echo "::warning::FCM trial inconclusive. $1"
    echo "ready=false" >> "$GITHUB_OUTPUT"
    cleanup
    exit 0
}
locked() {
    device shell dumpsys power | grep -E 'mWakefulness=Asleep|mWakefulness=Dozing' >/dev/null &&
    (device shell dumpsys activity activities; device shell dumpsys window policy) |
      grep -E 'mKeyguardShowing=true|mKeyguardShowing: true|keyguardShowing=true|mShowingLockscreen=true|^[[:space:]]+showing=true' >/dev/null
}
if [[ "${1:-}" == prepare ]]; then
    test -s "$here/fcmtest-public.pem"
    test -s "$here/PushTrial.java"
    test -s firebase-client.json
    test -s www/index.html
    test ! -e android
    mkdir -p "$ANDROID_AVD_HOME" "$GRADLE_USER_HOME/init.d"
    rm -f "$RUNNER_TEMP/token.bin"
    if [[ -c /dev/kvm && ! -w /dev/kvm ]]; then sudo setfacl -m "u:$(id -un):rw" /dev/kvm; fi
    cat > "$GRADLE_USER_HOME/init.d/trial.gradle" <<'GRADLE'
gradle.beforeProject { project ->
    [project.buildscript.repositories,project.repositories].each { repos ->
        repos.google()
        repos.maven { url = 'https://maven-central.storage-download.googleapis.com/maven2/' }
    }
}
GRADLE
    npx --no-install cap add android
    python3 android-config.py
    npx --no-install cap sync android
    cp "$here/PushTrial.java" android/app/src/androidTest/java/com/mushavobudget/app/
    # The newly generated debug checkout must have no user-facing app scripts.
    mv android/app/src/main/assets/public "$tmp/unused-assets"
    mkdir android/app/src/main/assets/public
    echo '<!doctype html><title>FCM test only</title>Isolated registration check' > android/app/src/main/assets/public/index.html
    (cd android && ./gradlew --no-daemon --max-workers=2 :app:assembleDebug :app:assembleDebugAndroidTest)
    image='system-images;android-35;google_apis_playstore;x86_64'
    sdkmanager --install "$image" >/dev/null
    echo no | avdmanager create avd -n mb-fcm -k "$image" --device pixel_6 --force --path "$ANDROID_AVD_HOME/mb-fcm.avd"
    printf 'avd.ini.encoding=UTF-8\npath=%s/mb-fcm.avd\ntarget=android-35\n' "$ANDROID_AVD_HOME" > "$ANDROID_AVD_HOME/mb-fcm.ini"
    adb start-server
    nohup emulator -avd mb-fcm -port 5554 -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics \
        -gpu swiftshader -memory 2048 </dev/null > "$tmp/avd.log" 2>&1 &
    pid=$!
    for attempt in {1..70}; do
        kill -0 "$pid" 2>/dev/null || skip 'The emulator could not boot.'
        if [[ "$(device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then break; fi
        sleep 3
    done
    check_emulator
    [[ "$(device shell getprop sys.boot_completed | tr -d '\r')" == 1 ]] || skip 'Boot timeout.'
    device shell input keyevent KEYCODE_WAKEUP
    device shell wm dismiss-keyguard
    device shell input keyevent KEYCODE_HOME
    sleep 23
    device shell pm path com.google.android.gms | grep 'package:' >/dev/null || skip 'No Google Play services on emulator.'
    device install --no-incremental android/app/build/outputs/apk/debug/app-debug.apk
    device install --no-incremental android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
    device shell pm grant "$package" android.permission.POST_NOTIFICATIONS
    if ! device shell am instrument -w -e class "$package.PushTrial#register" \
          "$package.test/androidx.test.runner.AndroidJUnitRunner" >"$tmp/instrument.txt" 2>&1 ||
          ! grep -Fq 'OK (1 test)' "$tmp/instrument.txt"; then
        device logcat -d -s FirebaseMessaging:W FirebaseInstallations:W Firebase-Installations:W FirebaseApp:W GooglePlayServicesUtil:W | grep -Eo 'SERVICE_NOT_AVAILABLE|FIS_AUTH_ERROR|BAD_CONFIG|MISSING_INSTANCEID_SERVICE|AUTHENTICATION_FAILED|TOO_MANY_REQUESTS|Failed to get|API key|bad configuration|network is unreachable|[45][0-9]{2} (Forbidden|Unauthorized|Bad Request)|Play Store|No Firebase App|Failed to connect|installation auth token|UnknownHostException|IllegalStateException|TimeoutException|INVALID_PARAMETERS' |sort|uniq -c || true
        reason=$(grep -Eo 'trialerror-[A-Za-z_-]+|firebase-not-initialized|project-error|SERVICE_NOT_AVAILABLE|FIS_AUTH_ERROR|MISSING_INSTANCEID_SERVICE|AUTHENTICATION_FAILED|BAD_CONFIG|registration-unavailable|permission-not-granted' "$tmp/instrument.txt" | head -1 || true)
        skip "Registration did not complete (${reason:-instrumentation unavailable})."
    fi
    device exec-out run-as "$package" cat files/trial.registration |
        python3 -c 'import sys,re; raw=sys.stdin.buffer.read(); assert re.fullmatch(rb"[A-Za-z0-9_:-]{20,446}",raw); sys.stdout.buffer.write(raw)' |
        openssl pkeyutl -encrypt -pubin -inkey "$here/fcmtest-public.pem" -pkeyopt rsa_padding_mode:oaep \
            -pkeyopt rsa_oaep_md:sha256 -pkeyopt rsa_mgf1_md:sha256 -out "$tmp/wrapped.bin"
    device shell run-as "$package" rm -f files/trial.registration
    test "$(stat -c '%s' "$tmp/wrapped.bin")" -eq 512
    device shell am start -W -n "$package/.MainActivity" >/dev/null
    sleep 3
    device shell input keyevent KEYCODE_HOME
    device shell locksettings set-disabled false >/dev/null
    device shell input keyevent KEYCODE_SLEEP
    for attempt in {1..12}; do
        sleep 1
        if locked; then break; fi
    done
    locked || skip 'Could not confirm background and keyguard state.'
    mv "$tmp/wrapped.bin" "$RUNNER_TEMP/token.bin"
    echo "ready=true" >> "$GITHUB_OUTPUT"
    echo 'Isolated Android 15 registration completed. The app is backgrounded and keyguard is showing.'
elif [[ "${1:-}" == wait ]]; then
    check_emulator
    trap cleanup EXIT
    [[ -s "$RUNNER_TEMP/token.bin" ]]
    deadline=$((SECONDS + ${FCM_WAIT_SECONDS:-420}))
    while ((SECONDS < deadline)); do
        if device exec-out run-as "$package" cat shared_prefs/budget-notifications-v1.xml 2>/dev/null |
          python3 -c '
import sys, json, uuid
from xml.etree import ElementTree as ET
try:
    fields={n.get("name"): n.text for n in ET.parse(sys.stdin).getroot().findall("string")}
    assert fields["device"]=="884db67e-6058-45e4-a4bf-223c9739ee1f"
    tap,=[json.loads(v) for k,v in fields.items() if k.startswith("tap.")]
    assert tap["kind"]=="updates" and tap["route"]=="update" and str(uuid.UUID(tap["id"]))==fields["seen"]
except Exception: sys.exit(1)
' && device shell dumpsys notification --noredact | python3 -c '
import sys,re
matches=[record for record in re.split(r"(?m)^\s*NotificationRecord\(",sys.stdin.read()) if "pkg=com.mushavobudget.app " in record[:300] and "budget_alerts" in record and "Mushavo Budget" in record and "Android delivery check" in record]
sys.exit(0 if matches else 1)
'; then
            locked || { echo "Delivery observed. Could not confirm locked state."; exit 1; }
            echo 'Confirmed synthetic Android delivery check in the notification tray, with a unique matching tap and screen locked.'
            exit 0
        fi
        sleep 5
    done
    echo 'Timed out waiting for the synthetic Android notification.'
    exit 1
elif [[ "${1:-}" == cleanup ]]; then
    cleanup
else
    echo 'Expected prepare, wait or cleanup.' >&2
    exit 2
fi
