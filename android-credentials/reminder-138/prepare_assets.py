"""Build 1.3.38 reminder screens while preserving the 1.3.37 phone integrations."""
from hashlib import sha256
from pathlib import Path
from runpy import run_path
from subprocess import run
from zipfile import ZipFile

# Use the same Android-specific hooks tested during the private review.
prompt = run_path(str(Path(__file__).resolve().parents[1] / 'reminder-prompt' / 'prepare_assets.py'))
BASE_SHA256 = prompt['BASE_SHA256']
PUBLIC = prompt['PUBLIC']
once = prompt['once']

# Prior web source on 997b7575908279d1efd7f7ce393c0000bda03c1b.
WEB_PLANNER_SHA256 = '3ff81b263ef440761ec1a5d00896e4c7bc3a12a8ee8ad82a34225f2e5b8b8a04'


def planner(phone, web):
    first = '  const reminderRegions='
    end = 'async function forecast('
    original = phone[phone.index(first):phone.index(end)]
    updated = web[web.index(first):web.index(end)]
    # The Android statement importer uses native transport. Copy just the
    # shared reminder block, and fail if the website changed elsewhere.
    prior = once(web, updated, original)
    if sha256(prior.encode()).hexdigest() != WEB_PLANNER_SHA256:
        raise ValueError('Check changes outside the reminder time-zone picker')
    if 'reminder_zone_offsets' not in updated or 'GMT' not in updated:
        raise ValueError('Time-zone labels missing from the reminder picker')
    adapted = once(phone, original, updated)
    if 'mobileTransport.importStatement(' not in adapted:
        raise ValueError('Missing Android statement import')
    return adapted


def prepare(apk, repo):
    changed = prompt['prepare'](apk, repo)
    if changed[PUBLIC + 'phone-policy.js'] != (repo / 'android-credentials/web/phone-policy.js').read_bytes():
        raise ValueError('Phone policy hooks differ from the reviewed source')
    with ZipFile(apk) as src:
        name = PUBLIC + 'budget-planner.js'
        changed[name] = planner(src.read(name).decode(), (repo / 'dist/budget-planner.js').read_text()).encode()
        for file in ('index.html', 'app.html', 'admin.html', 'staff.js'):
            previous = ("const androidDownloadVersion='1.3.37'" if file == 'staff.js'
                        else 'name="application-version" content="1.3.37"')
            name = PUBLIC + file
            changed[name] = once(src.read(name).decode(), previous, previous.replace('1.3.37', '1.3.38')).encode()
    for name, body in changed.items():
        if name.endswith('.js'):
            run(['node', '--check'], input=body, check=True)
    print('Updated', ', '.join(sorted(name.removeprefix(PUBLIC) for name in changed)))
    return changed
