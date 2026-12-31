'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),{Client}=require('pg');
const [dir,port]=process.argv.slice(2);
const read=p=>fs.readFileSync(p,'utf8');
const names=fs.readdirSync('migrations').filter(f=>/^\d+.*\.sql$/.test(f)&&parseInt(f)<=119).sort();
assert.equal(names.length,118,'Expected the complete 1.3.40 baseline');
const upgrade={7:'cash',9:'currency',12:'self_service',99:'family_privacy',100:'policy_refresh'};
async function connect(database){
 const c=new Client({host:'127.0.0.1',port:+port,user:'postgres',password:read(dir+'/pw'),database,
   connectionTimeoutMillis:3000,statement_timeout:30000,lock_timeout:7000});
 await c.connect();
 await c.query("set plpgsql.check_asserts=on");
 return c;
}
async function use(database,fn){
 const c=await connect(database);
 try{return await fn(c)}finally{await c.end()}
}
async function batch(c,sql,label){
 try{await c.query(sql)}catch(e){console.error('FAIL',label,e.code,e.message,e.where||'');throw e}
}
function upgradeSection(name,before){
 let include=true;
 return read('tests/'+name+'_upgrade.sql').split('\n').filter(x=>{
   if(x.startsWith('\\if :before_upgrade')){include=before;return false}
   if(x.startsWith('\\else')){include=!include;return false}
   if(x.startsWith('\\endif')){include=true;return false}
   return include;
 }).join('\n')
}
async function migrate(database,fixtures){
 await use(database,async c=>{
  await batch(c,read('tests/phase2-local/bootstrap.sql'),'PostgreSQL stand-ins');
  for(const file of names){
    const name=upgrade[parseInt(file)];
    if(fixtures&&name){
      await batch(c,upgradeSection(name,true),name+' before');await c.query('discard all');
    }
    const sql=read('migrations/'+file).replace(/^create extension if not exists (pg_cron|pg_net) with schema .+;$/gmi,'');
    await batch(c,sql,file);
    if(fixtures&&name){
      await batch(c,upgradeSection(name,false),name+' after');await c.query('discard all');
      console.log('PASS pre/post fixture',name)
    }
  }
  console.log('PASS',database,'118 existing migrations through 119')
 });
}
const snapshots=['auth.users','public.users','public.staff','public.workspaces','public.members','public.bills',
 'public.payments','public.invoices','mushavo_internal.billing_history','mushavo_internal.business_entries',
 'mushavo_internal.business_audit_events','public.business_income','public.requests','public.invites','public.accounts','public.movements'];
async function snapshot(c){
 const out={};
 for(const name of snapshots){
  out[name]=(await c.query('select to_jsonb(t) as item from '+name+' t order by to_jsonb(t)::text')).rows;
 }
 return out;
}
async function regression(db){
 const all=read('tests/isolated-backend.sh').match(/^for suite in (.*?); do/m)[1].split(/\s+/);
 assert.equal(all.length,91);
 let failures=[];
 for(const file of all){
   const sql=read('tests/'+file+'.sql');
   assert.match(sql,/rollback\s*;/i);
   try{await use(db,c=>batch(c,sql,file));console.log('PASS',db,file)}catch{failures.push(file)}
 }
 assert.deepEqual(failures,[]);console.log('PASS',all.length,'existing rollback suites',db);
}
async function main(){
 await use('postgres',async c=>{
  const info=(await c.query('select current_setting(\'data_directory\') d, version() v')).rows[0];
  assert.equal(fs.realpathSync(info.d),fs.realpathSync(dir+'/db'));
  assert.match(info.v,/PostgreSQL 17\./);
  console.log(info.v);
  for(const role of ['anon','authenticated','service_role','supabase_auth_admin','authenticator']){
    await c.query('create role '+role+(role==='service_role'?' bypassrls':''));
  }
  await c.query('create database baseline');await c.query('create database fresh');
 });
 await migrate('baseline',true);await migrate('fresh',false);
 await use('postgres',async c=>{
  await c.query('create database staged template baseline');
  await c.query('create database upgraded template baseline');
 });
 for(const db of ['fresh','staged','upgraded']){
  await use(db,async c=>{
   if(db==='upgraded')await batch(c,read('tests/phase2-local/legacy.sql'),'legacy');
   const before=await snapshot(c);
   for(const file of ['120_account_separation.sql','121_business_registration.sql','122_business_checkout.sql','123_company_brand.sql','124_workspace_profiles.sql'])
     await batch(c,read('migrations/'+file),db+' '+file);
   assert.deepEqual(await snapshot(c),before);
   console.log('PASS migrations 120–124',db,'unchanged across',snapshots.length,'source tables');
   if(db==='upgraded'){
     await batch(c,read('tests/phase2_upgrade.sql'),'upgrade');
     await c.query('select mushavo_internal.activate_account_separation()');
     assert.deepEqual(await snapshot(c),before);
     await batch(c,read('tests/workspace_profiles.sql'),'124 shared profiles');
     assert.deepEqual(await snapshot(c),before);
     console.log('PASS shared profiles, member revocation, staff MFA and self-only context');
     console.log('PASS mixed-account upgrade, activation holds, unchanged history');
   }
   if(db==='fresh')await c.query('select mushavo_internal.activate_account_separation()');
  });
 }
 for(const name of ['accounts','provisioning','finances']){
   const file='tests/phase2_'+name+'.sql';
   await use('fresh',c=>batch(c,read(file),file));console.log('PASS',file);
 }
 for(const file of ['tests/phase3_registration.sql','tests/phase3_checkout.sql','tests/phase4_accounts.sql']){
   await use('fresh',c=>batch(c,read(file),file));console.log('PASS',file);
 }
 if(process.env.PHASE3_BROWSER==='1'){
   assert.ok(process.env.CHROME_BIN,'Set CHROME_BIN for the Chromium integration test');
   await use('postgres',c=>c.query('create database pilot template fresh'));
   await require('./onboarding-browser.cjs')(()=>connect('pilot'));
 }
 if(process.env.PHASE4_BROWSER==='1'){
   assert.ok(process.env.CHROME_BIN,'Set CHROME_BIN to check Phase 4 with Chromium');
   await use('postgres',c=>c.query('create database selection template fresh'));
   await require('./account-selection.cjs')(()=>connect('selection'));
 }
 await require('./race.cjs')(()=>connect('fresh'));
 await require('./company-race.cjs')(()=>connect('fresh'));
 const results=await Promise.allSettled(['baseline','staged'].map(regression));
 for(const r of results)if(r.status==='rejected')throw r.reason;
 console.log('PASS all Phase 2, 3 and 4 PostgreSQL checks. External services not invoked.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
