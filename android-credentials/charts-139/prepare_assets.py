"""Update the shared report charts and navigation in the 1.3.38 phone app."""
from hashlib import sha256
from subprocess import run
from zipfile import ZipFile

BASE_SHA256 = '8c9b490b7aee7466038504a9717a1d8a224c9ef458a77e19244fa1436958a857'
PUBLIC = 'assets/public/'
# The website and APK shared both files on 30a4a429e6094a18fe97bb950ea0712ada73b5b3.
SHARED = {
    'spending-trends.js': 'c13493b726d08a0a25874436530549ec6ba44591c29941c98040dbb08a3f54f8',
    'spending-trends.css': '9185175c14591b36aa9ee02eb153c5d2c040f3e9ec44de348af598fae827ff29'
}
WEB_FRAME_SHA256 = '0153e5849b74b74d293fdbaf83d212393f2c955c9ff53491350275df0887bde0'


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Unrecognised integration point ' + old[:55])
    return text.replace(old, new)


def navigation(phone, web):
    # The mobile header, menu label, device lock and push actions are phone-only.
    # Remove the duplicate shortcut from both sources without replacing the menu.
    shortcut = next(line for line in phone.splitlines(True) if 'data-closure="open"' in line)
    marker = "    (globalThis.mushavoTheme?.control()||'')+\n"
    before = once(web, marker, shortcut + marker)
    if sha256(before.encode()).hexdigest() != WEB_FRAME_SHA256:
        raise ValueError('Unexpected website navigation changes')
    return once(phone, shortcut, '')


def prepare(apk, repo):
    if sha256(apk.read_bytes()).hexdigest() != BASE_SHA256:
        raise ValueError('Use the published 1.3.38 package')
    changed = {}
    with ZipFile(apk) as src:
        for file, expected in SHARED.items():
            name = PUBLIC + file
            if sha256(src.read(name)).hexdigest() != expected:
                raise ValueError('Mismatched source ' + name)
            changed[name] = (repo / 'dist' / file).read_bytes()
            if changed[name] == src.read(name):
                raise ValueError('Missing chart update ' + name)
        name = PUBLIC + 'workspace-frame.js'
        changed[name] = navigation(src.read(name).decode(), (repo / 'dist/workspace-frame.js').read_text()).encode()
        for file in ('index.html', 'app.html', 'admin.html', 'staff.js'):
            previous = ("const androidDownloadVersion='1.3.38'" if file == 'staff.js'
                        else 'name="application-version" content="1.3.38"')
            name = PUBLIC + file
            changed[name] = once(src.read(name).decode(), previous, previous.replace('1.3.38', '1.3.39')).encode()
    for name, body in changed.items():
        if name.endswith('.js'):
            run(['node', '--check'], input=body, check=True)
    print('Updated', ', '.join(sorted(name.removeprefix(PUBLIC) for name in changed)))
    return changed
