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
package=com.mushavobudget.pilot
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
  const userId = '56000000-0000-4000-b000-000000000001';
  const current = await vault.read();
  if (!Object.keys(current).length) {
    await vault.save({userId, refreshToken:'fixture-A'});
    return 'VaultSaved';
  }
  if (current.userId !== userId) throw Error();
  if (current.refreshToken === 'fixture-A') {
    await vault.save({userId, refreshToken:'fixture-B'});
    return 'VaultRotated';
  }
  if (current.refreshToken !== 'fixture-B') throw Error();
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
