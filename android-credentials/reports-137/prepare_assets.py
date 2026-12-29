"""Assemble the Reports trial for Android, preserving native-specific controls."""
from hashlib import sha256
from subprocess import run
from zipfile import ZipFile

BASE_SHA256 = 'f586bed0af0a1c159a3edc3d0dad7e8838c52ed5a409e0124de649b07c2cec45'
# Source hashes for the 1.3.36 website (d92ee4a3f57e764291c48a2ee5f6d2002ccad852).
# Inverting the shared changes with the corresponding original APK sections must
# recover each old website file exactly. Mobile storage, print/share, sign-in,
# navigation, device locking and notification code stay in their original files.
SHARED = {
    'app.js': ('682e8b586be7e8dcda0c3836f001ec1235d3877d31eef08b49d36981d68abe7d', [
        ("const panel=document.getElementById('workspace-exchange');", 'const workspaceFreshMs'),
        ('function prefetchSection(', "const heading = fullHeader"),
        ('const frameKey = [data.generation', 'main.dataset.workspacePage = section;'),
        ('navigation,scrollTop});\n      }\n    }\n', "if ((detail || section==='Settings') && scope.w.kind"),
        ('function drawWorkspace(', '<button data-export>'),
        ('</button><button data-print>Print / Save PDF', 'const csv = rows.map('),
    ]),
    'workspace-frame.js': ('03013bcd51021d6f3d424c0386f04b67b5eb9e8ee441ff93bc8118efe17846f7', [
        (None, 'function workspaceHeader('),
        ('function workspaceNavLink(', None),
    ]),
    'workspace-billing.js': ('881f817640a461936709595d5bc4b8563d712e91f6e0ec218bf32f0b8c09f717', [
        ('function comparisonTarget(', 'function ownerHistory('),
    ]),
    'payment-export.js': ('9e0b34018c00ec87ce7e0a4993246507aa8701164a476d6d1cff493a342bb0f6', [(None, None)]),
    'plan-comparison.js': ('85774c437b553c9ceb14f05377615f21d85a2c0e795344efb5123f15713eae54', [(None, None)]),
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


def replace_once(source, previous, replacement):
    if source.count(previous) != 1:
        raise ValueError('Unexpected source for ' + previous[:60])
    return source.replace(previous, replacement)


def reports_transport(phone):
    # Revalidate the account at the native handoff, including immediately after
    # writing the temporary share file. A failed second check discards the file.
    text = replace_once(phone,
        '  let printing = false;',
        """  async function requireReport(scope) {
    await requireCustomer(scope);
    if (scope.w.kind==='Personal') {
      if (selectedTab()!=='Reports' || !await globalThis.reportsTrial.authorize(scope)) throw Error(changed);
      await requireCustomer(scope);
      if (selectedTab()!=='Reports') throw Error(changed);
    }
  }

  let printing = false;""")
    text = replace_once(text,
        "await requireCustomer(scope);\n      if (selectedTab() !== 'Reports' &&",
        "await requireReport(scope);\n      if (selectedTab() !== 'Reports' &&")
    text = replace_once(text,
        'return shareCSV(path,csv,()=>requireCustomer(scope));',
        'return shareCSV(path,csv,()=>requireReport(scope));')
    return replace_once(text,
        """      await requireCustomer(scope);
      const w = scope.w;
      if (selectedTab() !== 'Reports' || !['Personal','Family'].includes(w?.kind) || w.plan !== w.kind ||
          w.suspended || !(Date.parse(w.paid_through) > Date.now()) || !active()) throw Error(changed);""",
        """      await requireReport(scope);
      const w = scope.w;
      if (selectedTab() !== 'Reports' || !['Personal','Family'].includes(w?.kind) || w.suspended ||
          (w.kind==='Family' && (w.plan!==w.kind || !(Date.parse(w.paid_through)>Date.now()))) ||
          !active()) throw Error(changed);""")


def prepare(apk, repo):
    changed = {}
    with ZipFile(apk) as archive:
        prefix = 'assets/public/'
        # Android's print listener is already async and delegates to transport.
        # Retain it and check the report at the actual native handoff below.
        if b'await mobileTransport.printReport(data);' not in archive.read(prefix + 'shared.js'):
            raise ValueError('Unexpected Android print handler')
        for name, (digest, sections) in SHARED.items():
            original = archive.read(prefix + name).decode()
            desktop = (repo / 'dist' / name).read_bytes().decode()
            result = transfer(original, desktop, sections, digest, name)
            # A native CSV already checks the server at both file boundaries.
            # Avoid a third request while retaining the local checks and the
            # payment export's fallback for non-native environments.
            if name == 'app.js':
                result = replace_once(result,
                    "if (data.w.kind==='Personal' && !await globalThis.reportsTrial.authorize(data)) return;",
                    "if (data.w.kind==='Personal' && !globalThis.reportsTrial.allowed(data)) return;")
            if name == 'payment-export.js':
                result = replace_once(result,
                    'if (!await globalThis.reportsTrial.authorize(scope) || !active()) return;',
                    'if ((!mobile() && !await globalThis.reportsTrial.authorize(scope)) || !active()) return;')
            if original != result:
                changed[prefix + name] = result.encode()
        for name in ('account-forms.js', 'mobile.js'):
            changed[prefix + name] = (repo / 'android-credentials' / 'web' / name).read_bytes()
        changed[prefix + 'transport.js'] = reports_transport(archive.read(prefix + 'transport.js').decode()).encode()
        for name in ('app.html', 'admin.html', 'index.html', 'staff.js'):
            old = ("const androidDownloadVersion='1.3.36'" if name == 'staff.js'
                   else 'name="application-version" content="1.3.36"')
            source = archive.read(prefix + name).decode()
            changed[prefix + name] = replace_once(source, old, old.replace('1.3.36', '1.3.37')).encode()
    for name, content in changed.items():
        if name.endswith('.js'):
            run(['node', '--check'], input=content, check=True)
    markers = {
        'app.js': b'reportsTrial',
        'workspace-frame.js': b'reportsTrial',
        'workspace-billing.js': b'reportsTrial',
        'plan-comparison.js': b'reportsTrial',
        'payment-export.js': b'reportsTrial',
        'transport.js': b'reportsTrial.authorize(scope)',
        'account-forms.js': b'Reports',
        'mobile.js': b'reportsTrial',
    }
    for name, marker in markers.items():
        if marker not in changed.get(prefix + name, b''):
            raise ValueError('Missing Reports changes in ' + name)
    print('Updated', ', '.join(sorted(k.removeprefix(prefix) for k in changed)))
    return changed
