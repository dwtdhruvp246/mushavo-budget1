'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(fs.readFileSync('dist/android-release.js','utf8'), {window});
const {validVersion,compare,validUrl,urls} = window.BudgetRelease;
for (const version of ['0.0.0','1.3.10','9999.9999.9999']) assert.ok(validVersion(version));
for (const bad of [null,1,{},['1.0.1'],'1.09.0','-1.0.0','1.2.3.4','10000.1.0','1.0.0b','1.0.0\n','1.1',' 1.1.1']) {
  assert.equal(validVersion(bad),false);
  assert.equal(urls(bad).length,0);
  assert.ok(Number.isNaN(compare('1.1.1',bad)));
}
assert.ok(compare('1.3.10','1.3.9')>0);
assert.ok(compare('1.9.10','1.10.0')<0);
assert.ok(compare('2.0.0','1.9999.9999')>0);
assert.equal(compare('1.3.4','1.3.4'),0);
const version = '1.3.6';
const official = ['https://mushavobudget.com/downloads/Mushavo-Budget-1.3.6.apk',
  'https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v1.3.6/Mushavo-Budget-1.3.6.apk'];
assert.deepEqual([...urls(version)], official);
for (const link of official) {
  assert.ok(validUrl(link,version));
  assert.equal(validUrl(link,'1.3.5'),false);
  for (const unsafe of [[link],link+'#fragment',link+'?next=other',link+'\n',link.replace('.com/','.com.example/'),
    link.replace('.com/','.com@other.example/'),link.replace('https:', 'http:'),link.replace('1.3.6','1.3.7')]) {
    assert.equal(validUrl(unsafe,version),false);
  }
}

// Controls 10–24, 41–47, 51, 58–59, 65–76 and 119. The first Back press
// inside an editor preview returns to its draft. Ordinary dialog and device
// lock guards must still run for non-preview screens.
function verifyPlanBack(script) {
  const handler=script.slice(script.indexOf('function phoneBack('),script.indexOf('function showNetworkState('));
  const events=[];
  let preview=true, dirty=true, locked=false, policy=false;
  const context=vm.createContext({
    leaving:false, savedSession:{operating:false}, nativeApp:{minimizeApp(){events.push('minimise');}},
    document:{querySelector:()=>policy},window:{phoneLock:{blocked:()=>locked,back:()=>false}},
    planEditor:{back(){if (!preview) return false;preview=false;events.push('return to draft');return true;}},
    dlg:{open:true,querySelector:()=>null,close(){events.push('close');}},
    unsavedWork:{canDismiss(dlg,phone){assert.equal(phone,true);events.push('guard');return !dirty;}}
  });
  const back=vm.runInContext(handler+'\nphoneBack',context);
  locked=true;back({});locked=false;policy=true;back({});policy=false;
  assert.deepEqual(events,['minimise']);
  back({});
  assert.deepEqual(events,['minimise','return to draft'],'Android Back should leave preview without discarding changes');
  back({});
  assert.deepEqual(events,['minimise','return to draft','guard']);
  delete context.planEditor;
  dirty=false;back({});
  assert.deepEqual(events,['minimise','return to draft','guard','guard','close']);
}
verifyPlanBack(fs.readFileSync('android-credentials/web/mobile.js','utf8'));

// Compare the website with the latest published, signed app. A phone build
// can be ahead while it is being tested. Saved update notices are independent.
const releases = require('./android-releases.json');
const versions = Object.keys(releases);
assert.ok(versions.length && versions.every(validVersion), 'Invalid published Android version');
const newest = versions.sort(compare).at(-1);
const filename = v => 'Mushavo-Budget-'+v+'.apk';
const hosted = fs.readdirSync('dist/downloads').filter(name=>name.endsWith('.apk'));
assert.deepEqual(hosted.sort(),versions.map(filename).sort(),
  'Every hosted APK needs a matching signed release digest');
for (const v of versions) {
  const file='dist/downloads/'+filename(v);
  const digest=require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  assert.equal(digest,releases[v],'The published APK must match the signed '+v+' release');
}
const heading = fs.readFileSync('README.md','utf8').split(/\r?\n/,1)[0];
assert.equal(heading,'# Mushavo Budget '+newest,'Website version must match the newest signed Android download');
const staff = fs.readFileSync('dist/staff.js','utf8');
assert.equal(staff.match(/const androidDownloadVersion\s*=\s*'([^']+)'/)?.[1],newest,
  'Super Admin download must match the newest signed Android release');
