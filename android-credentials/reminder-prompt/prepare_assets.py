"""Prepare only the reminder prompt overlays for a future Android build.

Run python3 -B android-credentials/reminder-prompt/prepare_assets.py to test
the overlaid JavaScript without writing, signing or changing any APK. Include
--browser on hosts with Chrome to check the phone screen as well. A future
release should also sync the returned phone-policy.js to the web/ phone source
when updating the signed release fixture.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from zipfile import ZipFile

BASE_SHA256 = '2dbc72aee6e4d339a2bb98d35dfcb2646dca0fcc360852f69d42ab1fed271047'
WEB_APP_SHA256 = '7d1d35849d76edbcd98680c02d7d11005c28a0e1f3af17c35263c561030db37f'
PUBLIC = 'assets/public/'


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Unrecognised reminder integration point: ' + old[:60])
    return text.replace(old, new)


def phone_app(phone, web):
    # Preserve Android navigation, sharing, protected storage, push handling
    # and single-tab bill links. Only bring over the prompt and its two hooks.
    before = '  return [...dates].sort();\n}\n'
    end = 'function reminderSettingsUrl(workspaceId) {'
    prompt = web[web.index(before) + len(before):web.index(end)]
    if 'globalThis.reminderPrompt = (() => {' not in prompt:
        raise ValueError('Missing shared reminder prompt')
    leave = '  globalThis.reminderPrompt?.leave();\n'
    visit = "    if (section==='Dashboard') globalThis.reminderPrompt?.visit(scope);\n"
    verify = '    if (verifyReminders) {'
    after = '    const selected = detail && document.querySelector('
    original = phone[phone.index(verify):phone.index(after)]
    updated = web[web.index(verify):web.index(after)]
    base = once(once(once(web, prompt, ''), leave, ''), updated, original)
    if sha256(base.encode()).hexdigest() != WEB_APP_SHA256:
        raise ValueError('Unreviewed website changes outside the reminder prompt')
    # A biometric return may emit visibilitychange while still locked.
    online = "  globalThis.window?.addEventListener?.('online',"
    unlock = "  document.addEventListener('phone-access-ready',()=>{if(page)void check(page);});\n"
    prompt = once(prompt, online, unlock + online)
    # A silent data refresh replaces the scope, even on the same Dashboard.
    # Retain a scheduled wakeup, never carry an old in-flight check across it.
    prompt = once(prompt, 'if(current(s))void check(s);',
                  'if(current(page) && page.key===s.key)void check(page);')
    prompt = once(prompt, '    visit(scope) {', '''    refreshed(scope) {
      if (timer===undefined || !page || page.user!==scope.userId || page.id!==scope.w.id ||
          page.scope.w.owner_id!==scope.w.owner_id || page.scope.w.kind!==scope.w.kind) return;
      page={scope,user:page.user,id:page.id,key:page.key,visit:workspaceVisit};
    },
    visit(scope) {''')
    phone = once(phone, end, prompt + end)
    # live-workspace.js already defers passive updates during open dialogs.
    begin = '  const visit = ++workspaceVisit;'
    phone = once(phone, begin, '  if (!passiveRefresh) ' + leave.lstrip() + begin)
    hook = """    if (section==='Dashboard') {
      if (passiveRefresh) globalThis.reminderPrompt?.refreshed?.(scope);
      else globalThis.reminderPrompt?.visit(scope);
    }
"""
    return once(phone, original, once(updated, visit, hook))


def phone_policy(phone):
    # Android uses an independent account-bound review overlay. Notify the
    # prompt only after a verified acknowledgement or accepted policy read.
    phone = once(phone, '    state=null;', '''    state=null;
    globalThis.reminderPrompt?.reset();''')
    phone = once(phone, '        globalThis.workspacePolicyAccepted?.(s.owner);',
                 '''        globalThis.workspacePolicyAccepted?.(s.owner);
        globalThis.reminderPrompt?.policyReady(s.owner);''')
    return once(phone, 'Date.parse(record.accepted_at))) dismiss(s);',
                '''Date.parse(record.accepted_at))) {
        dismiss(s);
        globalThis.reminderPrompt?.policyReady(s.owner);
      }''')


def prepare(apk, repo):
    if sha256(apk.read_bytes()).hexdigest() != BASE_SHA256:
        raise ValueError('Use the published 1.3.37 package')
    with ZipFile(apk) as src:
        app = src.read(PUBLIC + 'app.js').decode()
        policy = src.read(PUBLIC + 'phone-policy.js').decode()
    return {
        PUBLIC + 'app.js': phone_app(app, (repo / 'dist/app.js').read_text()).encode(),
        PUBLIC + 'phone-policy.js': phone_policy(policy).encode(),
    }


def verify(browser):
    here = Path(__file__).resolve().parent
    repo = here.parents[1]
    apk = repo / 'dist/downloads/Mushavo-Budget-1.3.37.apk'
    overlays = prepare(apk, repo)
    with TemporaryDirectory(dir=here) as root, ZipFile(apk) as src:
        assets = Path(root) / 'dist'
        assets.mkdir()
        for name in src.namelist():
            if name.startswith(PUBLIC) and name.endswith(('.js', '.css')):
                target = assets / Path(name).name
                target.write_bytes(overlays[name] if name in overlays else src.read(name))
                if name in overlays:
                    run(['node', '--check', target], check=True)
        for suite in ['android_activity', 'settings_reminders', 'reminder_prompt']:
            run(['node', repo / 'tests' / (suite + '.cjs'), assets], check=True)
        run(['node', here / 'phone_hooks.cjs', assets], check=True)
        if browser:
            run(['node', repo / 'tests/reminder_prompt_browser.cjs', assets], check=True)


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--browser', action='store_true')
    verify(parser.parse_args().browser)
