// Read-only, fixed destinations. Never put a ticket message, invitation token,
// recipient address, financial amount or a destructive action into a link.
const site='https://mushavobudget.com';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function escape(text) {
  return text.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function greeting(name) {
  if(typeof name!=='string')return 'Welcome!';
  const first=name.trim().split(/\s+/)[0];
  return /^[\p{L}\p{M}'’\u002d]{1,40}$/u.test(first)?'Welcome, '+first+'!':'Welcome!';
}
function workspaceLink(id,tab) {
  if(!uuid.test(id))throw Error('Missing workspace');
  return '/workspace?'+new URLSearchParams({workspace:id,tab});
}
function endDate(value) {
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)||!Number.isFinite(Date.parse(value)))
    throw Error('Missing trial deadline');
  return new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(value))+' UTC';
}
function details(item) {
  switch(item.kind) {
    case 'welcome':
      return ['Welcome to Mushavo Budget',greeting(item.name),
        'Start in Personal by adding a bill under Payments. Set its due date and choose when you want a reminder.',
        'In Family & Members, you can manage a shared workspace or respond to an invitation. Turn on email reminders in Settings or enable phone notifications in the Android app.',
        'Personal Cashbook includes a 30-day free trial. There’s no automatic charge. If you need help, open Support in your workspace.',
        'Open Mushavo Budget','/workspace'];
    case 'cashbook_ending':
      return ['Your Personal Cashbook trial is ending soon','Your Cashbook trial is ending soon',
        'Your free trial ends on '+endDate(item.expires_at)+'. You won’t be charged automatically.',
        'Your balances and history will stay visible. A paid Personal plan or active Family membership lets you keep adding accounts, recording movements and creating reports.',
        'View Cashbook',workspaceLink(item.workspace,'Cashbook')];
    case 'cashbook_expired':
      return ['Your Personal Cashbook trial has ended','Your Cashbook history is still available',
        'Your 30-day trial has ended. You haven’t been charged. You can still view your balances and history.',
        'To record or edit movements, add accounts or generate reports, choose a paid Personal plan or join an active Family workspace.',
        'View Cashbook',workspaceLink(item.workspace,'Cashbook')];
    case 'family_invite':
      return ['You’ve been invited to a Family workspace','Family workspace invitation',
        'Someone has invited you to join a Family workspace in Mushavo Budget. Open the notification bell in your Personal workspace to see the invitation and your proposed role.',
        'You can accept or reject it in the app. Opening this email does not add you to the workspace.',
        'View invitations','/sign-in/?next=invitations'];
    case 'family_accepted':
    case 'family_rejected': {
      const outcome=item.kind==='family_accepted'?'accepted':'rejected';
      return ['Family invitation '+outcome,'Your invitation was '+outcome,
        'A user you invited has '+outcome+' your invitation. Open Family & Members to see the details and your current member list.',
        'Open Family & Members',item.workspace?workspaceLink(item.workspace,'Family & Members'):'/workspace?tab=Family+%26+Members'];
    }
    case 'ticket_submitted':
      return ['We received your support ticket','Your ticket was submitted',
        'Your request is in the support queue. You can review the conversation and add information while the ticket is open.',
        'View Support',workspaceLink(item.workspace,'Support')];
    case 'ticket_closed':
      return ['Your Mushavo Budget support ticket is closed','Your ticket is closed',
        'Open Support to read the conversation, including any final reply. You can still view closed tickets. If you need more help, submit a new ticket.',
        'View Support',workspaceLink(item.workspace,'Support')];
    case 'support_reply':
      return ['New reply from Mushavo Budget Support','Support has replied',
        'Open Support in your workspace to read the reply. You can respond there while the ticket is open.',
        'Read reply',workspaceLink(item.workspace,'Support')];
    case 'deletion_completed':
      return ['Your Mushavo Budget account has been deleted','Account deletion complete',
        'Your Mushavo Budget account has been deleted. You can no longer sign in to that account.',
        'If you didn’t request this, contact us. Never send us a password or verification code.',
        'Contact support','/contact?topic=Support'];
    default:throw Error('Unknown notice');
  }
}
export function noticeMail(item) {
  const [subject,heading,...body]=details(item);
  const [button,path]=body.splice(-2);
  const content='<div style="font:16px/1.6 Arial,sans-serif;color:#112f38;max-width:540px;margin:16px auto;padding:24px">'+
    '<strong style="color:#006b58">Mushavo Budget</strong><h1 style="font-size:23px;line-height:1.3">'+escape(heading)+'</h1>'+
    body.map(p=>'<p>'+escape(p)+'</p>').join('')+
    '<p style="margin:26px 0"><a href="'+escape(site+path)+'" style="display:inline-block;background:#006b58;color:#fff;font-weight:bold;padding:12px 18px;border-radius:8px;text-decoration:none">'+escape(button)+'</a></p>'+
    '<p style="color:#49616b;font-size:13px">Mushavo Budget · mushavobudget.com</p></div>';
  return {subject,mailFormat:'html',content};
}
