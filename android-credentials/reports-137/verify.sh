#!/usr/bin/env bash
# Exercise only the files inside the release candidate. Never use a live account.
set -euo pipefail
umask 077
apk=${1:?Specify a candidate APK}
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests"
unzip -q "$apk" 'assets/public/*' -d "$root"
mv "$root/assets/public" "$root/dist"
for screen in index app admin; do
  grep -qF '<meta name="application-version" content="1.3.37">' "$root/dist/$screen.html"
done
grep -qF "const androidDownloadVersion='1.3.37';" "$root/dist/staff.js"
node tests/android_activity.cjs "$root/dist"

# The native transport checks user, scope and trial status before handing
# documents to Android. An expired export must be discarded before sharing.
node - "$root/dist" <<'JS'
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=n=>fs.readFileSync(path.join(process.argv[2],n+'.js'),'utf8');
const sent=[],removed=[];
let allowed=true,expire=false,tab='Reports',calls=0,duringCheck;
const session={user:{id:'fixture'},appAccess:{customer:true},access_token:'fixture'};
const home={kind:'Personal',plan:'Free',owner_id:'fixture'};
const scope={userId:'fixture',w:home};
const context=vm.createContext({data:scope,session,selectedTab:()=>tab,
  reportsTrial:{authorize:async state=>{calls++;duringCheck?.();return allowed&&state===scope;}},
  URL,TextEncoder,crypto:require('node:crypto').webcrypto,setTimeout(){},
  window:{Capacitor:{isNativePlatform:()=>true,Plugins:{
    Filesystem:{
      async readdir(){return {files:[]};},
      async writeFile({path}){if(expire)allowed=false;return {uri:'file:///cache/'+path};},
      async deleteFile({path}){removed.push(path);}
    },
    Share:{async share(){sent.push('csv');}},
    MushavoPrint:{async print(){sent.push('print');}}
  }}}});
vm.runInContext(read('config')+'\nconst config=window.MUSHAVO_CONFIG;',context);
const transport=vm.runInContext(read('transport')+'\nmobileTransport;',context);
const monthly=()=>transport.shareReport('2026-12','fixture');
const details=()=>transport.sharePayments('2026-12-01','2026-12-02','fixture',()=>true);
const print=()=>transport.printReport(scope);
(async()=>{
  await print(); await monthly(); await details();
  assert.deepEqual(sent,['print','csv','csv']);
  assert.equal(calls,5);
  allowed=false;
  for(const action of [print,monthly,details])await assert.rejects(action);
  assert.equal(sent.length,3);
  expire=true;
  for(const action of [monthly,details]){allowed=true;await assert.rejects(action);}
  assert.equal(removed.length,2);
  assert.equal(sent.length,3);
  expire=false;allowed=true;
  tab='Payments';
  for(const action of [print,monthly,details])await assert.rejects(action);
  tab='Reports';session.appAccess.staff_mfa_required=true;
  for(const action of [print,monthly,details])await assert.rejects(action);
  session.appAccess.staff_mfa_required=false;
  duringCheck=()=>{session.user.id='different user';};
  for(const action of [print,monthly,details]){
    await assert.rejects(action);
    session.user.id='fixture';
  }
  assert.equal(sent.length,3);
  duringCheck=undefined;allowed=false;
  scope.w={kind:'Family',plan:'Family',paid_through:'2099-01-01'};
  await details();
  scope.w.paid_through='2020-01-01';
  await assert.rejects(details);
  scope.w={kind:'Business',plan:'Business'};
  await transport.shareReport('2026-12-01','fixture',true);
  tab='Audit History';scope.role='Reviewer';await print();
  scope.role='Member';await assert.rejects(print);
  assert.deepEqual(sent,['print','csv','csv','csv','csv','print']);
  console.log('Android print and CSV gates verified, including expiry during file preparation.');
})().catch(err=>{console.error(err);process.exitCode=1;});
JS

checks=(renewal_dates renewal_forms business_delete delete_forms reports_trial_browser)
for check in "${checks[@]}"; do
  cp "tests/$check.cjs" "$root/tests/"
  (cd "$root" && node "tests/$check.cjs")
done
echo 'Android 1.3.37 packaged Reports trial, payment activity and renewal checks passed.'
