"""Build the browser handoff on the verified Android 1.3.39 client."""
from hashlib import sha256
from pathlib import Path
from subprocess import run
from zipfile import ZipFile

BASE_SHA256 = '62f8a910bc228d167113120ee23c884a4238df88f48f0a7559ae568956997554'
PUBLIC = 'assets/public/'


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Unexpected integration point ' + old[:70])
    return text.replace(old, new)


def span(text, first, last):
    if text.count(first) != 1:
        raise ValueError('Unexpected block start ' + first)
    start = text.index(first)
    return text[start:text.index(last, start + len(first))]


def live_workspace(phone):
    bridge = Path(__file__).with_name('phone-checkout.js').read_text()
    phone = once(phone, '  function resume() { paused = false; refreshWorkspaceDay(); signal(); }',
                 '\n'.join('  '+line if line else '' for line in bridge.splitlines()))
    return once(phone, '      if (!changed && target === section',
                '''      const returned=checkout?.returned && checkoutScope(scope);
      if (returned) checkout=null;
      if (!returned && !changed && target === section''')


def shared(phone):
    # Remove the obsolete inline draft reference form as well as its submit
    # operation. Renewal, seat and invoice actions use the billing feature.
    for prefix in ("if('invoice'in a)modal(", "invoice:()=>rpc('submit_invoice',"):
        line, = (line for line in phone.splitlines(True) if line.startswith(prefix))
        phone = once(phone, line, '')
    return phone


def billing(phone, web):
    # Retain the phone-only schedule checks, owner guards and private document
    # handlers. All handoff controls come from the same source as the website.
    def keep(source, start, end):
        return once(source, span(source, start, end), span(phone, start, end))

    web = once(web, 'return {...summary,prices,invoices:null,', 'return {...summary,id,prices,invoices:null,')
    web = once(web, span(web,'  function freePanel(d)', '  function comparisonTarget('),
               span(phone, '  const changingSchedules=', '  function comparisonTarget('))
    web = keep(web, "    if(action==='remove-item' || action==='confirm-remove')", "    if(action==='requote'")
    web = keep(web, "      if(action==='proof')", '      return;\n    }')
    web = keep(web, "      if(f.matches('[data-billing-free]'))", '      } else await submit(')
    web = once(web, "if(!d?.billing || !d.w)return '';",
               "if(!d?.billing || !d.w || d.billing.id!==d.w.id || d.userId!==session?.user?.id)return '';")
    # A missing native plugin must fail closed. This APK can open the
    # selection dialog but cannot instantiate the web payment page.
    web = once(web, span(web, '  const onPhone=', '  const useCheckout='),
               '  const onPhone=()=>true;\n')
    web = keep(web, '  const current = (i,f) =>', '  const quoteArgs=')
    web = once(web, '    owned(data.w) && data.userId===i.userId',
               '    i.forward===true && !i.checkout && owned(data.w) && data.userId===i.userId')
    web = once(web, '    d.billing=b;',
               "    if(b.id!==d.w.id || b.role!=='Owner' || d.userId!==subject || !owned(d.w))return;\n    d.billing=b;")
    web = once(web, "      (owner?button('Submit payment'",
               """      '<div class="bl-actions">'+(owner?button('Submit payment'""")
    web = once(web, """true):'')+'</header>'+
      selected(d)""",
               """true):'')+
      button('Refresh status','refresh')+'</div></header>'+
      selected(d)""")
    for marker in ("if(i.forward)return startCheckout(i,f);", "await globalThis.phoneCheckout.open(id);",
                   "rpc('start_browser_checkout',args)", "if(onPhone())throw Error(", "|| onPhone() ||",
                   "button('Resume payment','resume-invoice'", "if(!i || !current(i,f))return;"):
        if marker not in web:
            raise ValueError('Missing checkout guard ' + marker)
    return web


def prepare(apk, repo):
    if sha256(apk.read_bytes()).hexdigest() != BASE_SHA256:
        raise ValueError('Use the published 1.3.39 package')
    changed = {}
    with ZipFile(apk) as src:
        def put(name, text):
            if text.encode() != src.read(PUBLIC+name):
                changed[PUBLIC+name] = text.encode()

        def read(name):
            return src.read(PUBLIC + name).decode()

        put('workspace-billing.js',billing(read('workspace-billing.js'),(repo/'dist/workspace-billing.js').read_text()))
        put('workspace-billing.css',(repo/'dist/workspace-billing.css').read_text())
        put('shared.js', shared(read('shared.js')))
        put('live-workspace.js', live_workspace(read('live-workspace.js')))
        for file in ('index.html', 'app.html', 'admin.html', 'staff.js'):
            previous = ("const androidDownloadVersion='1.3.39'" if file == 'staff.js'
                        else 'name="application-version" content="1.3.39"')
            put(file, once(read(file), previous, previous.replace('1.3.39', '1.3.40')))
    for name, body in changed.items():
        if name.endswith('.js'):
            run(['node', '--check'], input=body, check=True)
    print('Updated', ', '.join(sorted(name.removeprefix(PUBLIC) for name in changed)))
    return changed
