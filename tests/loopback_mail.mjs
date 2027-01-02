// Only used by tests in the disposable mail stack. All provider HTTP calls
// stop at the local adapter. Only an exact list of fictional recipients is
// accepted by the loopback SMTP client, which has no DNS or relay fallback.
import {createConnection} from 'node:net';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';

export function check(value){if(!value)throw Error('Unexpected isolated mailbox result');}
export function localOrigin(address){
  const u=new URL(address);
  check(u.protocol==='http:' && ['127.0.0.1','localhost'].includes(u.hostname) && u.port &&
    !u.username && !u.password && u.pathname==='/' && !u.search && !u.hash);
  return u.origin;
}

async function submitSMTP(mail) {
  const socket=createConnection({host:'127.0.0.1',port:24325});
  socket.setTimeout(6000,()=>socket.destroy(Error('Local mail timeout')));
  const input=createInterface({input:socket,crlfDelay:Infinity});
  const lines=input[Symbol.asyncIterator]();
  async function reply(expected){
    for(;;){
      const {value,done}=await lines.next();
      check(!done && value.startsWith(String(expected)));
      if(value[3]!=='-')return;
    }
  }
  async function command(line,expected){socket.write(line+'\r\n');await reply(expected);}
  try{
    await reply(220);
    await command('EHLO localhost',250);
    await command('MAIL FROM:<'+mail.fromAddress+'>',250);
    await command('RCPT TO:<'+mail.toAddress+'>',250);
    await command('DATA',354);
    const body=Buffer.from(mail.content,'utf8').toString('base64').match(/.{1,76}/g).join('\r\n');
    await command([
      'From: '+mail.fromAddress,'To: '+mail.toAddress,
      'Subject: =?UTF-8?B?'+Buffer.from(mail.subject,'utf8').toString('base64')+'?=',
      'Date: '+new Date().toUTCString(),'Message-ID: <'+randomUUID()+'@example.invalid>',
      'MIME-Version: 1.0','Content-Type: text/'+(mail.mailFormat==='html'?'html':'plain')+'; charset=UTF-8',
      'Content-Transfer-Encoding: base64','',body,'.'
    ].join('\r\n'),250);
    await command('QUIT',221);
  }finally{input.close();socket.destroy();}
}

export function isolatedMailbox(status,allowed){
  check(allowed.length>0 && allowed.every(address=>/^fixture-[a-z0-9-]+@example\.com$/.test(address)));
  const inbox=localOrigin(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:24324');
  check(new URL(inbox).port==='24324');
  const origin=localOrigin(status.API_URL);
  const env={SUPABASE_URL:origin,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,
    ZOHO_CLIENT_ID:'local',ZOHO_CLIENT_SECRET:'local',ZOHO_REFRESH_TOKEN:'local',ZOHO_MAIL_ACCOUNT_ID:'1'};
  async function query(path){
    const r=await fetch(inbox+'/api/v1/'+path,{redirect:'error',signal:AbortSignal.timeout(4500)});
    check(r.ok);
    return r.json();
  }
  const deliveries=[];
  async function transport(input,opts){
    const u=new URL(input);
    if(u.origin===origin && u.pathname.startsWith('/rest/v1/rpc/') && opts.method==='POST')
      return fetch(u,{...opts,redirect:'error'});
    if(u.href==='https://accounts.zoho.com/oauth/v2/token')
      return Response.json({access_token:'local-test',expires_in:300});
    check(u.href==='https://mail.zoho.com/api/accounts/1/messages' && opts.method==='POST');
    const mail=JSON.parse(opts.body);
    check(allowed.includes(mail.toAddress)&&mail.fromAddress==='notifications@mushavobudget.com'&&
      typeof mail.subject==='string' && !/[\r\n]/.test(mail.subject) && ['html','plaintext'].includes(mail.mailFormat));
    await submitSMTP(mail);
    deliveries.push({recipient:mail.toAddress,subject:mail.subject});
    return Response.json({status:{code:200},data:{messageId:randomUUID()}});
  }
  async function receive(email,match){
    check(allowed.includes(email));
    for(let n=0;n<40;n++){
      const {messages}=await query('messages');
      const found=messages.filter(m=>m.To?.some(recipient=>recipient.Address===email)&&match(m));
      if(found.length){
        check(found.length===1 && found[0].To.length===1);
        const msg=await query('message/'+encodeURIComponent(found[0].ID));
        check(msg.To.length===1 && msg.To[0].Address===email);
        return msg;
      }
      await wait(150);
    }
    throw Error('Message missing from isolated mailbox');
  }
  return {env,transport,deliveries,receive};
}
