'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {Script} = require('node:vm');
const dir = path.join(__dirname,'www');
const source = path.resolve(__dirname,'../dist');
const production = require('../config/production.json');
const {url,key,siteOrigin} = require('../scripts/pages-config.cjs').buildConfig(production,{CF_PAGES:'0'});
assert.equal(siteOrigin, 'https://mushavobudget.com');
const version = require('./package.json').version;
assert.match(version,/^\d+\.\d+\.\d+$/);
const config = {
  appId:'com.mushavobudget.app', appName:'Mushavo Budget', webDir:'www',
  backgroundColor:'#f8fafc', loggingBehavior:'none',
  android:{allowMixedContent:false,webContentsDebuggingEnabled:false,captureInput:false},
  plugins:{SystemBars:{insetsHandling:'native',initialViewportFitValueHint:'contain',style:'LIGHT'}}
};
fs.writeFileSync(path.join(__dirname,'capacitor.config.json'),JSON.stringify(config,null,2)+'\n');
fs.rmSync(dir,{recursive:true,force:true});
fs.mkdirSync(path.join(dir,'assets'), {recursive:true});
const write = (file,value)=>fs.writeFileSync(path.join(dir,file),value);
const read = file=>fs.readFileSync(path.join(dir,file),'utf8');
const styles = ['style','exchange','workspace-content','workspace-nav','spending-trends','payment-export'];
const scripts = ['unsaved-work','runtime','android-release','currency-data','currency-core','currencies','workspace-frame','app','exchange','shared','spending-trends','payment-export'];
// Use separate pages as on the website. Customer event handlers must not react
// to staff forms (e.g. a support ticket's status picker).
const staffStyles = ['style','staff','staff-finance'];
const staffScripts = ['unsaved-work','runtime','android-release','currency-data','currency-core','currencies','plan-comparison','staff','staff-finance','shared'];
const features = ['budget-planner','payment-history','command-center','business-ledger','workspace-billing','cashbook','family-hub','savings-goals'];
for(const file of [...new Set([...styles,...staffStyles,...features,'mushavo','theme'])].map(s=>s+'.css')
  .concat([...new Set([...scripts,...staffScripts,...features,'business-receipts','theme'])].map(s=>s+'.js'),
    ['inter-latin.woff2','inter-OFL.txt','mushavo-budget-wb2.png','mushavo-m-budget.png','mushavo-budget.png'].map(s=>'assets/'+s))) {
  fs.copyFileSync(path.join(source,file),path.join(dir,file));
}
const icon = 'assets/pwa-icon-maskable-512.png';
fs.copyFileSync(path.join(__dirname,icon),path.join(dir,icon));
for (const file of ['mobile.css','mobile.js','staff-proof.js','android-update.css','android-update.js','saved-session.js','live-workspace.js','push.js','push.css','inbox.js','inbox.css','biometric.js','biometric.css','account-forms.js','account-forms.css','account-links.js','phone-policy.css','phone-policy.js']) fs.copyFileSync(path.join(__dirname,file),path.join(dir,file));
write('config.js','window.MUSHAVO_CONFIG=Object.freeze('+JSON.stringify({url,key,siteOrigin})+');\n');
require('./companion.cjs')(dir);
require('./transport.cjs')(dir);

