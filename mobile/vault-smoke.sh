#!/usr/bin/env bash
# Audit 10–24, 58–59, 79–80. Only run against the disposable, offline
# Android emulator created by launch-check.sh. Exercise the same native code
# through the Capacitor bridge without a live account or a pilot test hook.
set -euo pipefail
umask 077
serial=$(adb get-serialno)
[[ "$serial" =~ ^emulator-[0-9]+$ ]]
device() { adb -s "$serial" "$@"; }
device emu avd name | tr -d '\r' | grep -Fx mushavo
test -f "${ANDROID_AVD_HOME:?}/mushavo.avd/config.ini"
package=com.mushavobudget.app
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
tools=$(find "${ANDROID_HOME:?}/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
source_apk=android/app/build/outputs/apk/release/app-release-unsigned.apk

# Only the WebView test page is different. There is no app code or service URL
# on that page. Keep the fixture, APK, and its one-time key outside out/.
cat > "$tmp/index.html" <<'HTML'
<!doctype html><html><head>
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="connect-src 'none'">
</head><body>
<p id="status">VaultStarting</p>
<script>
async function exercise() {
  const vault = window.Capacitor.Plugins.MushavoSession;
  // The biometric lock is opt-in. A new installation requires no sensor.
  const lock = window.Capacitor.Plugins.MushavoBiometric;
  const state = await lock.status();
  if (state.enabled !== false || typeof state.available !== 'boolean') throw Error();
  await lock.access({signedIn:false});
  const userId = '56000000-0000-4000-b000-000000000001';
  const push = window.Capacitor.Plugins.MushavoPush;
  const other = '56000000-0000-4000-b000-000000000002';
  const info = await push.status({userId});
  if (!info.device || info.bound || info.enabled || info.permission!=='prompt') throw Error();
  if ((await push.status({userId:other})).asked) throw Error();
  await push.decline({userId});
  if (!(await push.status({userId})).asked || (await push.disable()).device !== info.device) throw Error();
  if (info.device === (await push.status({userId})).device) throw Error();
  if (Object.keys(await push.takeTap({userId})).length) throw Error();
  const current = await vault.read();
  // An auth document cannot enable captures, even with a remembered session.
  let rejected=false;
  try { await lock.screenshots({userId,enabled:true}); } catch { rejected=true; }
  if (!rejected) throw Error();
  if (!document.hasFocus()) await new Promise(resolve=>window.addEventListener('focus',resolve,{once:true}));
  history.replaceState(null,'','/workspace');
  if (!Object.keys(current).length) {
    await vault.save({userId, refreshToken:'fixture-A'});
    if ((await lock.screenshots({userId})).enabled!==false) throw Error();
    if (!(await lock.screenshots({userId,enabled:true})).enabled) throw Error();
    await lock.screenshots({});
    return 'VaultSaved';
  }
  if (current.userId !== userId) throw Error();
  if ((await lock.screenshots({userId:other})).enabled!==false) throw Error();
  if (!(await lock.screenshots({userId})).enabled) throw Error();
  history.replaceState(null,'','/admin');
  rejected=false;
  try { await lock.screenshots({userId}); } catch { rejected=true; }
  if (!rejected) throw Error();
  history.replaceState(null,'','/workspace');
  if (current.refreshToken === 'fixture-A') {
    await vault.save({userId, refreshToken:'fixture-B'});
    return 'VaultRotated';
  }
  if (current.refreshToken !== 'fixture-B') throw Error();
  if ((await lock.screenshots({userId,enabled:false})).enabled!==false) throw Error();
  await vault.clear();
  if (Object.keys(await vault.read()).length) throw Error();
  return 'VaultCleared';
}
exercise().catch(() => 'VaultFailed').then(label => {
  document.getElementById('status').textContent = label;
});
</script></body></html>
HTML
python3 - "$source_apk" "$tmp" <<'PY'
from pathlib import Path
from sys import argv
from zipfile import ZipFile
tmp = Path(argv[2])
with ZipFile(argv[1]) as base, ZipFile(tmp/'fixture.apk', 'x') as copy:
    for item in base.infolist():
        if not item.filename.startswith('assets/public/'):
            copy.writestr(item.filename, base.read(item), compress_type=item.compress_type)
    copy.write(tmp/'index.html', 'assets/public/index.html')
PY
"$tools/zipalign" -P 16 4 "$tmp/fixture.apk" "$tmp/aligned.apk"
export VAULT_TEST_PASS=$(openssl rand -hex 32)
keytool -genkeypair -keystore "$tmp/test.p12" -storetype PKCS12 -storepass:env VAULT_TEST_PASS \
  -alias fixture -keyalg RSA -keysize 2048 -validity 1 -dname 'CN=Offline Android check' -noprompt
"$tools/apksigner" sign --ks "$tmp/test.p12" --ks-pass env:VAULT_TEST_PASS \
  --out "$tmp/test.apk" "$tmp/aligned.apk"
unset VAULT_TEST_PASS
device uninstall "$package"
device install --no-incremental "$tmp/test.apk"

# Each step starts a new process. A missing or stale record after a restart
# produces the wrong marker. A fresh save after clear also checks key recreation.
for expected in VaultSaved VaultRotated VaultCleared VaultSaved; do
  device shell am force-stop "$package"
  device shell input keyevent KEYCODE_WAKEUP
  device shell wm dismiss-keyguard
  device shell am start -W -n "$package/.MainActivity" >/dev/null
  observed=
  for i in {1..8}; do
    sleep 1
    file="/sdcard/mb-vault-$expected-$i.xml"
    device shell rm -f "$file"
    if device shell uiautomator dump "$file" >/dev/null &&
       device pull "$file" "$tmp/tree.xml" >/dev/null &&
       grep -q "package=\"$package\"" "$tmp/tree.xml"; then
      observed=$(grep -oE 'Vault(Saved|Rotated|Cleared|Failed)' "$tmp/tree.xml" | head -1 || true)
      if [[ -n "$observed" ]]; then break; fi
    fi
  done
  if [[ "$observed" != "$expected" ]]; then
    echo "Offline session check expected $expected but observed ${observed:-no completed step}."
    exit 1
  fi
  echo "Offline Android session check passed $observed."
done
device uninstall "$package"

# Exercise the Android renderer and account/permission guard independently of
# transport. Only disposable debug APKs contain the instrumentation runner.
device install --no-incremental android/app/build/outputs/apk/debug/app-debug.apk
device install --no-incremental android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
device shell pm grant "$package" android.permission.POST_NOTIFICATIONS
device shell am instrument -w -e class "$package.PushDeliveryTest" \
  "$package.test/androidx.test.runner.AndroidJUnitRunner" | tee "$tmp/push-result.txt"
grep -Fq 'OK (2 tests)' "$tmp/push-result.txt"
echo "Android push consent, local display, lock-screen privacy, duplicates, taps and sign-out checks passed."
device uninstall "$package.test"

# The remaining steps only touch that disposable, debuggable install. Simulate
# opt-in on an empty device with no enrolled authenticator. Neither an Android
# credential nor a biometric success is injected. The release has no test API.
device shell am force-stop "$package"
device shell run-as "$package" mkdir -p no_backup
screen_matches() {
  local label="$1" result="$tmp/lock.xml" ui="/sdcard/mb-lock.xml"
  for attempt in {1..8}; do
    sleep 1
    device shell rm -f "$ui"
    if device shell uiautomator dump "$ui" >/dev/null &&
       device pull "$ui" "$result" >/dev/null &&
       grep -q "package=\"$package\"" "$result" && grep -Fqi "$label" "$result"; then
      return 0
    fi
  done
  echo "Did not see expected state on the disposable Android check: $label"
  return 1
}
for launch in cold warm; do
  device shell run-as "$package" touch no_backup/mushavo.lock.v1
  if [[ "$launch" == warm ]]; then
    before=$(device shell pidof "$package")
    device shell input keyevent KEYCODE_HOME
    sleep 2
  fi
  device shell am start -W -n "$package/.MainActivity" >/dev/null
  if [[ "$launch" == warm ]]; then
    test "$before" = "$(device shell pidof "$package")"
  fi
  screen_matches "Sign out and use password"
  if grep -Fqi 'Email address' "$tmp/lock.xml"; then exit 1; fi
  coords=$(python3 - "$tmp/lock.xml" <<'PYTHON'
import re, sys
from xml.etree import ElementTree
button = next(n for n in ElementTree.parse(sys.argv[1]).iter('node')
              if n.get('text','').lower() == 'sign out and use password')
a,b,c,d = map(int,re.findall(r'\d+',button.get('bounds')))
print((a+c)//2,(b+d)//2)
PYTHON
)
  read -r x y <<<"$coords"
  device shell input tap "$x" "$y"
  screen_matches "Email address"
  contents=$(device shell run-as "$package" ls -a no_backup)
  [[ "$contents" != *mushavo.lock.v1* ]]
  echo "Offline Android $launch lock and password fallback passed without a biometric sensor."
done

# Controls 6–9, 10–24, 34–35, 44–47, 117–118. Explicit delivery exercises
# the built app offline, independent of the disposable key's domain status.
# No real account, mail or verification request is involved.
device shell am force-stop "$package"
device shell input keyevent KEYCODE_WAKEUP
device shell wm dismiss-keyguard
confirm_marker=$(printf 'a%.0s' {1..64})
reset_marker=$(printf 'b%.0s' {1..64})
open_link() {
  device shell am start -W -n "$package/.MainActivity" \
    -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "$1" >/dev/null
  screen_matches "$2"
  if grep -Fq -e "$confirm_marker" -e "$reset_marker" -e 'token_hash=' "$tmp/lock.xml"; then
    echo 'Unexpected email link data on screen.'
    exit 1
  fi
}
open_link "https://mushavobudget.com/email/confirm/#token_hash=$confirm_marker" "Confirm your email"
before=$(device shell pidof "$package")
# The manifest matches this path, but a query must not replace the current link.
open_link "https://mushavobudget.com/email/reset/?invalid=1#token_hash=$reset_marker" "Confirm your email"
open_link "https://mushavobudget.com/email/reset/#token_hash=$reset_marker" "Reset your password"
test "$before" = "$(device shell pidof "$package")"
echo "Offline Android cold confirmation, invalid URL rejection and warm reset handoff passed."
device uninstall "$package"
