#!/usr/bin/env python3
"""Prepare a deterministic asset overlay for Mushavo 1.3.34 from the signed 1.3.33 download.

Requires only the verified original APK and the current website checkout. Never signs,
publishes, or touches native binaries. Keep signing separate from this step.
"""
import argparse
import hashlib
import json
import pathlib
import subprocess
import zipfile

Path = pathlib.Path
BASE_SHA256 = '748cc43e6cd7d352738d6b6827bb75245936bf17e77080a3ca52f7fea3e60c55'
USAGE = 'Web and Android 1.3.34 activity can lag by about a minute. Earlier Android versions report only workspace page loads.'


def replace(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f'Expected a single source anchor: {old[:64]}')
    return source.replace(old, new)


def section(source, first, last):
    if source.count(first) != 1:
        raise ValueError(f'Expected a unique start: {first}')
    a = source.index(first)
    return source[a:source.index(last, a + len(first))]


def transfer(original, reference, start, end, new_start=None):
    return replace(original, section(original, start, end), section(reference, new_start or start, end))


def upgrade_app(app, web):
    app = transfer(app, web, 'let workspaceVisit = 0;', 'function isWorkspaceRoute(')
    # Android can refresh a view in response to a push, reconnection or plan deadline.
    # Track the new settled visit for later user input, without counting the redraw.
    app = replace(app, 'function recordWorkspaceVisit(scope) {',
                  'function recordWorkspaceVisit(scope,passiveRefresh=false) {')
    app = replace(app, '  reportWorkspaceActivity();\n}\n\n// The opening visit',
                  '  if (!passiveRefresh) reportWorkspaceActivity();\n}\n\n// The opening visit')
    app = replace(app, 'session.appAccess?.customer===false || data?.userId',
                  'session.appAccess?.customer===false || session.appAccess?.staff_mfa_required || data?.userId')
    app = replace(app, 'function showWorkspaceSection({refresh = false,',
                  'function showWorkspaceSection({passiveRefresh = false, refresh = false,')
    app = replace(app, 'return showWorkspaceSection({refresh:true,navigation,scrollTop});',
                  'return showWorkspaceSection({passiveRefresh,refresh:true,navigation,scrollTop});')
    app = replace(app, '    recordWorkspaceVisit(scope);',
                  '    recordWorkspaceVisit(scope,passiveRefresh);')
    app = replace(app, 'function workspace() {',
                  'function workspace({passiveRefresh=false}={}) {')
    app = replace(app, 'return showWorkspaceSection({refresh:true});',
                  'return showWorkspaceSection({refresh:true,passiveRefresh});')
    # The native app can signal visibility before the lock is cleared. Handle
    # the app's own event only through the same session, lock and view guards.
    anchor = "window.addEventListener?.('online',onWorkspaceActivity);"
    app = replace(app, anchor, anchor + """
// The WebView may already be visible when Android finishes the unlock check.
document.addEventListener('phone-access-ready',reportWorkspaceActivity);""")
    return app


def upgrade_staff(staff, web):
    # Keep mobile-specific session storage, phone lock, push and private proof viewing.
    staff = transfer(staff, web, 'function activityPeriod(', 'function workQueues(', 'const activityPeriods=')
    staff = transfer(staff, web, 'function staffRecordDate(', 'function staffPriceTitle(', 'const staffHarareTime =')
    staff = transfer(staff, web, 'function staffWorkspaceDetail(', 'function staffInvoiceHistory(')
    staff = transfer(staff, web, "  if(!event.target.matches?.('select[data-period]')", '\n});')
    if USAGE not in staff:
        staff = replace(staff, 'Web activity can lag by about a minute. Android 1.3.33 reports only workspace page loads.', USAGE)
    return replace(staff, "const androidDownloadVersion='1.3.33';", "const androidDownloadVersion='1.3.34';")


def prepare(apk, repo, out):
    if hashlib.sha256(apk.read_bytes()).hexdigest() != BASE_SHA256:
        raise ValueError('The input must be the verified Mushavo Budget 1.3.33 APK')
    web = lambda name: (repo / 'dist' / name).read_text(encoding='utf8')
    with zipfile.ZipFile(apk) as z:
        read = lambda name: z.read('assets/public/' + name).decode('utf8')
        sources = {}
        for name in ('app.html', 'admin.html', 'index.html'):
            sources[name] = replace(read(name), 'name="application-version" content="1.3.33"',
                                   'name="application-version" content="1.3.34"')
        sources['app.js'] = upgrade_app(read('app.js'), web('app.js'))
        live = replace(read('live-workspace.js'), 'await showWorkspaceSection();',
                       'await showWorkspaceSection({passiveRefresh:true});')
        sources['live-workspace.js'] = replace(live, 'return await workspace();',
                                              'return await workspace({passiveRefresh:true});')
        sources['staff.js'] = upgrade_staff(read('staff.js'), web('staff.js'))
        sources['staff.css'] = web('staff.css')
        if 'container-type: inline-size' not in sources['staff.css']:
            raise ValueError('Expected staff.css with the updated date axis')
        sources['account-forms.js'] = replace(read('account-forms.js'),
            "terms:'2026-12-24.1',privacy:'2026-12-24.1'", "terms:'2026-12-24.1',privacy:'2026-12-26.1'")
        policy = transfer(read('phone-policy.js'), web('policy-review.js'),
                          '  function summary(', '  function canManage(')
        if "privacy!=='2026-12-26.1'" not in policy:
            raise ValueError('Missing the active-day disclosure')
        # Only a verified receipt from this explicit action can enable the
        # immediate first active day. The visit helper validates visibility,
        # the session, the workspace and the current Android lock state again.
        sources['phone-policy.js'] = replace(policy, "        notify('Agreement recorded.');",
            """        notify('Agreement recorded.');
        globalThis.workspacePolicyAccepted?.(s.owner);""")
    assets = out / 'assets' / 'public'
    android = out / 'android-credentials' / 'web'
    assets.mkdir(parents=True, exist_ok=True)
    android.mkdir(parents=True, exist_ok=True)
    digests = {}
    for name, source in sorted(sources.items()):
        data = source.encode('utf8')
        if name.endswith('.js'):
            subprocess.run(['node', '--check'], input=data, check=True)
        (assets / name).write_bytes(data)
        if name in ('account-forms.js', 'phone-policy.js'):
            (android / name).write_bytes(data)
        digests['assets/public/' + name] = hashlib.sha256(data).hexdigest()
    (out / 'asset-digests.json').write_text(json.dumps(digests,indent=2,sort_keys=True)+'\n')
    print('Prepared %d assets for 1.3.34' % len(sources))


if __name__ == '__main__':
    here = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', type=Path, default=here.parent / 'base.apk')
    parser.add_argument('--repo', type=Path, default=here.parents[1] / 'src')
    parser.add_argument('--out', type=Path, default=here / 'out')
    args = parser.parse_args()
    prepare(args.apk, args.repo, args.out)