// Adapt the packaged copies only. The website controls account admission,
// staff roles, authenticator challenges, grants, invoices and ticket permissions.
function edit(file,patches) {
  let value=read(file).replaceAll('\r\n','\n');
  for (const [pattern,replacement] of patches) {
    assert.equal(value.match(pattern)?.length,1,'Review mobile integration in '+file+' at '+pattern);
    value=value.replace(pattern,()=>replacement);
  }
  write(file,value);
}
for(const file of ['runtime.js','app.js','cashbook.js','shared.js','staff.js']) {
  write(file,read(file).replaceAll('localStorage','sessionStorage'));
}
edit('runtime.js',[
  [/function setSession\(next\) \{\n/g,"function setSession(next) {\n  if (!next?.appAccess?.customer || next.appAccess.staff_mfa_required || next.user?.id!==session?.user?.id) { window.phonePolicy?.clear(); window.phoneLock?.protect?.(); }\n  if (next?.appAccess?.staff_mfa_required) window.androidInbox?.clear();\n  if (!next || session?.user?.id && next.user?.id !== session.user.id) { window.androidPush?.unlink(session?.access_token); void window.Capacitor?.Plugins?.MushavoProof?.closePdf?.().catch(()=>{}); }\n"],
  [/  session = next;\n/g,"  if (!next || next.user?.id !== session?.user?.id || next.refresh_token !== session?.refresh_token) savedSession.persist(next);\n  session = next;\n"],
  [/  location\.replace\(error\.code === 'account_unavailable' \?/g, "  void savedSession.leave(error.code === 'account_unavailable' ?"],
  [/  const res = await fetch\(backendUrl\(path\), \{/g,"  const res = await fetch(backendUrl(path), {\n    cache:'no-store',credentials:'omit',redirect:'error',"],
  [/    setSession\(\{\.\.\.refreshed, appAccess:previous.appAccess\}\);/g,
    "    setSession({...refreshed, appAccess:previous.appAccess});\n    await savedSession.flush();"],
  [/  if \(candidate\) opts.token = candidate.access_token;/g,
    "  if (candidate) { opts.token = candidate.access_token; if (typeof AbortSignal!=='undefined') opts.signal=AbortSignal.timeout(15000); }"],
  [/  setSession\(\{\.\.\.\(candidate \|\| session\), appAccess:access\}\);/g,
    "  setSession({...(candidate || session), appAccess:access});\n  if (candidate) await savedSession.flush();"],
  [/const nav = [^\n]+\nconst foot = [^\n]+\n/g,''],
  [/    try \{ await post\('\/auth\/v1\/logout', \{\}\); \} catch \{\}\n    setSession\(null\);\n    location.assign\('\/'\);/g,'    await mobileSignOut();'],
  [/if \(result\?\.redirectTo\) location.assign\(result.redirectTo\);/g,'if (result?.redirectTo) location.replace(result.redirectTo);']
]);
edit('account-links.js',[
  [/    dialog\.showModal\(\);/g,"    window.phoneLock?.protect?.();\n    dialog.showModal();"],
  [/    view\.dialog\.remove\(\);/g,"    view.dialog.remove();\n    void window.phoneLock?.capture?.();"]
]);
edit('staff.js',[
  [/const androidDownloadVersion='[0-9.]+';/g,"const androidDownloadVersion='"+version+"';"],
  [/    staffBell\.mount\(\);\n    if \(tab==='Settings'/g, "    staffBell.mount();\n    window.androidPush?.ready();\n    if (tab==='Settings'"],
  [/\+staffBell.preferences\(\)\}/g, "+(window.androidPush?.link('panel')||'')+(window.phoneLock?.link('panel')||'')+staffBell.preferences()}"],
  [/        <div class="staff-account">/g,"        \${window.androidPush?.link('staff')||''}${window.phoneLock?.link('staff')||''}<div class=\"staff-account\">"],
  [/    setSession\(\{\.\.\.session,\.\.\.verified,user:verified.user\|\|session.user\}\);/g,
    "    setSession({...session,...verified,user:verified.user||session.user});\n    await savedSession.flush();"],
  [/    const popup=window\.open\('about:blank','_blank'\);[\s\S]*?    \} catch\(error\) \{ popup\.close\(\); notify\(error\.message\); \}/g,
    "    try { await openStaffProof(view, button); }\n    catch { notify('The payment proof could not be opened. Refresh the invoice and try again.'); }"],
  [/<button type="button" data-staff-authenticator>/g,
    "\${session.appAccess?.customer===true && !session.appAccess?.staff_mfa_required ? '<a href=\"/workspace\">Open my budget</a>' : ''}<button type=\"button\" data-staff-authenticator>"]
]);
edit('workspace-frame.js',[
  [/    '<button type="button" class="rail-action" data-signout>/g, "    (window.androidPush?.link('menu')||'')+(window.phoneLock?.link('menu')||'')+\n    '<button type=\"button\" class=\"rail-action\" data-signout>"],
  [/displayText\(workspaceLabel\(w\)\)\+\n    '<\/strong><small>'/g,
    "displayText(w.kind==='Personal'?'Personal':workspaceLabel(w))+\n    '</strong><small>'"],
  [/data-workspace-menu aria-expanded/g, 'data-workspace-menu aria-label="Menu" aria-expanded']
]);
edit('app.js',[
  [/    main\.innerHTML = heading \+ body;/g,"    main.innerHTML = heading + body;\n    if(ready) window.phonePolicy?.mount(main);"],
  [/    '<\/main><\/div>'\+\(business\?workspaceBottomBar\(section\):''\)\+'<\/div>';\n/g,
    "    '</main></div>'+(business?workspaceBottomBar(section):'')+'</div>';\n  if(ready) window.phonePolicy?.mount(document.getElementById('workspace-content'));\n"],
  [/    recordWorkspaceVisit\(scope\);/g,"    recordWorkspaceVisit(scope);\n    void window.phoneLock?.capture?.();\n    window.androidPush?.ready();"],
  [/\+account\+reminders\+/g,"+account+(window.androidPush?.link('settings')||'')+(window.phoneLock?.link('settings')||'')+reminders+"],
  [/if \(!access.customer\) \{ data = null; location.replace\('\/admin'\); return; \}/g,
    "if (!access.customer || access.staff_mfa_required) { data = null; location.replace('/admin.html'); return; }"],
  [/ target="_blank" rel="noopener">Open email reminder settings \(new tab\)/g,'>Open email reminder settings'],
  [/  const main = document.getElementById\('workspace-content'\);\n  const frameKey/g,
    "  updatePhoneBar(section);\n  const main = document.getElementById('workspace-content');\n  const frameKey"],
  [/'<\/main><\/div>'\+\(business\?workspaceBottomBar\(section\):''\)/g,
    "'</main></div>'+(business?workspaceBottomBar(section):phoneBar(section))"]
]);
function documentShell(styles, scripts) {
  return [
  '<!doctype html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=contain,interactive-widget=resizes-content">',
  '<meta name="referrer" content="no-referrer">',
  '<meta name="theme-color" content="#F8FAFC">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; connect-src '+url+'; font-src \'self\'; img-src \'self\' data: blob:; object-src \'none\'; frame-src \'none\'; base-uri \'none\'; form-action \'none\'">',
  '<meta name="application-version" content="'+version+'"><title>Mushavo Budget</title>',
  '<link rel="preload" href="/assets/inter-latin.woff2" as="font" type="font/woff2" crossorigin>',
  '<script src="/theme.js"></script>',
  ...[...styles,'mobile','mushavo','android-update','push','inbox','biometric','theme','account-forms','phone-policy'].map(name=>'<link rel="stylesheet" href="/'+name+'.css">'),
  '</head><body class="android-pilot"><div id="connection" role="status" hidden>Offline · Reconnect to continue</div>',
  '<div id="app"></div><dialog id="dialog" aria-labelledby="dialog-title"></dialog>',
  '<div id="toast" role="status" aria-live="polite" aria-atomic="true"></div>',
  ...['config',...scripts,'transport','android-update','saved-session','biometric',...(scripts.includes('app')?['live-workspace','phone-policy']:[]),'inbox','push','account-forms','account-links','mobile'].map(name=>'<script src="/'+name+'.js"></script>'),
  '</body></html>'
  ].join('\n');
}
for(const entry of ['index.html','app.html']) write(entry,documentShell(styles,scripts));
write('admin.html',documentShell(staffStyles,[...staffScripts,'staff-proof']));
for(const file of fs.readdirSync(dir).filter(name=>name.endsWith('.js'))) {
  const code=read(file);
  new Script(code,{filename:file});
  assert.doesNotMatch(code,/service_role|sb_secret_|localStorage|\/pricing\b|data-phone-web|serviceWorker\.register|window\.open\(/i,file);
  if (file!=='workspace-billing.js') assert.doesNotMatch(code,/billing_submit|billing_quote|request_payment_instructions/i,file);
  if (file!=='shared.js') assert.doesNotMatch(code,/submit_invoice/i,file);
}
console.log('Built separate customer and staff screens with shared sign-in and the public Mushavo client configuration.');
