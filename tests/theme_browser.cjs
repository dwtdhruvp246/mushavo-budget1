'use strict';

// Use local application styles and anonymous controls. No account or network.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');

function exercise() {
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const output=document.getElementById('result');
  const picker=document.querySelector('.auth [data-theme-picker]');
  const root=document.documentElement;
  const luminance=css=>{
    const [r,g,b]=css.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255)
      .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  };
  function verifyDark(element) {
    const style=getComputedStyle(element);
    const foreground=luminance(style.color);
    let current=element;
    while(current && getComputedStyle(current).backgroundColor==='rgba(0, 0, 0, 0)') current=current.parentElement;
    const background=luminance(getComputedStyle(current).backgroundColor);
    const ratio=(foreground+.05)/(background+.05);
    check(ratio>=4.5,(element.className||element.id||element.tagName)+' has dark-mode contrast '+ratio.toFixed(2));
  }
  const set=value=>{
    picker.value=value;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  };
  try {
    check(picker && picker.options.length===3,'Sign-in is missing an appearance option');
    const nav=document.querySelector('.staff-sidebar nav');
    nav.innerHTML=window.mushavoTheme.control();
    const second=nav.querySelector('select');
    const form=document.querySelector('.auth input');
    form.value='Unsubmitted';
    set('dark');
    check(root.dataset.theme==='dark' && second.value==='dark','Dark mode did not reach every picker');
    check(document.querySelector('meta[name="theme-color"]').content==='#0b171f','Toolbar colour did not change');
    check(second.offsetHeight>=44 && nav.scrollWidth<=nav.clientWidth+1,'Narrow menu picker does not fit');
    document.querySelectorAll('[data-contrast],[data-theme-picker]').forEach(verifyDark);
    set('light');
    check(root.dataset.theme==='light' && second.value==='light','Manual light mode was ignored');
    check(luminance(getComputedStyle(form).backgroundColor)>.75,'Input is still dark');
    set('device');
    const appearance=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
    check(root.dataset.theme===appearance && second.value==='device','Device mode did not resume');
    check(document.querySelector('.auth input')===form && form.value==='Unsubmitted','Theme change replaced the draft');
    output.textContent='passed';
  } catch(e) {output.textContent=e.message;}
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to a local Chrome executable.');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'appearance-check-'));
try {
  const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  const withAndroid=fs.existsSync(path.join(__dirname,'../mobile/build.cjs'));
  const styles=['dist/style','dist/public','dist/workspace-content','dist/workspace-nav','dist/command-center',
    'dist/cashbook','dist/spending-trends','dist/savings-goals','dist/staff','dist/staff-finance',
    ...(withAndroid?['mobile/mobile']:[]),'dist/mushavo',
    ...(withAndroid?['mobile/push','mobile/inbox','mobile/biometric']:[]),'dist/theme'];
  const file=path.join(tmp,'index.html');
  fs.writeFileSync(file,`<!doctype html><html><head><meta charset="utf-8"><meta name="theme-color" content="#00806B">
    <script>${read('dist/theme.js')}</script>
    ${styles.map(file=>'<style>'+read(file+'.css')+'</style>').join('')}
    <style>* {transition:none!important}</style></head><body data-surface="auth">
    <div id="app">
      <section class="auth" data-contrast><form class="fields"><input data-contrast>
      <button type="submit" class="primary" data-contrast>Sign in</button></form></section>
      <div class="workspace-screen"><main class="workspace-content">
        <section class="cc-screen"><div class="cc-group" data-contrast>Due soon</div></section>
        <section id="cashbook-ledger"><div class="cb-row"><span class="cb-out" data-contrast>Cash Out</span></div></section>
        <section class="sg"><p class="sg-status late" data-contrast>Late</p></section>
      </main></div>
      <div class="staff-app">
        <aside class="staff-sidebar"><nav style="display:grid;width:210px"></nav></aside>
        <section class="staff-panel" data-contrast>Invoices
          <span class="staff-invoice-status" data-status="Approved" data-contrast>Approved</span>
          <span class="staff-invoice-status" data-status="Declined" data-contrast>Declined</span>
        </section>
      </div>
    </div>
    ${withAndroid?`<dialog open id="mb-push"><p data-contrast>Phone notifications</p></dialog>
    <dialog open id="mb-inbox" data-contrast>Inbox</dialog>
    <dialog open id="mb-biometric"><p class="mb-lock-warning" data-contrast>App lock</p></dialog>`:''}
    <output id="result">pending</output>
    <script>document.addEventListener('DOMContentLoaded',${exercise.toString()});</script></body></html>`);
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
    '--disable-background-networking','--user-data-dir='+path.join(tmp,'profile'),
    '--window-size=390,900','--virtual-time-budget=2000','--dump-dom',pathToFileURL(file).href],
    {encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024});
  assert.equal(result.status,0,result.error?.message||result.stderr);
  const output=/<output id="result">([^<]*)<\/output>/.exec(result.stdout)?.[1];
  assert.equal(output,'passed','Appearance in Chrome: '+output);
  console.log('Appearance picker, draft retention, menu layout and dark-mode contrast passed in Chrome.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
