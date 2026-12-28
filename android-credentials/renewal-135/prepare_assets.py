"""Offline 1.3.35 Android overlay. Keep the native app's own code outside shared sections."""
from hashlib import sha256
from subprocess import run
from zipfile import ZipFile

BASE_SHA256 = '4046a0fc481fbffab1b6774e89031464b36862ff9734b0e6dabc5bca91285c6e'
# SHA-256 of each *original web* file from 909f8b67c2184916d6572a72e4fdef3911ebe3e6.
# The prior phone and desktop implementations differ, e.g. print, proof, auth and phone lock.
# Restoring each shared section of the new website from the pinned original APK must
# reproduce the original website byte for byte. This detects any missing web change
# and any attempt to overwrite a phone-only implementation inside a shared section.
SHARED = {
    'app.js': ('10589f97fe59e3505227e2c488896e664b5fa3bbd916c0bb7742927d604ac6d0', [
        (None, 'function reminderSettingsUrl('),
        ('function installmentButton(', 'async function loadWorkspaceRates('),
        ('function previousUnpaidOccurrences(', 'const workspaceFreshMs'),
        ('function workspaceCanRecord(', 'function writeWorkspaceScreen('),
        ('function drawWorkspace(', '<button data-export>'),
        ('</button><button data-print>Print / Save PDF', 'const csv = rows.map('),
    ]),
    'command-center.js': ('f0e9fb0e56f7362f2f03f76b7c9b3e4c6c9c23ccfa85034904d804285a8bf071', [
        (None, "if ('ccProof' in a)"),
        ('async function commandSave(', None),
    ]),
    'business-ledger.js': ('05a617ab7dc90481cb3658f5bddb4ed0c3facc8b991c430a615f64794c364fbc', [
        (None, 'function loadLegacyRates('),
        ('function snapshot(', 'async function exportReport('),
        ('function auditRole(', None),
    ]),
    'budget-planner.js': ('3d3014c101f1d651b6117bc2397fbd691602ed0ab014776389b3b205cb8f6cd8', [
        (None, 'async function sendFile('),
        ('async function review(', None),
    ]),
    'shared.js': ('29056009bcc0f4ae0f603b6e92eecac51ad9e7aaa8897b4161cc875b842626f1', [
        ('const payerSelect=', 'async function saveCurrencySettings('),
        ("pageForms.set('*'", 'const accountClosure ='),
    ]),
    'cashbook.js': ('9959698fa5946dac2f84625a31cfef9c7215d144d7da025bcef866cd89e913cc', [
        ('const cashEmpty=', None),
    ]),
    'payment-history.js': ('e8e220be8d49936b4368300dac28c4a0bd8ad34f24ecab99dcdfe7fea6456cb9', [(None, None)]),
}


def boundary(code, key, fallback):
    if key is None:
        return fallback
    if code.count(key) != 1:
        raise ValueError(f'Expected one section boundary for {key}')
    return code.index(key)


def transfer(phone, web, windows, digest, name):
    restored, merged = [], []
    i = j = 0
    for first, last in windows:
        a = boundary(phone, first, 0)
        b = boundary(phone, last, len(phone))
        c = boundary(web, first, 0)
        d = boundary(web, last, len(web))
        if not (i <= a < b and j <= c < d):
            raise ValueError(f'Misordered sections in {name}')
        restored.extend([web[j:c], phone[a:b]])
        merged.extend([phone[i:a], web[c:d]])
        i, j = b, d
    restored.append(web[j:])
    merged.append(phone[i:])
    if sha256(''.join(restored).encode()).hexdigest() != digest:
        raise ValueError(f'Unmatched changes or phone-only controls in {name}')
    return ''.join(merged)


def prepare(apk, repo):
    changed = {}
    with ZipFile(apk) as archive:
        prefix = 'assets/public/'
        for name, (digest, sections) in SHARED.items():
            original = archive.read(prefix + name).decode()
            desktop = (repo / 'dist' / name).read_bytes().decode()
            result = transfer(original, desktop, sections, digest, name)
            if original == result:
                continue
            run(['node', '--check'], input=result.encode(), check=True)
            changed[prefix + name] = result.encode()
        for name in ('app.html', 'admin.html', 'index.html', 'staff.js'):
            old = ("const androidDownloadVersion='1.3.34'" if name == 'staff.js'
                   else 'name="application-version" content="1.3.34"')
            source = archive.read(prefix + name).decode()
            if source.count(old) != 1:
                raise ValueError('Unexpected previous version in ' + name)
            changed[prefix + name] = source.replace(old, old.replace('1.3.34', '1.3.35')).encode()
    for name in ('app.js', 'command-center.js', 'business-ledger.js', 'budget-planner.js'):
        marker = b'data-due-basis' if name == 'business-ledger.js' else b'due_basis'
        if marker not in changed.get(prefix + name, b''):
            raise ValueError('Missing recurrence changes in ' + name)
    print('Updated', ', '.join(sorted(k.removeprefix(prefix) for k in changed)))
    return changed
