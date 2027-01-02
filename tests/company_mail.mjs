import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';
import {companyInvitationMail} from '../supabase/functions/bill-reminders/company-invitation.mjs';
import {transactionalSender} from '../supabase/functions/_shared/transactional.mjs';

const token='d'.repeat(64), address='fictional@example.invalid', owner='Acme & <script>alert(1)</script>';
const item={workspace_name:owner,role:'Member',token,email:address,expires_at:'2099-01-01T00:00:00Z',
  revision:2,id:'fictional',initials:'AC',accent:'plum'};
const settings={MUSHAVO_ENABLE_COMPANY_INVITATIONS:'true',SUPABASE_URL:'https://database.invalid',
  SUPABASE_SERVICE_ROLE_KEY:'private-test',ZOHO_CLIENT_ID:'id',ZOHO_CLIENT_SECRET:'secret',ZOHO_REFRESH_TOKEN:'token',
  ZOHO_MAIL_ACCOUNT_ID:'1'};
const fixture=async({allowed=true,enable=true,success=true,ambiguous=false,offer=item}={})=>{
  const sent=[],claims=[],results=[];
  const request=new Request('https://scheduler.invalid',{method:'POST',headers:{'X-Mushavo-Job':'a'.repeat(48)}});
  let available=offer;
  const response=await runReminderJob(request,name=>!enable&&name==='MUSHAVO_ENABLE_COMPANY_INVITATIONS'?'false':settings[name],
    async(url,options)=>{
      assert.equal(options.redirect,'error');
      const name=new URL(url).pathname.split('/').at(-1);
      if(name==='reminder_job_authorized')return Response.json(allowed);
      if(!allowed)throw Error('Unauthorized access');
      if(name==='token')return Response.json({access_token:'fake'});
      if(name==='messages'){
        sent.push(JSON.parse(options.body));
        if(ambiguous)throw Error('Unknown receipt');
        return Response.json({status:{code:success?200:400}},{status:success?200:400});
      }
      if(name==='claim_company_invitation_mail'){
        claims.push(JSON.parse(options.body));const next=available;available=null;return Response.json(next);
      }
      if(name==='finish_company_invitation_mail'){results.push(JSON.parse(options.body));return Response.json(true);}
      if(name==='reminder_sender_online'||name.startsWith('claim_'))return Response.json(null);
      throw Error('Unexpected call '+name);
    });
  const output=await response.text();
  for(const privateValue of [token,address,owner,'private-test'])assert.ok(!output.includes(privateValue));
  return {sent,claims,results,status:response.status};
};
test('One private invitation to a new mailbox, fixed destination, brand, role and expiry',async()=>{
  const f=await fixture();
  assert.equal(f.status,200); assert.equal(f.sent.length,1);
  const {content,subject,toAddress}=f.sent[0];
  assert.equal(toAddress,address);
  assert.match(content,/Acme &amp; &lt;script&gt;/);
  assert.match(content,/AC<\/span>/);assert.match(content,/Member/);assert.match(content,/2099/);
  assert.ok(!subject.includes(owner)&&!content.includes('<script>')&&!content.includes(address));
  assert.deepEqual([...content.matchAll(/href="([^"]+)"/g)].map(m=>m[1]),
    ['https://mushavobudget.com/join-company/#invite='+token]);
  assert.deepEqual(f.results,[{p_id:'fictional',p_revision:2,p_sent:true}]);
  assert.ok(f.claims.every(record=>!Object.keys(record).length));
});
test('No unauthorised delivery, retroactive send or duplicate attempt on uncertain delivery',async()=>{
  for(const flags of [{allowed:false},{enable:false}]) {
    const x=await fixture(flags);assert.deepEqual(x.sent,[]);assert.deepEqual(x.claims,[]);
  }
  for(const flags of [{success:false},{ambiguous:true}]){
    const x=await fixture(flags);assert.equal(x.status,503);
    assert.equal(x.sent.length,1);assert.deepEqual(x.results,[{p_id:'fictional',p_revision:2,p_sent:false}]);
  }
});
test('Malformed, expired or multi-address invitations never reach a provider',async()=>{
  for(const invalid of [{email:'a@a.invalid,b@b.invalid'},{email:'ab\r\n@c.invalid'},{role:'Owner'},
    {token:'guess'},{expires_at:'2000-01-01'},{workspace_name:'x\nSubject: x'}]){
    const offer={...item,...invalid};
    assert.throws(()=>companyInvitationMail(offer));
    const x=await fixture({offer});assert.equal(x.sent.length,0);assert.equal(x.results[0].p_sent,false);
  }
});
test('Private password sender restricts host, address, message headers and response details',async()=>{
  const requests=[];
  const sender=transactionalSender(name=>settings[name],async(url,o)=>{
    requests.push(url);assert.equal(o.redirect,'error');
    if(url==='https://accounts.zoho.com/oauth/v2/token')return Response.json({access_token:'private-test',expires_in:3600});
    assert.equal(url,'https://mail.zoho.com/api/accounts/1/messages');
    const m=JSON.parse(o.body);assert.equal(m.toAddress,address);assert.equal(m.mailFormat,'plaintext');
    return Response.json({status:{code:200}});
  });
  const msg={to:address,subject:'Password reset',text:'Test message'};
  await sender(msg);await sender(msg);
  await assert.rejects(sender({...msg,to:'a@example.invalid,b@example.invalid'}));
  await assert.rejects(sender({...msg,subject:'Bad\nCC: somebody'}));
  assert.equal(requests.length,3);
  await assert.rejects(transactionalSender(n=>settings[n],async()=>{throw Error('private-test');})(msg),/^Error: Message delivery unavailable\.$/);
});

test('Business mailbox code stays separate from both a join link and password recovery',async()=>{
  const offer={type:'verify',email:address,code:'000827',expires_at:item.expires_at,id:item.id,revision:3};
  const good=await fixture({offer});
  assert.equal(good.sent.length,1);
  const m=good.sent[0];assert.equal(m.mailFormat,'plaintext');
  assert.equal(m.toAddress,address);
  assert.match(m.content,/Business verification code is 000827\./);
  assert.ok(!m.subject.includes(offer.code)&&!m.content.includes('https:'));
  for(const diff of [{expires_at:'2000-01-01'},{code:'000827x'},{code:123456},{type:'other'},{token}]){
    const bad=await fixture({offer:{...offer,...diff}});
    assert.equal(bad.sent.length,0);assert.equal(bad.results[0].p_sent,false);
  }
});
