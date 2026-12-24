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
function businessDetails(item) {
  // Only an allow-listed event and a digest count may affect the wording.
  // Resolve names, decisions, receipt details and balances after sign-in.
  if (item.event==='access'||item.event==='removed') {
    return ['Your Business access has changed','Business access update',
      item.event==='removed'?'Your access to a Business workspace has been removed.':
        'Your role in a Business workspace has changed.',
      'Sign in to your private notifications to review the change.',
      'Open notifications','/workspace?invitations=1'];
  }
  const variants={
    review:['Business review reminder','A submission has been waiting for a decision for at least 24 hours.'],
    decision:['Business decision recorded','A decision has been recorded for your submission.'],
    reimbursement_due:['Business reimbursement pending','An approved reimbursement is waiting to be recorded.'],
    reimbursed:['Business reimbursement recorded','The full reimbursement has been recorded in Mushavo. Check your payment records to confirm receipt of funds.'],
    reversal:['Business reimbursement reversed','A reimbursement record has been reversed. Check the outstanding balance.'],
    supplier_due:['Outstanding supplier bill','A supplier bill needs your attention. Check the current balance before recording a payment.'],
    budget_warning:['Business budget exceeded','A budget has been exceeded. Review the current period and outstanding commitments.'],
    account_difference:['Unresolved account difference','An account difference remains open after 24 hours.'],
    account_signoff:['Business account check','An account check needs your attention.'],
    schedule_ended:['Recurring supplier schedule ended','A recurring schedule has ended. Check whether any earlier bills remain outstanding.'],
    payment_reversed:['Business payment reversed','A payment was reversed. Check the current amount outstanding.'],
    income_voided:['Business income entry voided','An income entry was voided. Check the original record and the correction.'],
    fee_corrected:['Business fee corrected','A transfer fee was corrected. Check the original record and the correction.'],
    blocked:['Business review blocked','There is no eligible reviewer for a submission. Check your team settings.'],
    capacity:['Business workspace at capacity','All available places are in use. Check pending invitations and current members.']
  };
  let subject,description;
  if(item.event==='business_digest') {
    if(!Number.isSafeInteger(item.total)||item.total<=0) throw Error('Invalid summary');
    subject='Your daily Business summary';
    description=item.total===1?'You have one Business item to review.':'You have '+item.total+' Business items to review.';
  } else {
    if(typeof item.event!=='string'||!Object.hasOwn(variants,item.event)) throw Error('Unknown Business event');
    [subject,description]=variants[item.event];
  }
  return [subject,subject,description,
    'Sign in to review the latest details. You can change notification preferences in this Business workspace.',
    'Open Business notifications',workspaceLink(item.workspace,'Overview')+'&notices=1'];
}
// The templates deliberately omit identities, workspace names, amounts and
// support notes. Every action still requires the signed-in review screen.
function closureDetails(item) {
  const review=['Review account and workspaces','/privacy#requests'];
  const help=['Contact support','/contact?topic=Support'];
  if(item.event==='verification') {
    const actions={account:'request account deletion',workspace:'request workspace closure',
      transfer:'offer workspace ownership',accept:'accept workspace ownership',leave:'leave a workspace'};
    if(typeof item.action!=='string'||!Object.hasOwn(actions,item.action)||
      typeof item.code!=='string'||!/^[0-9]{8}$/.test(item.code))throw Error('Invalid verification notice');
    return ['Verify your request in Mushavo Budget','Confirm your request',
      'Your code to '+actions[item.action]+' is '+item.code+'. It expires 15 minutes after you requested it.',
      'Return to the open form in Mushavo Budget. Never share this code, even with Support. If you didn’t request this, ignore the code and contact Support.',...help];
  }
  if(!['account','owner','member'].includes(item.audience))throw Error('Unknown closure audience');
  const account=item.audience==='account',member=item.audience==='member';
  const subject=account?'Account deletion':'Workspace closure';
  switch(item.event) {
    case 'scheduled':
    case 'week':
    case 'day': {
      const when=endDate(item.expires_at);
      const action=account?'Your account and any workspaces you own will close on ':
        member?'You will lose access to a shared workspace on ':'Your workspace will close and its members will lose access on ';
      const reminder=item.event==='scheduled'?' scheduled':item.event==='week'?' · 7-day reminder':' · 1-day reminder';
      return [subject+reminder,subject+reminder,action+when+'.',
        member?'Save a copy of records you can access before that date. Contact the workspace owner about this change.':
          'Download your data or cancel this request before the deadline. If you didn’t request it, sign in to cancel it and contact Support.',...review];
    }
    case 'cancelled':
      return [subject+' cancelled',subject+' cancelled','The scheduled change has been cancelled.',...review];
    case 'blocked':
      return [subject+' paused',subject+' paused',
        member?'The planned closure is on hold. Contact the workspace owner for more information.':
          'The scheduled change could not proceed. Sign in to review what changed and any remaining steps.',...review];
    case 'completed':
      if(account)throw Error('Account completion requires a deletion receipt');
      return ['Workspace closure complete','Workspace closed',
        'A workspace has closed. Its members can no longer open it. Your other workspaces are unaffected.',...help];
    case 'offered':
      return ['Workspace ownership offer','Workspace ownership offer',member?
        'You have been offered ownership of a workspace. Sign in to review the responsibilities before accepting or declining.':
        'You offered ownership of a workspace to a member. Ownership stays with you until they accept.',
        ...(item.expires_at?['The offer expires on '+endDate(item.expires_at)+'.']:[]),...review];
    case 'accepted':
      return ['Workspace ownership changed','Ownership transfer complete',
        'An ownership offer was accepted. Sign in to check your current role and access.',...review];
    case 'declined':
      return ['Workspace ownership offer ended','Ownership offer ended',
        'The offer ended without a transfer of ownership.',...review];
    case 'left':
      return ['Workspace membership changed','Workspace membership changed',
        member?'A member left your workspace. Sign in to review access.':'You left a workspace. Shared payment history stays with the workspace.',...review];
    default:throw Error('Unknown closure event');
  }
}
function details(item) {
  switch(item.kind) {
    case 'closure':
      return closureDetails(item);
    case 'business':
      return businessDetails(item);
    case 'business_invite':
      return ['You’ve been invited to a Business workspace','Business workspace invitation',
        'Sign in to Mushavo Budget and open the notification bell in your Personal workspace to review the company and your proposed role.',
        'You can accept or decline in the app. Opening this email does not change your access.',
        'View invitations','/sign-in/?next=invitations'];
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
