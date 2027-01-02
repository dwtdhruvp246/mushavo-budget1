import {companyInvitationMail} from './company-invitation.mjs';
import {subscriptionMail} from './subscription-mail.mjs';
import {processClosures} from './closure-worker.mjs';
import {noticeMail} from './notice-mail.mjs';
const sender = 'notifications@mushavobudget.com';
const regions = {
  US:['accounts.zoho.com','mail.zoho.com'], EU:['accounts.zoho.eu','mail.zoho.eu'],
  IN:['accounts.zoho.in','mail.zoho.in'], AU:['accounts.zoho.com.au','mail.zoho.com.au'],
  CA:['accounts.zohocloud.ca','mail.zohocloud.ca'], JP:['accounts.zoho.jp','mail.zoho.jp'],
  SA:['accounts.zoho.sa','mail.zoho.sa']
};
const reply = (status, body) => new Response(JSON.stringify(body), {status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
async function request(url, options, fetcher) {
  return fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(8000)});
}
function billMail(item) {
  const verify=item.kind==='verify';
  const link=new URL('https://mushavobudget.com/workspace');
  link.searchParams.set('workspace',item.workspace);
  link.searchParams.set('tab',verify?'Settings':'Payments');
  if(verify)link.searchParams.set('reminders','verify');
  else{link.searchParams.set('bill',item.bill);link.searchParams.set('installment',item.nominal);}
  const off=new URL('https://mushavobudget.com/api/reminders/unsubscribe');
  off.searchParams.set('key',item.unsubscribe);
  const content=(verify?'Your Mushavo reminder verification code is '+item.code+'. Open the link below and enter the code within 30 minutes. Sign in if prompted.':
    'A scheduled installment needs your attention. Sign in to see its current details.')+'\n\n'+link.href+'\n\nTurn off these reminders: '+off.href;
  return {subject:verify?'Verify your Mushavo bill reminders':'Mushavo bill reminder',content,mailFormat:'plaintext'};
}

export async function runReminderJob(req, env, fetcher=fetch) {
  if (req.method!=='POST') return reply(405,{error:'POST required'});
  const jobToken=req.headers.get('X-Mushavo-Job');
  if (!jobToken || jobToken.length<32 || jobToken.length>256) return reply(403,{error:'Scheduler authorization required'});
  const db=env('SUPABASE_URL'), service=env('SUPABASE_SERVICE_ROLE_KEY');
  const rpc=async(name,body)=>{
    const res=await request(db+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:service,Authorization:'Bearer '+service,'Content-Type':'application/json'},body:JSON.stringify(body)},fetcher);
    if(!res.ok) throw Object.assign(Error('Database command failed'),{status:res.status});
    const text=await res.text();
    return text?JSON.parse(text):null;
  };
  const hosts=regions[env('ZOHO_REGION')||'US'];
  const account=env('ZOHO_MAIL_ACCOUNT_ID');
  const client=env('ZOHO_CLIENT_ID'),secret=env('ZOHO_CLIENT_SECRET'),refresh=env('ZOHO_REFRESH_TOKEN');
  if(!hosts || !/^\d+$/.test(account||'') || !client || !secret || !refresh) return reply(503,{error:'Sender setup required'});
  // Authenticate the scheduler before contacting the provider. A failed OAuth refresh never leases a delivery.
  if(!await rpc('reminder_job_authorized',{p_token:jobToken})) return reply(403,{error:'Scheduler authorization required'});
  // Rollout is opt-in on the private scheduler. An ordinary reminder run
  // cannot activate irreversible processing through its inbound payload.
  let closureUnavailable=false;
  if(env('MUSHAVO_ENABLE_CLOSURES')==='true') {
    try {await processClosures(db,service,fetcher);}
    catch {closureUnavailable=true;}
  }
  const auth=await request('https://'+hosts[0]+'/oauth/v2/token',{method:'POST',body:new URLSearchParams({
    refresh_token:refresh,client_id:client,client_secret:secret,grant_type:'refresh_token'
  })},fetcher);
  const token=await auth.json();
  if(!auth.ok || !token.access_token) return reply(503,{error:'Sender authorization unavailable'});
  await rpc('reminder_sender_online',{});
  let processed=0;
  const unavailable=new Set(), empty=new Set();
  const order=['bill_reminder','subscription_mail','notice_mail'];
  const company='company_invitation_mail';
  if(env('MUSHAVO_ENABLE_COMPANY_INVITATIONS')==='true')order.push(company);
  for(;processed<20;processed++){
    // Start with verification. Rotate queues without rechecking an empty one
    // for every message. New arrivals get their own wake or the next sweep.
    const start=processed%order.length;
    const queues=order.slice(start).concat(order.slice(0,start));
    let item, queue;
    for (queue of queues) {
      if(unavailable.has(queue)||empty.has(queue))continue;
      try {
        item=await rpc('claim_'+queue,queue===company?{}:{p_token:jobToken});
        if(queue===company && item)item.to=item.email;
      } catch(error) {
        // The worker is rolled out before the private queue. Never let an
        // unavailable queue block delivery of the other types of mail.
        if(queue==='notice_mail' && error.status===404)empty.add(queue);
        else unavailable.add(queue);
        continue;
      }
      if(item)break;
      empty.add(queue);
    }
    if(!item)break;
    const finish=async(state,provider=null)=>{
      try {
        if(queue===company){
          const ok=await rpc('finish_'+queue,{p_id:item.id,p_revision:item.revision,p_sent:state==='sent'});
          if(!ok || state!=='sent')unavailable.add(queue);
        }else await rpc('finish_'+queue,{p_id:item.id,p_lease:item.lease,p_state:state,p_provider:provider});
      } catch(error) {
        unavailable.add(queue);
      }
    };
    let mail;
    try {
      if(!/^[^\s,;<>@]+@[^\s,;<>@]+$/.test(item.to))throw Error('Expected one address');
      mail=queue===company?companyInvitationMail(item):queue==='notice_mail'?noticeMail(item):queue==='subscription_mail'?subscriptionMail(item):billMail(item);
    } catch {
      await finish('failed');
      continue;
    }
    let outcome='unknown',provider=null;
    try{
      const res=await request('https://'+hosts[1]+'/api/accounts/'+account+'/messages',{method:'POST',headers:{Authorization:'Zoho-oauthtoken '+token.access_token,'Content-Type':'application/json'},
        body:JSON.stringify({fromAddress:sender,toAddress:item.to,...mail})},fetcher);
      const data=await res.json().catch(()=>null);
      if(res.ok && Number(data?.status?.code)>=200 && Number(data?.status?.code)<300){outcome='sent';provider=String(data.data?.messageId||'accepted');}
      else if(res.status===429 || res.status===401 || res.status===403) outcome='retry';
      else if(res.status>=400 && res.status<500) outcome='failed';
    } catch { /* A timeout after submission has an unknown delivery outcome. */ }
    await finish(outcome,provider);
  }
  return reply(unavailable.size||closureUnavailable?503:200,{...(closureUnavailable?{closureUnavailable}:{}),processed,subscriptionUnavailable:unavailable.has('subscription_mail'),
    noticeUnavailable:unavailable.has('notice_mail')});
}
