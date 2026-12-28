"""Offline 1.3.36 Android overlay. Keep the native app's own code outside shared sections."""
from hashlib import sha256
from subprocess import run
from zipfile import ZipFile

BASE_SHA256 = '90bdc0ea1cd1670b139b6f0916e167136f244084074db06e7c5cf40e38beb5fe'
# SHA-256 of each *original web* file from 750770bf9e90001e68412be850451c32416d1e44.
# The prior phone and desktop implementations differ, e.g. print, proof, auth and phone lock.
# Restoring each shared section of the new website from the pinned original APK must
# reproduce the original website byte for byte. This detects any missing web change
# and any attempt to overwrite a phone-only implementation inside a shared section.
SHARED = {
    'app.js': ('8d6de7aedbd5fe2e81383bca563ddfffd650c93d00940ccfe26bd2f4f28856fb', [
        (None, 'function reminderSettingsUrl('),
        ('function installmentButton(', 'async function loadWorkspaceRates('),
        ('function previousUnpaidOccurrences(', 'const workspaceFreshMs'),
        ('function workspaceCanRecord(', 'function writeWorkspaceScreen('),
        ('function drawWorkspace(', '<button data-export>'),
        ('</button><button data-print>Print / Save PDF', 'const csv = rows.map('),
    ]),
    'command-center.js': ('fd08ddd9b07b3bb999a1e48d009abc9ec32240ed9ab5ca185e81f4f8e950339f', [
        (None, "if ('ccProof' in a)"),
        ('async function commandSave(', None),
    ]),
    'business-ledger.js': ('673727eb14a105f23364544f666d905c6587241cf21490b87ed7b3bfedc00737', [
        (None, 'function loadLegacyRates('),
        ('function snapshot(', 'async function exportReport('),
        ('function auditRole(', None),
    ]),
    'budget-planner.js': ('1521327dd6de17b90657debc5a06795bc8758063dabc8b55ebdc4bae1633485b', [
        (None, 'async function sendFile('),
        ('async function review(', None),
    ]),
    'payment-history.js': ('05b8d3c094c1c2890c96bf489e3757e6fcf637ba482eccec778e579202066d36', [(None, None)]),
    'payment-history.css': ('b241b53937578400fd7a2124442d8546fea711d2636fa125acea2c2a257140d9', [(None, None)]),
    'unsaved-work.js': ('91bc105b2448e7bcc8673463eecb63e51fc4b5be7b27f3830119a23b028706ce', [(None, None)]),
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
            if name.endswith('.js'):
                run(['node', '--check'], input=result.encode(), check=True)
            changed[prefix + name] = result.encode()
        for name in ('app.html', 'admin.html', 'index.html', 'staff.js'):
            old = ("const androidDownloadVersion='1.3.35'" if name == 'staff.js'
                   else 'name="application-version" content="1.3.35"')
            source = archive.read(prefix + name).decode()
            if source.count(old) != 1:
                raise ValueError('Unexpected previous version in ' + name)
            changed[prefix + name] = source.replace(old, old.replace('1.3.35', '1.3.36')).encode()
    markers = {
        'app.js': b'archive_through',
        'command-center.js': b'archived_at',
        'business-ledger.js': b'archive_payment_schedule',
        'budget-planner.js': b'archived_at',
        'payment-history.js': b'reverse_payment',
        'payment-history.css': b'.history-heading',
        'unsaved-work.js': b'reverse-payment',
    }
    for name, marker in markers.items():
        if marker not in changed.get(prefix + name, b''):
            raise ValueError('Missing payment changes in ' + name)
    print('Updated', ', '.join(sorted(k.removeprefix(prefix) for k in changed)))
    return changed
