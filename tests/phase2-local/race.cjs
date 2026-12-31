// Competing real transactions, two separate confirmed offers. Only run in a disposable database.
const assert=require('node:assert/strict');
const id=n=>'120d0000-0000-4000-8000-'+String(n).padStart(12,'0');
module.exports=async function runRace(connect){
 const admin=await connect(),one=await connect(),two=await connect();
 try {
 await admin.query(`
   begin;
   set constraints all immediate;
   insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,raw_app_meta_data)
     select ('120d0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'race-'||n||'@example.invalid',
       now(),now()-interval '1 minute','{"provider":"email","account_type":"business"}'
     from generate_series(1,3) n;
   insert into auth.sessions(id,user_id,created_at) values('${id(4)}','${id(3)}',now());
   insert into public.workspaces(id,owner_id,name,kind,plan,paid_through,seats,business_setup_complete)
   values ('${id(11)}','${id(1)}','First','Business','Business',now()+interval '1 year',4,true),
          ('${id(12)}','${id(2)}','Second','Business','Business',now()+interval '1 year',4,true);
   select set_config('request.jwt.claim.sub','${id(1)}',true);
   insert into public.invites(id,workspace_id,email,role) values('${id(21)}','${id(11)}','race-3@example.invalid','Member');
   select set_config('request.jwt.claim.sub','${id(2)}',true);
   insert into public.invites(id,workspace_id,email,role) values('${id(22)}','${id(12)}','race-3@example.invalid','Reviewer');
   commit;`);
 const login=async c=>{
   await c.query('begin; set local role authenticated');
   await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claims',$2,true)",
     [id(3),JSON.stringify({sub:id(3),role:'authenticated',email:'race-3@example.invalid',session_id:id(4)})]);
 };
 await login(one);await login(two);
 const accept=(c,i)=>c.query('select public.accept_invite($1)',[id(i)]);
 await accept(one,21);
 const contender=accept(two,22).then(()=>null,e=>e);
 let waited=false;
 for(let i=0;i<150;i++){
   if((await admin.query('select $1 = any(pg_blocking_pids($2)) as blocked',[one.processID,two.processID])).rows[0].blocked){waited=true;break}
   await new Promise(resolve=>setTimeout(resolve,10));
 }
 await one.query('commit');
 const rejected=await contender;
 await two.query('rollback');
 assert.equal(waited,true,'both acceptances must overlap');
 assert.equal(rejected?.code,'42501','losing acceptance must fail on account scope');
 const result=(await admin.query("select workspace_id from public.members where user_id=$1",[id(3)])).rows;
 assert.deepEqual(result,[{workspace_id:id(11)}]);
 assert.deepEqual((await admin.query("select status from public.invites where recipient_id=$1 order by id",[id(3)])).rows.map(r=>r.status),['Accepted','Pending']);
 console.log('PASS simultaneous acceptance on two database connections, one member and one pending offer');
 }finally{await Promise.all([one.end(),two.end(),admin.end()])}
};
