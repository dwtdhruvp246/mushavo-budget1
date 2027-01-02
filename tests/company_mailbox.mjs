// Controls 10–24, 58–59, 79–80, 119.
// Mailpit SMTP + local Auth + PostgREST + the production reminder worker.
// No URL from the message is fetched. Only the fragment is used locally.
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {check,isolatedMailbox,localOrigin} from './loopback_mail.mjs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

let stage='loopback setup',last='';
async function main(){
  const [path,project]=process.argv.slice(2);
  check(/^mb-audit-mail-[a-z0-9]+$/.test(project));
  const status=JSON.parse(readFileSync(path,'utf8'));
  const base=localOrigin(status.API_URL),anon=status.ANON_KEY,service=status.SERVICE_ROLE_KEY;
  check(anon && service);
  const identity=name=>({email:'fixture-'+name+'-'+randomUUID()+'@example.com',
    password:randomBytes(20).toString('base64url')+'aB1!'});
  const owner=identity('owner'),employee=identity('employee'),legacy=identity('legacy');
  const regular=identity('signin');
  const box=isolatedMailbox(status,[owner.email,employee.email,regular.email,legacy.email]);
  const workspace=randomUUID(),company='Cedar & Timber';
  const validId=value=>/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
  function sql(statement){
    return execFileSync('docker',['exec','-i','supabase_db_'+project,'sh','-c',
      'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d postgres'],
      {input:statement,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  }
  check(sql("select count(*) from vault.secrets where name='mushavo_reminder_endpoint'")==='0');
  check(sql('select mushavo_internal.separated()')==='t');
  const job=sql("select decrypted_secret from vault.decrypted_secrets where name='mushavo_reminder_cron_token'");
  check(job.length>=32);
  const env={...box.env,MUSHAVO_ENABLE_COMPANY_INVITATIONS:'true'};
  async function dispatch(){
    const req=new Request(base+'/functions/v1/bill-reminders',{method:'POST',headers:{'X-Mushavo-Job':job}});
    const response=await runReminderJob(req,k=>env[k],box.transport);
    last=' worker HTTP '+response.status;
    check(response.ok);
  }
  async function post(path,body,access=anon,error){
    const u=new URL(base+path);
    check(u.origin===base && (path.startsWith('/rest/v1/rpc/')||path.startsWith('/auth/v1/')));
    const res=await fetch(u,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{apikey:access===service?service:anon,Authorization:'Bearer '+access,'Content-Type':'application/json'},
      body:JSON.stringify(body)});
    last=' HTTP '+res.status;
    const text=await res.text(),value=text?JSON.parse(text):null;
    const code=value?.error_code||value?.code;
    if(!res.ok&&typeof code==='string'&&/^[a-zA-Z_0-9]{1,35}$/.test(code))last+=' '+code;
    check(error?!res.ok&&code===error:res.ok);
    return value;
  }
  const rpc=(name,body,access,error)=>post('/rest/v1/rpc/'+name,body,access,error);
  async function login(account){
    const session=await post('/auth/v1/token?grant_type=password',account);
    check(session.access_token && session.user.email===account.email && validId(session.user.id));
    return session.access_token;
  }
  stage='confirmed owner and legacy Personal fixtures';
  const manager=await post('/auth/v1/admin/users',{...owner,email_confirm:true,app_metadata:{account_type:'business'}},service);
  const existing=await post('/auth/v1/admin/users',{...legacy,email_confirm:true},service);
  check(validId(manager.id) && validId(existing.id));
  const ownerToken=await login(owner);
  check((await rpc('account_context',{},ownerToken)).account_type==='business');
  stage='paid company fixture';
  sql(`insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through,business_setup_complete)
    values('${workspace}','${manager.id}','${company}','Business','Business','USD',5,now()+interval '1 year',true);
    update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 day';
    update mushavo_internal.business_notice_install set launched=now()-interval '1 day';`);
  stage='owner branding';
  const brand={accent:'teal',initials:'CT'};
  check((await rpc('save_company_brand',{p_workspace:workspace,p_expected:null,p_brand:brand},ownerToken)).initials==='CT');
  async function invite(email,role){
    stage=role+' invitation by owner';
    const offer=await rpc('create_company_invitation',{p_workspace:workspace,p_email:email,p_role:role},ownerToken);
    check(offer.status==='Pending' && !offer.token);
    stage=role+' SMTP invitation';
    await dispatch();
    await dispatch();
    const subject='Your Mushavo Budget Business invitation';
    check(box.deliveries.filter(m=>m.recipient===email&&m.subject===subject).length===1);
    const message=await box.receive(email,m=>m.Subject===subject);
    check(message.From.Address==='notifications@mushavobudget.com' && message.HTML.includes('Cedar &amp; Timber') &&
      message.HTML.includes('background:#076958">CT</span>') && message.HTML.includes('<strong>'+role+'</strong>'));
    const token=message.HTML.match(/href="https:\/\/mushavobudget\.com\/join-company\/#invite=([0-9a-f]{64})"/)?.[1];
    check(token);
    stage=role+' read-only invitation preview';
    const preview=await rpc('company_invitation_preview',{p_token:token});
    check(preview.workspace_id===workspace && preview.workspace_name===company && preview.role===role &&
      preview.email===email && preview.initials===brand.initials && preview.accent===brand.accent &&
      !('user_id' in preview) && !('account_type' in preview));
    check(validId(offer.id));
    return {id:offer.id,decision:{p_token:token,p_consent:true,p_accept:true}};
  }
  async function accept(account,access,offer,role,type){
    stage=role+' membership acceptance';
    check(!await rpc('member_role',{w:workspace},access));
    const result=await rpc('answer_company_invitation',offer,access);
    check(result.status==='Accepted' && result.workspace_id===workspace);
    check(!await rpc('company_invitation_preview',{p_token:offer.p_token}));
    stage=role+' fresh password sign-in and role';
    await post('/auth/v1/logout?scope=local',{},access);
    const fresh=await login(account);
    const context=await rpc('account_context',{},fresh);
    check(context.account_type===type && await rpc('member_role',{w:workspace},fresh)===role);
    if(type==='legacy')check(['personal','business'].every(p=>context.workspace_profiles.includes(p)));
  }

  async function register(account){
    check(sql("select count(*) from auth.users where email='"+account.email+"'")==='0');
    stage='Business-only public signup';
    const signup=await post('/auth/v1/signup?redirect_to='+encodeURIComponent('http://127.0.0.1:3000/confirm-email/'),
      {...account,data:{full_name:'Robin Fixture',business_signup:'join',currency:'USD',currencies:['USD'],
        signup_agreement:{action:'create_account',terms:'2026-12-24.1',privacy:'2026-12-26.1'}}});
    check(validId(signup.id) && !signup.access_token);
    stage='Auth confirmation in SMTP inbox';
    const confirmation=await box.receive(account.email,m=>/confirm/i.test(m.Subject));
    const links=Array.from(confirmation.HTML.matchAll(/href\s*=\s*["']([^"']+)["']/ig),
      m=>m[1].replaceAll('&amp;','&').replace(/&#(?:61|x3d);/gi,'='));
    const prefix='http://127.0.0.1:3000/email/confirm/#token_hash=';
    let hash=links.find(link=>link.startsWith(prefix))?.slice(prefix.length);
    if(!hash){
      // Some CLI releases install their own Auth template in the mail container.
      const url=new URL(links.find(link=>/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+\/auth\/v1\/verify\?/.test(link)));
      check(url.port===new URL(base).port && ['signup','email'].includes(url.searchParams.get('type')));
      hash=url.searchParams.get('token');
    }
    check(/^[A-Za-z0-9_-]{32,160}$/.test(hash));
    stage='real Auth confirmation';
    const confirmed=await post('/auth/v1/verify',{type:'signup',token_hash:hash});
    check(confirmed.user?.id===signup.id && confirmed.access_token);
    // Discard the confirmation session just as the confirmation page does.
    return signup.id;
  }

  async function visibleWorkspaces(access,joined){
    const res=await fetch(base+'/rest/v1/workspaces?select=id,name,kind',{redirect:'error',
      signal:AbortSignal.timeout(12000),headers:{apikey:anon,Authorization:'Bearer '+access}});
    last=' HTTP '+res.status;
    check(res.ok);
    const rows=await res.json();
    check(Array.isArray(rows) && rows.length===(joined?1:0));
    if(joined)check(rows[0].id===workspace && rows[0].name===company && rows[0].kind==='Business');
  }

  // Reproduce the 1.4.0 failure. A second verified employee is invited to
  // the same role at the same company. Neither sign-in may see both offers.
  const invitation=await invite(employee.email,'Member');
  const employeeId=await register(employee);
  const second=await invite(regular.email,'Member');
  const regularId=await register(regular);
  stage='ordinary password sign-in after confirmation';
  const direct=await login(employee),ordinary=await login(regular);
  check((await rpc('account_context',{},ordinary)).account_type==='business');
  check(!await rpc('member_role',{w:workspace},ordinary));
  await visibleWorkspaces(ordinary,false);
  stage='pending invitation on verified Business sign-in';
  const inbox=await rpc('business_onboarding',{},ordinary);
  check(inbox.email_confirmed && inbox.mailbox_verified && inbox.mode==='join' &&
    inbox.invitations.length===0 && inbox.link_invitations?.length===1);
  const [offer]=inbox.link_invitations;
  check(offer.id===second.id && offer.workspace_id===workspace && offer.workspace_name===company &&
    offer.role==='Member' && offer.can_accept===true && Number.isInteger(offer.revision) &&
    offer.revision>0 && Date.parse(offer.expires_at)>Date.now());
  const publicFields=['id','workspace_id','workspace_name','role','revision','can_accept','expires_at'];
  check(Object.keys(offer).every(k=>publicFields.includes(k)));
  const serialized=JSON.stringify(inbox);
  for(const hidden of [employee.email,regular.email,invitation.decision.p_token,second.decision.p_token,
      employeeId,regularId,invitation.id])check(!serialized.includes(hidden));
  stage='other verified inbox isolation';
  const other=await rpc('business_onboarding',{},direct);
  check(other.link_invitations?.length===1 && other.link_invitations[0].id===invitation.id);
  // Only the reviewed projection goes into the answer. No token, redirected
  // URL, signup session, or access to the original email is needed here.
  const decision={p_id:offer.id,p_revision:offer.revision,p_workspace:offer.workspace_id,
    p_role:offer.role,p_name:offer.workspace_name,p_accept:true,p_consent:true};
  await rpc('answer_company_inbox',decision,direct,'MB410');
  stage='explicit consent on screen';
  await rpc('answer_company_inbox',{...decision,p_consent:false},ordinary,'MB422');
  await visibleWorkspaces(ordinary,false);
  stage='join from Business invitations without reopening mail';
  check(await rpc('invitation_mailbox_verified',{},ordinary)===true);
  const accepted=await rpc('answer_company_inbox',decision,ordinary);
  check(accepted.status==='Accepted' && accepted.workspace_id===workspace);
  stage='inbox acceptance grants only the reviewed workspace';
  check(await rpc('member_role',{w:workspace},ordinary)==='Member');
  await visibleWorkspaces(ordinary,true);
  check(!(await rpc('business_onboarding',{},ordinary)).link_invitations?.length);
  check(!await rpc('company_invitation_preview',{p_token:second.decision.p_token}));
  stage='later ordinary sign-in after inbox acceptance';
  await post('/auth/v1/logout?scope=local',{},ordinary);
  const fresh=await login(regular);
  check(await rpc('member_role',{w:workspace},fresh)==='Member');
  await visibleWorkspaces(fresh,true);
  console.log('Confirmed employee signed in normally, reviewed only the matching invitation, explicitly joined without reopening email and retained Member access on the next sign-in.');

  await accept(employee,direct,invitation.decision,'Member','business');
  check(sql("select count(*) from public.workspaces where owner_id='"+employeeId+"'")==='0');
  console.log('Branded Mailpit invitation, isolated Auth signup and confirmation, employee-only acceptance and later Member sign-in passed.');

  const {decision:oldOffer}=await invite(legacy.email,'Reviewer');
  stage='Personal login without historical email proof';
  const prior=await login(legacy);
  check((await rpc('account_context',{},prior)).account_type==='personal');
  await rpc('answer_company_invitation',oldOffer,prior,'MB428');
  stage='request current inbox verification';
  const args={p_token:oldOffer.p_token};
  check((await rpc('request_company_mailbox_code',args,prior)).requested);
  await dispatch();
  stage='current inbox SMTP code';
  const challenge=await box.receive(legacy.email,m=>m.Subject==='Your Mushavo Budget Business verification code');
  const code=challenge.Text.match(/verification code is ([0-9]{6})\./)?.[1];
  check(code && challenge.From.Address==='notifications@mushavobudget.com' &&
    !/https?:|Cedar|@/.test(challenge.Text) && !challenge.Text.includes(oldOffer.p_token));
  stage='verify proof in same password session';
  check((await rpc('verify_company_mailbox_code',{...args,p_code:code},prior)).verified);
  await accept(legacy,prior,oldOffer,'Reviewer','legacy');
  check(sql(`select count(*) from mushavo_internal.company_membership_proof
    where user_id='${existing.id}' and workspace_id='${workspace}'`)==='1');
  console.log('Existing Personal login, mandatory current inbox check, Mailpit verification code, acceptance, dual profiles and later Reviewer sign-in passed.');
}
main().catch(()=>{console.error('Local company mailbox failed during '+stage+last);process.exitCode=1;});
