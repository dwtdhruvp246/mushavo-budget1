'use strict';

// The invitation proves possession of the link, never the identity of a member.
// Keep it only in this page's memory and use a freshly authenticated candidate
// for either decision. A signed-in customer in another tab remains untouched.
(() => {
  const validPath=location.pathname.replace(/\/$/,'')==='/join-company' && !location.search;
  let token=validPath ? /^#invite=([0-9a-f]{64})$/.exec(location.hash)?.[1] : null;
  history.replaceState(null,'','/join-company/');
  let offer, working=false, screen='new', closed=false;
  const align=value=>String(value||'').trim().toLowerCase();
  const roles={
    Member:'Submit expenses, requests and claims.',
    Viewer:'Read records available to you.',
    Reviewer:'View company finances, review submissions and record payments.'
  };
  const accents=['ocean','teal','plum','amber','slate'];
  const login='<a class="primary" href="/sign-in/">Go to sign in</a>';
  const origin=()=>'<div class="ci-brand"><img src="/assets/mushavo-m-budget.png" alt="" width="28" height="28">Mushavo Budget</div>';
  const rpcCall=(name,body,candidate)=>api('/rest/v1/rpc/'+name,{
    method:'POST',body,token:candidate?candidate.access_token:null,signal:AbortSignal.timeout(15000)
  },false);
  const page=(title,content)=>{
    root.innerHTML=origin()+'<h1 tabindex="-1">'+title+'</h1>'+content;
    root.querySelector('h1')?.focus({preventScroll:true});
  };
  function end(title,message,action=login) {
    token=null;
    offer=null;
    page(title,'<p>'+message+'</p>'+action);
  }
  function unavailable() {
    end('Invitation unavailable','Open your most recent invitation. If it has expired, been cancelled or already been used, ask the company owner to check your access.');
  }
  async function preview(){
    const item=await rpcCall('company_invitation_preview',{p_token:token});
    if(!item || typeof item.email!=='string' || !item.email.includes('@') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(item.workspace_id) ||
      typeof item.workspace_name!=='string' || !item.workspace_name.trim() ||
      !Object.hasOwn(roles,item.role) || !Number.isFinite(Date.parse(item.expires_at)))return null;
    return item;
  }
  function render(next,afterSignup=false) {
    screen=next;
    const existing=screen!=='new',decline=screen==='decline';
    const {workspace_name:name,email,role,accent,initials,expires_at:expiry}=offer;
    const color=accents.includes(accent)?accent:'ocean';
    const mark=/^[A-Z0-9]{1,3}$/.test(initials||'')?initials:accountInitials(name)||'B';
    const date=new Date(expiry).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
    const title=decline?'Decline invitation':'Join '+displayText(name);
    const action=decline?'Confirm decline':existing?'Sign in and join':'Create account and continue';
    const details='<div class="ci-company"><span class="ci-mark" aria-hidden="true" data-accent="'+color+'">'+safe(mark)+'</span><div>'+
      (decline?'<strong>'+displayText(name)+'</strong><br>':'')+'<strong>'+safe(role)+'</strong><br>'+roles[role]+'</div></div>';
    const notice=afterSignup?'<p class="ci-message" role="status">Check your inbox. If you receive a confirmation email, confirm your address, then return here to sign in and join. Already registered? Use your existing password.</p>':'';
    const account=existing?'Sign in with the password for the invited address.':'Your employer pays for your place. No Personal workspace or payment is required.';
    const switcher='<button class="ci-link" type="button" data-screen="'+(existing?'new':'login')+'">'+
      (existing?'New to Mushavo? Create an account':'Already have an account? Sign in')+'</button>';
    const policy='<p class="ci-small">By creating an account, you agree to our <a href="/terms/" target="_blank" rel="noopener noreferrer">Terms of use</a> and acknowledge our <a href="/privacy/" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.</p>';
    const consent='<label class="ci-consent"><input type="checkbox" name="consent" required><span>I agree to join as '+safe(role)+
      ' and add Business access to this login. My Personal &amp; Family data stays separate.</span></label>';
    const outside=decline?'<button type="button" class="ci-link" data-screen="login">Back to invitation</button>':
      '<button type="button" class="ci-link" data-screen="decline">Decline invitation</button>';
    page(title,details+notice+
      '<p class="ci-description">'+(decline?'Sign in to decline. If you don’t have an account, you can ignore this invitation or ask the owner to cancel it.':account)+'</p>'+
      (decline?'':switcher)+
      '<form id="company-join" method="post">'+
        '<label>Invited email<input type="email" name="email" readonly autocomplete="username" value="'+safe(email)+'"></label>'+
        (existing?'':'<label>Full name<input type="text" name="full_name" autocomplete="name" required maxlength="120"></label>')+
        '<label>'+(existing?'Password':'Set password')+'<input type="password" name="password" required autocomplete="'+
        (existing?'current-password"':'new-password" minlength="8"')+'></label>'+
        (existing?'':'<label>Confirm password<input type="password" name="confirm" autocomplete="new-password" required minlength="8"></label>')+
        '<div class="ci-tools"><label><input type="checkbox" data-visible>Show password</label>'+
          (existing?'<a href="/forgot-password/" target="_blank" rel="noopener noreferrer">Forgot password?</a>':'<small>At least 8 characters</small>')+'</div>'+
        (decline?'':existing?consent:policy)+
        '<p role="alert"></p><button type="submit" class="primary">'+action+'</button></form>'+
      '<p class="ci-expiry">Invitation expires '+safe(date)+'.</p>'+outside);
  }
  function busy(value) {
    working=value;
    root.setAttribute('aria-busy',String(value));
    for(const button of root.querySelectorAll('button,input'))button.disabled=value;
  }
  async function start() {
    if(!token || !businessRegistration())return unavailable();
    busy(true);
    try {
      offer=await preview();
      if(!offer || closed)return unavailable();
      render(align(session?.user?.email)===align(offer.email)?'login':'new');
    } catch(error) {
      if(error.code==='MB410')return unavailable();
      page('Unable to check invitation','<p>Check your connection and try again.</p><button class="primary" type="button" data-retry>Try again</button>');
    } finally {busy(false);}
  }
  async function revoke(value) {
    if(!value?.access_token || value.access_token===session?.access_token)return;
    try {await api('/auth/v1/logout?scope=local',{method:'POST',token:value.access_token,signal:AbortSignal.timeout(8000)},false);}
    catch { /* This temporary sign-in was never stored on the device. */ }
  }
  async function create(name,password) {
    const versions=document.querySelector('meta[name="policy-versions"]')?.content?.trim().split(/\s+/);
    if(versions?.length!==2 || versions.some(v=>!v))throw Error('Missing registration terms');
    const primary=defaultBudgetingCurrency;
    let signup;
    try {
      signup=await submitSignup({email:offer.email,password,data:{
        full_name:name,currency:primary,currencies:budgetingCurrencyCodes(primary,[]),business_signup:'join',
        signup_agreement:{action:'create_account',terms:versions[0],privacy:versions[1]}
      }});
    } catch(error) {
      if(!['user_already_exists','email_exists'].includes(error.code))throw error;
    }
    await revoke(signup);
    // Signup is intentionally separate from accepting the role. A confirmation
    // email can be opened on another device without carrying the invitation.
    if(!closed)render('login',true);
  }
  async function decide(password,accept) {
    let opened=false;
    const candidate=await api('/auth/v1/token?grant_type=password',{
      method:'POST',token:null,body:{email:offer.email,password},signal:AbortSignal.timeout(15000)
    },false);
    try {
      if(closed)return;
      if(!candidate?.access_token || !candidate.refresh_token || !candidate.user?.id ||
        align(candidate.user.email)!==align(offer.email))throw {code:'MB403'};
      const answer=await rpcCall('answer_company_invitation',{
        p_token:token,p_accept:accept,p_consent:accept
      },candidate);
      if(closed)return;
      if(answer?.status!==(accept?'Accepted':'Declined') || answer.workspace_id!==offer.workspace_id)throw Error('Invalid invitation response');
      if(!accept)return end('Invitation declined','You haven’t joined this company. You can close this page.');
      try {opened=await completeCompanyInvitation(candidate,answer.workspace_id);}
      catch { /* Joining succeeded. Do not resubmit the invitation. */ }
      if(opened){token=null;offer=null;return;}
      end('You’ve joined '+displayText(offer.workspace_name),
        'Choose Business at sign-in. If another account is open, use Manage accounts to add or switch to your Business workspace.',
        session?'<a class="primary" href="/workspace/">Open my workspace</a>':login);
    } finally {
      if(!opened)await revoke(candidate);
    }
  }
  function message(error) {
    if(error.status===429 || error.code==='MB429')return 'Too many attempts. Wait a minute before trying again.';
    if(error.code==='MB409')return 'This invitation cannot be accepted right now. Employees can join one company. Check your access with the owner.';
    if(error.code==='MB403' || error.code==='email_not_confirmed')return 'Confirm the invited email address and try again. You can reopen the latest invitation from your inbox.';
    if(error.code==='staff_mfa_required')return 'Complete your admin verification before managing Business access.';
    if(error.code==='weak_password')return 'Choose a stronger password and try again.';
    if(error.code==='invalid_credentials' || error.status===400 && screen!=='new')return 'Unable to sign in. Check your password or use Forgot password.';
    return 'Unable to finish. Check your connection and try again.';
  }
  root.addEventListener('submit',async event=>{
    event.preventDefault();
    const f=event.target;
    if(working || !offer || !token || f!==root.querySelector('#company-join'))return;
    const alert=f.querySelector('[role=alert]'),fields=f.elements;
    const password=fields.password.value,name=fields.full_name?.value.trim();
    if(screen==='new' && (!name || name.length>120))return alert.textContent='Enter your full name.';
    if(!password || screen==='new' && (password.length<8 || password!==fields.confirm.value))
      return alert.textContent='Use at least eight characters and enter the same password twice.';
    if(screen==='login' && !fields.consent.checked)return alert.textContent='Confirm that you agree to join the company.';
    busy(true);
    alert.textContent='';
    try {
      const now=await preview();
      if(closed)return;
      if(!now)return unavailable();
      if(['workspace_id','email','workspace_name','role','expires_at'].some(key=>now[key]!==offer[key]))
        return end('Invitation changed','Ask the company owner for a new invitation so you can review the correct details.');
      if(screen==='new')await create(name,password);
      else await decide(password,screen==='login');
    } catch(error) {
      if(closed)return;
      if(error.code==='MB410')return unavailable();
      alert.textContent=message(error);
    } finally {busy(false);}
  });
  root.addEventListener('click',event=>{
    if(working || closed || !token)return;
    const button=event.target.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-retry'))return start();
    if(offer && ['new','login','decline'].includes(button.dataset.screen))render(button.dataset.screen);
  });
  root.addEventListener('change',event=>{
    if(!event.target.hasAttribute('data-visible'))return;
    for(const input of root.querySelectorAll('[name=password],[name=confirm]'))input.type=event.target.checked?'text':'password';
  });
  window.addEventListener('pagehide',()=>{
    closed=true;
    token=null;
    offer=null;
    root.replaceChildren();
  });
  window.addEventListener('pageshow',event=>{if(event.persisted)unavailable();});
  void start();
})();
