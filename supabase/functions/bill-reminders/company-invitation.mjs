import {isMailbox} from '../_shared/transactional.mjs';
const colors={ocean:'#215980',teal:'#076958',plum:'#704574',amber:'#874500',slate:'#394a5b'};
const escape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// No organisation-provided URL, HTML, reply address or subject. A scanner
// visiting the landing page cannot join the organisation or consume an offer.
export function companyInvitationMail(item, now=Date.now()){
  const expiry=Date.parse(item.expires_at);
  if(item.type==='verify'){
    if(!isMailbox(item.email)||typeof item.code!=='string'||!/^\d{6}$/.test(item.code)||
       item.token!=null||!(expiry>now))throw Error('Invalid company verification');
    return {subject:'Your Mushavo Budget Business verification code',mailFormat:'plaintext',
      content:'Your Mushavo Budget Business verification code is '+item.code+'.\n\n'+
        'Enter it on the invitation page by '+new Date(expiry).toUTCString()+'. '+
        'It cannot reset your password. Never share this code. If you did not request it, ignore this email.'};
  }
  if(item.type && item.type!=='invite' || item.code!=null)throw Error('Unknown invitation message');
  if(!isMailbox(item.email)||typeof item.token!=='string'||!/^[0-9a-f]{64}$/.test(item.token)||
     !['Member','Reviewer','Viewer'].includes(item.role)||!(expiry>now)||
     typeof item.workspace_name!=='string'||!item.workspace_name.trim()||
     /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(item.workspace_name))throw Error('Invalid invitation');
  const color=Object.hasOwn(colors,item.accent)?colors[item.accent]:colors.ocean;
  const mark=/^[A-Z0-9]{1,3}$/.test(item.initials||'')?item.initials:'MB';
  const name=escape(item.workspace_name.trim());
  const href='https://mushavobudget.com/join-company/#invite='+item.token;
  const content=[
    '<div style="font:16px/1.55 Arial,sans-serif;color:#142c33;max-width:540px;margin:auto;padding:22px">',
    '<p style="color:#076958;font-weight:bold">Mushavo Budget</p>',
    '<span style="display:inline-block;padding:10px 14px;border-radius:10px;color:white;background:'+color+'">'+mark+'</span>',
    '<h2>Join '+name+'</h2>',
    '<p>'+name+' invited you to join its Business workspace as a <strong>'+item.role+'</strong>.</p>',
    '<p>Your employer covers the subscription. You can join without creating a Personal workspace. If you already use Mushavo with this email, sign in with your existing password.</p>',
    '<p><a href="'+href+'" style="display:inline-block;padding:12px 18px;background:#076958;color:white;text-decoration:none;border-radius:8px">Review invitation</a></p>',
    '<p>Accept or decline by '+new Date(expiry).toUTCString()+'. Opening this link does not grant access.</p>',
    '<p>Keep this invitation private. If you weren’t expecting it, ignore this email.</p></div>'
  ].join('');
  return {subject:'Your Mushavo Budget Business invitation',content,mailFormat:'html'};
}
