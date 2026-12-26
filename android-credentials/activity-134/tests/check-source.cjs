'use strict';
// Exercise the two extracted Android public/ directories before signing.
// No SDK or live account. Fixtures and Chrome profiles stay in a private temp directory.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const [candidate,previous]=process.argv.slice(2);
assert.ok(candidate&&previous,'Usage: node tests/check-source.cjs <new public/> <1.3.33 public/>');
const current=fs.realpathSync(candidate),prior=fs.realpathSync(previous);
assert.notEqual(current,prior,'Provide both the candidate and the original 1.3.33 assets');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mushavo-android-source-'));
try{
  fs.chmodSync(root,0o700);
  const dist=path.join(root,'dist'),old=path.join(root,'prior'),suites=path.join(root,'tests');
  for(const dir of [dist,old,suites])fs.mkdirSync(dir,{mode:0o700});
  const common=['admin.html','app.html','phone-policy.js','phone-policy.css',
    'account-forms.js','runtime.js','mobile.js','staff.js'];
  const extra=['app.js','plan-comparison.js','live-workspace.js','biometric.js'];
  for(const [from,to,version,assets] of [[current,dist,'1.3.34',[...common,...extra]],[prior,old,'1.3.33',common]]){
    for(const file of assets){
      const bytes=fs.readFileSync(path.join(from,file));
      assert.ok(bytes.length,'Empty '+file+' in '+version);
      if(file.endsWith('.js'))new vm.Script(bytes.toString(),{filename:file});
      if(file.endsWith('.html'))assert.ok(bytes.includes('<meta name="application-version" content="'+version+'">'),
        'Wrong '+version+' screen '+file);
      fs.writeFileSync(path.join(to,file),bytes,{mode:0o600,flag:'wx'});
    }
  }
  // Only the policy expectations come from the web. Every executable under
  // test must come from the extracted Android directories above.
  for(const file of ['policy-content.js','policy-review.js'])
    fs.copyFileSync(path.join(__dirname,'../dist',file),path.join(dist,file));
  function run(name,...args){
    const check=path.join(suites,name+'.cjs');
    fs.copyFileSync(path.join(__dirname,name+'.cjs'),check);
    execFileSync(process.execPath,[check,...args],{
      cwd:root,stdio:'inherit',env:{...process.env,TMPDIR:root,TEMP:root,TMP:root}
    });
  }
  run('staff_overview','--android');
  run('staff_usage','--android');
  run('workspace_visits',dist,'--android');
  run('phone_policy',old,'--legacy-1333');
  run('phone_policy',dist);
  console.log('Android 1.3.34 source checks passed, including the previous and current review flows.');
}finally{
  fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:150});
}
