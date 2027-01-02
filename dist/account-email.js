'use strict';

// Browser fallback for the two Android App Links. Do not load runtime.js,
// restore another account or store these one-time credentials anywhere.
(() => {
  const origin='https://mushavobudget.com';
  const path=location.pathname;
  const recovery=path==='/email/reset/';
  const validPath=recovery || path==='/email/confirm/';
  function takeFragment(){
    const fragment=location.hash;
    const exact=validPath && location.href===origin+path+fragment;
    try { history.replaceState(null,'',validPath?path:'/'); }
    catch { return ''; }
    return exact && /^#token_hash=[A-Za-z0-9_-]{32,160}$/.test(fragment) ? fragment.slice(12) : '';
  }
  let hash=takeFragment();
  const root=document.getElementById('app');
  const config=window.MUSHAVO_CONFIG;
  const replacement=recovery?'/forgot-password/':'/resend/';
  const replacementLabel=recovery?'Request a new reset link':'Request a new confirmation email';
  let access='',account='',pending=false,closed=false,expiry,deadline=0;

  function node(tag,text='',attrs={}){
    const element=document.createElement(tag);
    if(text)element.textContent=text;
    return Object.assign(element,attrs);
  }
  function page(title,text,...body){
    document.title=title+' | Mushavo Budget';
    const logo=node('img','',{src:'/assets/mushavo-budget-wb2.png',width:92,height:92,alt:'Mushavo Budget'});
    const heading=node('h1',title,{tabIndex:-1});
    root.replaceChildren(logo,heading,node('p',text),...body,node('a','Back to sign in',{href:'/sign-in/'}));
    heading.focus();
  }
  function clear(){
    closed=true;
    hash=access=account='';
    clearTimeout(expiry);
  }
  function unavailable(){
    clear();
    page('Link unavailable','This link may be incomplete, expired or already used. Open the newest email or request another link.',
      node('a',replacementLabel,{href:replacement,className:'primary'}));
  }
  if (!hash || window.top!==window || config?.siteOrigin!==origin ||
      config.url!=='https://bjmtgskdsuvkkseiarrk.supabase.co' ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.key)) return unavailable();

  // Remove credentials and rendered account information before a possible
  // back-forward cache restore. An in-flight response must not reopen a form.
  window.addEventListener('pagehide',()=>{if(!closed)unavailable();});
  window.addEventListener('hashchange',()=>{
    try { history.replaceState(null,'',path); } catch {}
    unavailable();
  });

  async function request(resource,body,bearer){
    const headers={apikey:config.key,'Content-Type':'application/json'};
    if(bearer)headers.Authorization='Bearer '+bearer;
    const result=await fetch(config.url+'/auth/v1/'+resource,{
      method:bearer?'PUT':'POST',headers,body:JSON.stringify(body),cache:'no-store',
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(18000)
    });
    const data=await result.json().catch(()=>null);
    if(!result.ok)throw {status:result.status,code:data?.error_code};
    return data;
  }

  function resetForm(email){
    const form=node('form','',{id:'auth-reset',method:'post',autocomplete:'on'});
    const identity=node('strong',email,{dir:'auto'});
    // Attribute the password change to the address verified by the link.
    // The update request itself still uses only the temporary recovery token.
    const accountHint=node('span','',{hidden:true});
    accountHint.append(node('input','',{id:'reset-email',name:'email',type:'email',autocomplete:'username',value:email,readOnly:true,hidden:true}));
    const first=node('input','',{id:'reset-password',type:'password',required:true,minLength:8,autocomplete:'new-password',name:'password'});
    const second=node('input','',{id:'reset-confirm',type:'password',required:true,minLength:8,autocomplete:'new-password',name:'confirm'});
    const password=node('label','New password'),confirm=node('label','Confirm new password');
    password.append(first);
    confirm.append(second);
    const alert=node('p');
    alert.setAttribute('role','alert');
    const submit=node('button','Save password',{type:'submit',className:'primary'});
    form.append(identity,accountHint,password,confirm,alert,submit);
    page('Choose a new password','Check the account below, then enter at least eight characters.',form);
    deadline=Date.now()+10*60*1000;
    expiry=setTimeout(unavailable,10*60*1000);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(pending || closed || !access)return;
      if(Date.now()>=deadline)return unavailable();
      if(first.value.length<8 || first.value!==second.value){
        alert.textContent=first.value.length<8?'Use at least eight characters.':'The passwords don’t match.';
        (first.value.length<8?first:second).focus();
        return;
      }
      pending=submit.disabled=first.disabled=second.disabled=true;
      submit.textContent='Saving…';
      alert.textContent='';
      try {
        const updated=await request('user',{password:first.value},access);
        first.value=second.value='';
        if(closed)return;
        if(updated?.id!==account)return unavailable();
        clear();
        page('Password updated','Sign in to Mushavo Budget with your new password.');
      }catch(error){
        if(closed)return;
        if(error.code==='weak_password' || error.code==='same_password'){
          alert.textContent=error.code==='same_password'?'Choose a different password.':'Choose a stronger password and try again.';
          first.value=second.value='';
        }else if(!error.status || error.status===429 || error.status>=500){
          alert.textContent='We couldn’t confirm the change. Wait a moment, then try again.';
        }else return unavailable();
      }finally{
        pending=submit.disabled=first.disabled=second.disabled=false;
        submit.textContent='Save password';
      }
    };
  }

  const label=recovery?'Continue to reset':'Confirm email';
  const verify=node('button',label,{type:'button',className:'primary'});
  const status=node('p');
  status.setAttribute('role','alert');
  page(recovery?'Reset your password':'Confirm your email',recovery?
    'Continue to check your link and choose a new password. If you didn’t request a reset, close this page.':
    'Confirm your email to finish creating your Mushavo Budget account. If you didn’t sign up, close this page.',
    status,verify);
  verify.onclick=async()=>{
    if(pending || closed || !hash)return;
    pending=verify.disabled=true;
    verify.textContent='Checking link…';
    status.textContent='';
    try {
      const result=await request('verify',{type:recovery?'recovery':'signup',token_hash:hash});
      if(closed)return;
      hash='';
      if(!result?.user?.id || !result.user.email_confirmed_at || !result.user.email ||
         typeof result.access_token!=='string' || !result.access_token)return unavailable();
      if(!recovery){
        clear();
        return page('Email confirmed','Your account is ready. Sign in to continue. If you registered to join a company, choose Business and select Join company under Invitations.');
      }
      access=result.access_token;
      account=result.user.id;
      resetForm(result.user.email);
    }catch(error){
      if(closed)return;
      if(error.status && error.status!==429 && error.status<500)return unavailable();
      verify.textContent=label;
      status.textContent=error.status===429?'Please wait a moment before trying again.':
        'We couldn’t check your link. Check your connection and try again.';
    }finally{
      pending=verify.disabled=false;
    }
  };
})();