const tag = '<meta name="application-version" content="'+newest+'">';
for (const route of ['workspace','v1','admin']) {
  assert.ok(fs.readFileSync('dist/'+route+'/index.html','utf8').includes(tag),
    'Rebuild the website to publish '+newest+' on /'+route);
}
// The Linux release runner can read the actual packaged screens, including
// the installed version used by the update prompt. Keep local builds Node-only.
if (process.env.GITHUB_ACTIONS==='true') {
  const {execFileSync}=require('node:child_process');
  for (const screen of ['index','app','admin']) {
    const html=execFileSync('unzip',['-p','dist/downloads/'+filename(newest),
      'assets/public/'+screen+'.html'],{encoding:'utf8'});
    assert.ok(html.includes(tag),'The signed Android '+screen+' screen must report '+newest);
  }
}
console.log('Website menus and Super Admin download match signed Android '+newest+'.');

// Exercise the signed package separately from the website. Only public files
// are verified here. CI never receives the Android signing material.
if (process.env.GITHUB_ACTIONS==='true') {
  const {execFileSync}=require('node:child_process');
  const path=require('node:path'),os=require('node:os');
  const buildTools=path.join(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT,'build-tools');
  const selected=fs.readdirSync(buildTools).filter(validVersion).sort(compare).at(-1);
  const sdk=(tool,args)=>execFileSync(path.join(buildTools,selected,tool),args,{encoding:'utf8'});
  const apk='dist/downloads/'+filename(newest);
  const manifest=file=>sdk('aapt',['dump','badging',file]).split('\n')[0];
  const id=row=>row.match(/name='([^']+)'/)[1];
  const code=row=>Number(row.match(/versionCode='(\d+)'/)[1]);
  const signer=file=>{
    const result=sdk('apksigner',['verify','--verbose','--print-certs',file]);
    for(const v of [2,3])assert.ok(result.includes('Verified using v'+v+' scheme (APK Signature Scheme v'+v+'): true'));
    // Read the verified v2 signer directly, independent of SDK log wording.
    const b=fs.readFileSync(file),end=b.lastIndexOf(Buffer.from('504b0506','hex'));
    const cd=b.readUInt32LE(end+16);
    assert.equal(b.subarray(cd-16,cd).toString(),'APK Sig Block 42');
    let at=cd-Number(b.readBigUInt64LE(cd-24));
    while(at<cd-24){
      const len=Number(b.readBigUInt64LE(at));
      assert.ok(len>=4&&at+8+len<=cd-24);
      if(b.readUInt32LE(at+8)===0x7109871a){
        let offset=at+12;
        const next=()=>{const size=b.readUInt32LE(offset);offset+=4;return size;};
        const list=next(),single=next();
        assert.equal(single+4,list,'Expected a single APK signer');
        next(); // signed data
        const digests=next();offset+=digests;
        next(); // certificate chain
        const size=next();
        const x509=new (require('node:crypto').X509Certificate)(b.subarray(offset,offset+size));
        return x509.fingerprint256.replaceAll(':','').toLowerCase();
      }
      at+=8+len;
    }
    assert.fail('Missing Android v2 signing certificate');
  };
  const previous='dist/downloads/'+filename(versions.at(-2));
  const fresh=manifest(apk),prior=manifest(previous);
  assert.equal(id(fresh),id(prior));
  assert.ok(code(fresh)>code(prior)&&fresh.includes("versionName='"+newest+"'"));
  const current=signer(apk);
  assert.equal(current,signer(previous));
  const link=JSON.parse(fs.readFileSync('dist/.well-known/assetlinks.json','utf8')).find(i=>i.target.package_name===id(fresh));
  assert.ok(link.target.sha256_cert_fingerprints.some(v=>v.replaceAll(':','').toLowerCase()===current));
  const relation='delegate_permission/common.get_login_creds';
  assert.ok(link.relation.includes(relation) && link.relation.includes('delegate_permission/common.handle_all_urls'));
  const associations=JSON.parse(fs.readFileSync('dist/.well-known/assetlinks.json','utf8'));
  assert.deepEqual(associations.filter(x=>x.relation.includes(relation)).map(x=>x.target),[
    link.target,{namespace:'web',site:'https://mushavobudget.com'}
  ]);
  assert.deepEqual(link.target.sha256_cert_fingerprints.map(v=>v.replaceAll(':','').toLowerCase()),[current]);
  const tree=sdk('aapt',['dump','xmltree',apk,'AndroidManifest.xml']);
  for(const field of ['asset_statements','androidx.credentials.CREDENTIAL_PROVIDER_KEY',
      'androidx.credentials.playservices.CredentialProviderPlayServicesImpl',
      'androidx.credentials.playservices.CredentialProviderMetadataHolder',
      'androidx.credentials.playservices.HiddenActivity','androidx.credentials.playservices.IdentityCredentialApiHiddenActivity'])
    assert.ok(tree.includes(field),'Missing manifest declaration '+field);
  const payload=f=>execFileSync('unzip',['-p',apk,f],{maxBuffer:16*1024*1024});
  const plugin='com.mushavobudget.app.MushavoPasswords';
  assert.equal(JSON.parse(payload('assets/capacitor.plugins.json')).filter(p=>p.classpath===plugin).length,1);
  const dex=payload('classes3.dex');
  assert.equal(require('node:crypto').createHash('sha256').update(dex).digest('hex'),
    '80b47489bb68c51db4a55a3305160e1971ef8a0e075e7be90083f1de8d908ef9',
    'The plugin must match the verified SDK build');
  assert.ok(dex.includes('L'+plugin.replaceAll('.','/')+';'));
  assert.ok(dex.includes('Landroidx/credentials/CredentialManager;'));
  const statement='https://mushavobudget.com/.well-known/assetlinks.json';
  const table=payload('resources.arsc');
  assert.ok(table.includes(statement)||table.includes(Buffer.from(statement,'utf16le')));
  console.log('Credential Manager, app and web associations, and release fingerprint verified.');
  sdk('zipalign',['-c','-P','16','4',apk]);
  console.log('Android SDK verified package identity, version increase, signing certificate continuity, v2/v3 signatures and alignment for '+newest);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'business-apk-'));
  try {
    fs.mkdirSync(path.join(root,'tests'));
    fs.mkdirSync(path.join(root,'dist'));
    for(const file of ['mobile.js','account-forms.js','account-links.js','mobile.css','phone-policy.js','phone-policy.css','biometric.js','biometric.css']){
      const bytes=payload('assets/public/'+file);
      assert.ok(bytes.equals(fs.readFileSync(path.join('android-credentials','web',file))),'Stale APK '+file);
      fs.writeFileSync(path.join(root,'dist',file),bytes);
    }
    verifyPlanBack(payload('assets/public/mobile.js').toString());
    if(compare(newest,'1.3.41')>=0){
      // Match every source used in the account release to the actual signed package.
      for(const file of fs.readdirSync('android-credentials/web')){
        const packaged=payload('assets/public/'+file);
        assert.ok(packaged.equals(fs.readFileSync(path.join('android-credentials/web',file))), 'Mismatched phone asset '+file);
        if(file.endsWith('.js'))new vm.Script(packaged.toString(),{filename:file});
      }
    }
    if(compare(newest,'1.3.45')>=0){
      if(compare(newest,'1.4.0')>=0){
        const team=src=>src.slice(src.indexOf('function companyInvitationStatus('),src.indexOf('function proofButton('));
        const mobile=payload('assets/public/shared.js').toString();
        const web=fs.readFileSync('dist/shared.js','utf8');
        assert.ok(team(web).includes('resend_company_invitation')&&team(web).includes('create_company_invitation'));
        assert.equal(team(mobile),team(web),'Signed APK invitation controls differ from website');
        assert.ok(!mobile.includes("invite:()=>post(q('invites')"));
        console.log('Signed APK and website Team workflows match.');
      }
      // The phone uses session storage and refreshes the ledger on native resume.
      // All other Cashbook behaviour and styling must match the website exactly.
      const web=fs.readFileSync('dist/cashbook.js','utf8');
      const start=web.indexOf('// A user can accept a Family invitation or renew a plan in another tab.');
      const end=web.indexOf('\n});\n',start)+5;
      assert.ok(start>=0 && end>start && web.slice(start,end).includes("document.addEventListener('visibilitychange'"));
      const expected=(web.slice(0,start)+
        '// Android checks cashAccess with the rest of the open ledger on return.\n'+
        '// Explicit report generation still verifies access immediately.\n'+web.slice(end))
        .replace('localStorage.getItem(key)','sessionStorage.getItem(key)')
        .replace('localStorage.setItem(state.key,id)','sessionStorage.setItem(state.key,id)');
      const ledger=payload('assets/public/cashbook.js');
      assert.ok(ledger.equals(Buffer.from(expected)),'Stale Android Cashbook logic');
      assert.ok(payload('assets/public/cashbook.css').equals(fs.readFileSync('dist/cashbook.css')),
        'Stale Android Cashbook layout');
      new vm.Script(ledger.toString(),{filename:'cashbook.js'});
      console.log('Packaged Cashbook logic and layout match the website and Android lifecycle.');
    }
    for(const file of ['section-headers.js','section-headers.css','plan-comparison.js','plan-editor.js',
      'plan-editor.css','public.css','style.css','mushavo.css','unsaved-work.js','staff.css','workspace-billing.css']){
      const bytes=payload('assets/public/'+file);
      // The website now has separate account plans and controls. The signed
      // 1.3.40 download must keep the exact files from its original website.
      const base=newest==='1.3.40' && ['plan-comparison.js','style.css'].includes(file)
        ? 'tests/fixtures/web-1.3.40/dist' : 'dist';
      assert.ok(bytes.equals(fs.readFileSync(path.join(base,file))),'Stale plan, chart or header asset in APK '+file);
      if(file.endsWith('.js'))new vm.Script(bytes.toString(),{filename:file});
      fs.writeFileSync(path.join(root,'dist',file),bytes);
    }
    for (const screen of ['index','app','admin']) {
      const html=payload('assets/public/'+screen+'.html').toString();
      for (const name of ['section-headers.js','section-headers.css','plan-editor.js','plan-editor.css']) {
        const count=html.split('"/'+name+'"').length-1;
        assert.equal(count,screen==='admin'||name.startsWith('section-')?1:0,'Unexpected '+name+' on Android '+screen);
      }
      if(screen==='admin'){
        assert.ok(html.includes('"/staff.js"')&&html.indexOf('"/staff.js"')<html.indexOf('"/plan-editor.js"'));
        assert.ok(!html.includes('"/public.css"'),'Public preview styles must stay scoped');
      }
    }
    // These scripts retain phone-only authentication and billing controls.
    // Compare just the shared renderers, independently of those differences.
    for (const [file,start,end] of [
      ['staff.js','const activityPeriods=','function workQueues('],
      ['staff.js','const staffHarareTime','function staffPriceTitle('],
      ['staff.js','function staffWorkspaceDetail(','function staffInvoiceHistory('],
      ['staff.js','function staffPlanFeatures(','function staffPriceDetail('],
      ['staff.js','function staffPlanSwitches(','document.addEventListener('],
      ['workspace-billing.js','function planCard(','function catalogue(']
    ]) {
      const portion=source=>{
        const first=source.indexOf(start),last=source.indexOf(end,first);
        assert.ok(first>=0&&last>first,'Missing '+start+' in '+file);
        return source.slice(first,last);
      };
      assert.equal(portion(payload('assets/public/'+file).toString()),
        portion(fs.readFileSync(path.join('dist',file),'utf8')),'Stale '+start+' in Android '+file);
    }
    console.log('Android plan preview, draft Back handling and shared section header assets verified.');
    execFileSync(process.execPath,[path.resolve('tests/password_mobile.cjs'),path.join(root,'dist')],{stdio:'inherit'});
    for(const file of ['currency-data','currency-core','exchange','currencies','command-center','business-notices','budget-planner','runtime','app','live-workspace','workspace-frame','shared','business-ledger','business-receipts','spending-trends','family-hub','staff','transport']){
      const bytes=execFileSync('unzip',['-p',apk,'assets/public/'+file+'.js']);
      const dest=path.join(root,'dist',file+'.js');
      fs.writeFileSync(dest,bytes);
      execFileSync(process.execPath,['--check',dest]);
    }
    for(const file of ['admin.html','app.html'])
      fs.writeFileSync(path.join(root,'dist',file),payload('assets/public/'+file));
    assert.ok(fs.readFileSync(path.join(root,'dist','family-hub.js')).equals(fs.readFileSync('dist/family-hub.js')),
      'The Family privacy protections must match the website');
    for(const asset of ['business-notices.js','business-notices.css','family-hub.css']){
      assert.ok(payload('assets/public/'+asset).equals(fs.readFileSync('dist/'+asset)),'Outdated notification asset '+asset);
    }
    // Run the same period, role and activity regressions against the installed
    // app scripts. No website script may stand in for a missing Android asset.
    for (const test of ['staff_usage','staff_overview']) {
      const check=path.join(root,'tests',test+'.cjs');
      fs.copyFileSync(path.join(__dirname,test+'.cjs'),check);
      execFileSync(process.execPath,[check,'--android'],{cwd:root,stdio:'inherit'});
    }
    execFileSync(process.execPath,[path.resolve('tests/workspace_visits.cjs'),path.join(root,'dist'),'--android'],{stdio:'inherit'});
    for(const name of ['phone-policy.js','live-workspace.js','app.js']){
      assert.ok(fs.existsSync(path.join(root,'dist',name)), 'Missing Android activity asset '+name);
    }
    execFileSync(process.execPath,[path.resolve('tests/android_activity.cjs'),path.join(root,'dist')],{stdio:'inherit'});
    console.log('Signed Android service periods, local usage, activity reports and account switching passed.');
    const familyCheck=path.join(root,'tests','family_hub.cjs');
    fs.copyFileSync(path.join(__dirname,'family_hub.cjs'),familyCheck);
    execFileSync(process.execPath,[familyCheck],{stdio:'inherit'});
    // 1.3.33 remains an optional download. It must ask for the new privacy
    // review even though its bundled signup marker belongs to December 24.
    if (versions.at(-2)==='1.3.33') {
      const legacy=path.join(root,'prior');
      fs.mkdirSync(legacy);
      for (const file of ['account-forms.js','phone-policy.js','phone-policy.css','admin.html','app.html','staff.js','runtime.js','mobile.js']) {
        const bytes=execFileSync('unzip',['-p',previous,'assets/public/'+file]);
        fs.writeFileSync(path.join(legacy,file),bytes);
      }
      execFileSync(process.execPath,[path.resolve('tests/phone_policy.cjs'),legacy,'--legacy-1333'],{stdio:'inherit'});
    }
    execFileSync(process.execPath,[path.resolve('tests/phone_policy.cjs'),path.join(root,'dist')],{stdio:'inherit'});
    execFileSync(process.execPath,[path.resolve('tests/customer_screenshots.cjs'),path.join(root,'dist')],{stdio:'inherit'});
    execFileSync(process.execPath,[path.resolve('tests/settings_order.cjs'),path.join(root,'dist')],{stdio:'inherit'});
    for(const suite of ['settings_recovery','settings_alerts','settings_company','settings_editor','settings_currencies','settings_reminders']) {
      execFileSync(process.execPath,[path.resolve('tests',suite+'.cjs'),path.join(root,'dist')],{stdio:'inherit'});
    }
    for(const suite of ['approvals_phase1','periods_phase1','reconcile_phase1','income_phase1','schedules_phase1','reporting_periods','budget_revisions','audit','setup_lists']){
      const name='business_'+suite+'.cjs',test=path.join(root,'tests',name);
      fs.copyFileSync(path.join(__dirname,name),test);
      execFileSync(process.execPath,[test],{stdio:'inherit'});
    }
    const closures=path.join(root,'tests','closure_ui.cjs');
    fs.copyFileSync(path.join(__dirname,'closure_ui.cjs'),closures);
    execFileSync(process.execPath,[closures,'--android'],{stdio:'inherit'});
    console.log('Signed Android Business controls passed directly from packaged scripts.');
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
