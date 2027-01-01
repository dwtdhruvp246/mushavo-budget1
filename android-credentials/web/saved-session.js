'use strict';

// MushavoSession serializes writes, encrypts the two strings with AndroidKeyStore
// and commits an AtomicFile. The native userId field tracks the selected account.
// No browser store, bearer token, password or role grants are persisted here.
const savedSession=(()=>{
  const bridge=window.Capacitor;
  const vault=bridge?.isNativePlatform?.() && bridge.Plugins?.MushavoSession;
  const marker='mb2:';
  let rows=[],active='',head='',opened=false,stopped=false,operating=false,starting=false;
  let queue=Promise.resolve(),retrying=false,epoch=0;
  const uid=s=>s?.user?.id;
  const proof=workspaceProfiles.verification(revoke);
  const lookup=id=>rows.find(r=>uid(r)===id);
  const entries=()=>rows;
  const profileName=p=>p==='personal'||p==='business';
  const mixed=s=>!!s && workspaceProfiles.mixed(s) && profileName(s.workspaceProfile) &&
    s.appAccess?.customer===true && !s.appAccess.staff_mfa_required;
  const view=s=>profileName(s?.workspaceProfile)?s.workspaceProfile:s?.accountType;
  const {pairable,canStore}=workspaceProfiles;
  const blocked=()=>stopped || leaving || !window.phoneLock || window.phoneLock.blocked() || document.hidden;
  const isCurrent=id=>!!id && !stopped && active===id && uid(session)===id;
  const busy=()=>blocked() || !!pendingAccountWrites || globalThis.unsavedWork?.hasPending?.() ||
    window.phoneEmail?.active?.() || window.phoneForms?.active?.();
  const changed=()=>sessionError('The signed-in account changed.','session_changed');
  const expired=()=>sessionError('Please sign in again.','session_expired');
  const invalid=e=>['session_expired','account_unavailable'].includes(e?.code)||[400,401,403].includes(e?.status);
  const requireIdle=()=>{if(busy())throw Error('Finish your current work and unlock the app before changing accounts.');};
  const text=(s,max)=>typeof s==='string' && s.trim() && s.length<=max;
  const message='Could not confirm which accounts are saved. Reopen the app to check your sign-ins.';
  function guard(rev){
    if(blocked() || rev!==epoch || !opened)throw changed();
  }
  function reduce(s) {
    if(!text(uid(s),128)||!text(s.refresh_token,7900)||
       !['business','personal','staff','legacy','pending'].includes(s.accountType))throw Error(message);
    // Save display preferences together with the single encrypted refresh
    // credential. The server must confirm availability again before use.
    const row={user:{id:uid(s),email:String(s.user.email||'').slice(0,320)},accountType:s.accountType,refresh_token:s.refresh_token};
    if(s.accountType==='legacy'||s.accountType==='staff'){
      if(profileName(s.workspaceProfile))row.workspaceProfile=s.workspaceProfile;
      if(profileName(s.pendingProfile))row.pendingProfile=s.pendingProfile;
      if(Array.isArray(s.savedProfiles))row.savedProfiles=[...new Set(s.savedProfiles.filter(profileName))];
    }
    return row;
  }
  function validate(list,id) {
    if(list.length>2 || id && !list.some(r=>uid(r)===id))throw Error(message);
    if(list.length===2)workspaceProfiles.validatePair(list[0],list[1]);
  }
  function unpack(record) {
    if(!record || !record.userId && !record.refreshToken)return {list:[],id:''};
    const {userId,refreshToken}=record;
    if(!text(userId,128)||!text(refreshToken,8192))throw Error(message);
    // A 1.3.40 record is upgraded only after a successful rotation for the same user.
    if(!refreshToken.startsWith(marker))return {list:[reduce({user:{id:userId},refresh_token:refreshToken,accountType:'pending'})],id:userId};
    const parsed=JSON.parse(refreshToken.slice(marker.length));
    if(parsed.v!==2 || typeof parsed.id!=='string'||!Array.isArray(parsed.rows)||!parsed.rows.length)throw Error(message);
    const list=parsed.rows.map(reduce);
    validate(list,parsed.id);
    if(userId!==(parsed.id||uid(list[0])))throw Error(message);
    return {list,id:parsed.id};
  }
  function hide(){
    proof.cancel();
    ++loadGeneration;
    data=adminData=null;
    window.phonePolicy?.clear();
    window.phoneLock?.protect?.();
    window.androidInbox?.clear();
    window.liveWorkspace?.pause?.();
    window.phoneEmail?.clear?.();
    window.phoneForms?.clear?.();
    if(dlg.open)dlg.close();
    window.Capacitor?.Plugins?.MushavoProof?.closePdf?.().catch(()=>{});
    root.replaceChildren();
    document.getElementById('toast').textContent='';
  }
  function failClosed(){
    stopped=true; ++epoch;
    hide();session=null; rows=[];active='';
    root.innerHTML='<main class="mobile-wait"><section><p role="alert">'+message+'</p><button id="account-reload" class="primary">Reopen</button></section></main>';
    document.getElementById('account-reload').onclick=()=>location.replace('/app.html');
  }
  const recordKey=r=>JSON.stringify([r?.userId||'',r?.refreshToken||'']);
  function update(change) {
    const rev=epoch;
    const job=queue.then(async()=>{
      guard(rev);
      const next=change(rows.slice(),active);
      const list=next.list.map(reduce), id=next.id;
      validate(list,id);
      const blob=marker+JSON.stringify({v:2,id,rows:list});
      if(blob.length>8192)throw Error('The sign-in is too large to save safely on this phone.');
      const nextRecord=list.length?{userId:id||uid(list[0]),refreshToken:blob}:null;
      if(head===recordKey(nextRecord))return;
      try {
        if(recordKey(await vault.read())!==head)throw changed();
        guard(rev);
        if(nextRecord)await vault.save(nextRecord);else await vault.clear();
        if(recordKey(await vault.read())!==recordKey(nextRecord))throw Error(message);
        head=recordKey(nextRecord);
        rows=list;active=id;
      }catch{failClosed();throw Error(message);}
    });
    queue=job.catch(()=>{});
    return job;
  }
  function upsert(value,select=false){
    const next=reduce(value);
    return update((list,id)=>{
      const n=list.findIndex(r=>uid(r)===uid(next));
      if(n<0)list.push(next);else list[n]=next;
      return {list,id:select?uid(next):id};
    });
  }
  function drop(id){
    return update((list,current)=>({list:list.filter(s=>uid(s)!==id),id:id===current?'':current}));
  }
  async function exclusive(fn){
    if(operating || starting || !opened || stopped)throw Error('Wait for the current account change to finish.');
    operating=true;
    try{await queue; return await fn(epoch);}finally{operating=false;}
  }
  async function verify(value,previous=null,requested=''){
    const id=uid(value);
    if(!id || !value.access_token || !value.refresh_token)throw expired();
    const call=name=>api('/rest/v1/rpc/'+name,{method:'POST',body:{},token:value.access_token,signal:AbortSignal.timeout(15000)},false);
    // Independent self checks use the same token. Preserve access denial priority
    // even when context fails first or access is revoked during the request.
    const accessRequest=call('app_access');
    const contextRequest=call('account_context').then(context=>({context}),error=>({error}));
    const access=await accessRequest;
    const staff=access?.staff_mfa_required===true || ['Super Admin','Finance','Support'].includes(access?.staff_role);
    if(!staff && access?.customer!==true)throw sessionError(accountUnavailable,'account_unavailable');
    const result=await contextRequest;
    if('error' in result)throw result.error;
    const context=result.context;
    if(context?.user_id!==id || !['personal','business','legacy','staff'].includes(context.account_type) ||
       (context.account_type==='staff')!==staff)throw sessionError(accountUnavailable,'account_unavailable');
    return workspaceProfiles.apply({...value,appAccess:access,accountType:context.account_type},context,previous,requested);
  }
  async function rotate(row){
    const s=await api('/auth/v1/token?grant_type=refresh_token',{method:'POST',token:null,
      body:{refresh_token:row.refresh_token},signal:AbortSignal.timeout(15000)},false);
    if(!s?.access_token||!s.refresh_token||uid(s)!==uid(row))throw expired();
    return s;
  }
  async function refreshRow(row,rev){
    const fresh=await rotate(row);
    guard(rev);
    // Persist the rotated credential before the access check, including on a temporary outage.
    await upsert({...row,...fresh,accountType:row.accountType});
    const verified=await verify(fresh,row);guard(rev);
    // Never restore a saved customer shortcut as a staff console, another
    // workspace or an unverified sign-in, even after its companion signs out.
    if((rows.length>1 || row.workspaceProfile) &&
       (row.accountType!==verified.accountType || view(row)!==view(verified) ||
        rows.length>1 && !pairable(verified)))throw expired();
    return verified;
  }
  async function revoke(s) {
    try {
      const value=s.access_token?s:await rotate(s);
      await api('/auth/v1/logout?scope=local',{method:'POST',token:value.access_token,body:{},signal:AbortSignal.timeout(4500)},false);
      return true;
    }catch{return false;}
  }
  async function login(value,requested='') {
    return exclusive(async rev=>{
      guard(rev);
      if(session || active)throw changed();
      let next;
      try {
        next=await verify(value,null,requested); guard(rev);
        if(session || active)throw changed();
        if(rows.length && !lookup(uid(next)))workspaceProfiles.validatePair(rows[0],next);
        await upsert(next,true);
      }catch(e){if(!stopped && value.access_token)await revoke(value);throw e;}
      guard(rev);setSession(next,true);
      return next.appAccess;
    });
  }
  async function activeProfile(rev){
    const owner=active,profile=view(session);
    if(!isCurrent(owner)||!mixed(session))throw changed();
    if(session.expires_at && Date.now()>=session.expires_at*1000)await refreshSession();
    requireIdle();guard(rev);
    if(!isCurrent(owner)||view(session)!==profile)throw changed();
    const before=session;
    const current=await verify(before,before);
    requireIdle();guard(rev);
    if(!isCurrent(owner)||session.access_token!==before.access_token||
       current.accountType!==before.accountType||view(current)!==profile||
       (before.appAccess.staff_role||null)!==(current.appAccess.staff_role||null))throw changed();
    if(!mixed(current)){
      // The selected workspace remains valid, but the other grant ended.
      // Prune its shortcut immediately, even if the app stays open.
      await upsert(current);guard(rev);
      setSession(current,true);
      if(!pairable(current))root.querySelectorAll('[data-account-menu],[data-manage-accounts]').forEach(b=>b.remove());
      throw sessionError('The other workspace is no longer available. You’re still signed in to '+
        workspaceProfiles.label(profile)+'.','profile_removed');
    }
    return current;
  }
  async function add({email,password,profile='',code='',factor='',form=null}){
    return exclusive(async rev=>{
      requireIdle();guard(rev);
      const owner=active,original=view(session);
      const shared=mixed(session) && workspaceProfiles.sameEmail(session,email);
      if(!isCurrent(owner))throw changed();
      if(rows.length!==1 || session.savedProfiles?.length>1)
        throw Error('Sign out of an account before adding another.');
      if(!shared && !pairable(session))throw changed();
      workspaceProfiles.checkAdditional(session,email,profile);
      if(shared){
        if(profile!==workspaceProfiles.other(original)||session.savedProfiles?.includes(profile))
          throw Error('Choose the other workspace type for this email.');
      }
      const prior=proof.take(form,owner,profile,email);
      let raw;
      try{
        raw=prior?.raw||await api('/auth/v1/token?grant_type=password',{method:'POST',token:null,
          body:{email,password},signal:AbortSignal.timeout(15000)},false);
        requireIdle();guard(rev);
        if(!workspaceProfiles.sameEmail(raw,email) || shared!==(uid(raw)===owner))throw changed();
        const next=shared ? await verify(raw,null,profile) :
          await workspaceProfiles.completeAdditional(raw,profile,verify,code,factor);
        requireIdle();guard(rev);
        if(shared){
          // The password grant proves this identity. Never replace a verified
          // staff session (or its second factor) with the temporary grant.
          if(uid(next)!==owner)throw changed();
          if(raw.access_token!==session?.access_token){
            const revoked=await revoke(raw);raw=null;
            if(!revoked)throw Error('Could not finish verifying this sign-in. Please try again.');
          }
          requireIdle();guard(rev);
          if(!isCurrent(owner)||!mixed(session)||view(session)!==original)throw changed();
          const current=await activeProfile(rev);
          if(!current.workspaceProfiles.includes(profile))throw changed();
          const saved={...current,savedProfiles:[original,profile]};
          await upsert(saved);guard(rev);
          setSession(saved,true);
          return {id:profile,accountType:profile,active:false};
        }
        if(!workspaceProfiles.sameEmail(next,email) || uid(next)===owner)throw changed();
        if(session.expires_at && Date.now()>=session.expires_at*1000)await refreshSession();
        requireIdle();guard(rev);
        const before=session;
        const current=await verify(before,before);
        requireIdle();guard(rev);
        if(!isCurrent(owner)||session.access_token!==before.access_token||view(current)!==original||
           current.accountType!==before.accountType||current.appAccess.staff_role!==before.appAccess.staff_role)throw changed();
        validate([current,next],owner);
        await upsert(next);
        return {accountType:view(next)};
      }catch(e){
        if(!stopped && proof.hold(e,raw,form,owner,profile,prior))throw e;
        if(raw?.access_token && !stopped && raw.access_token!==session?.access_token)await revoke(raw);
        throw e;
      }
    });
  }
  async function unlink(){
    const ok=await window.androidPush?.unlink(session?.access_token||null);
    return ok!==false;
  }
  function navigate(path){
    stopped=leaving=true;++epoch;hide();session=null;
    rows=[];active='';sessionStorage.removeItem('mb.session');
    sessionStorage.removeItem('mb.intent');
    location.replace(path);
  }
  async function switchTo(id){
    return exclusive(async rev=>{
      requireIdle();guard(rev);
      if(profileName(id)){
        if(!mixed(session)||!isCurrent(active)||rows.length!==1||view(session)===id||
           !session.savedProfiles?.includes(id))throw changed();
        const checked=await activeProfile(rev);
        if(!checked.workspaceProfiles.includes(id)||!checked.savedProfiles?.includes(id))throw changed();
        const detached=await unlink();
        requireIdle();guard(rev);
        if(!isCurrent(uid(checked))||session.access_token!==checked.access_token)throw changed();
        await upsert({...checked,workspaceProfile:id},true);
        navigate('/app.html'+(detached?'':'?alerts=review'));
        return;
      }
      const row=lookup(id),previous=active;
      if(!row||id===active||!canStore(row)||active && (!isCurrent(active)||!pairable(session)))throw changed();
      let next;
      try{next=await refreshRow(row,rev);}
      catch(e){if(invalid(e)&&!stopped)await drop(id);throw e;}
      if(!pairable(next)||next.accountType!==row.accountType||view(next)!==view(row)){await drop(id);throw expired();}
      requireIdle();guard(rev);
      if(active!==previous)throw changed();
      if(active)workspaceProfiles.validatePair(session,next);
      const detached=await unlink();
      requireIdle();guard(rev);
      await upsert(next,true);
      navigate('/app.html'+(detached?'':'?alerts=review'));
    });
  }
  async function signOut({all=false,expiredSession=false}={}){
    return exclusive(async rev=>{
      guard(rev);
      if(!expiredSession && busy() && session && !confirm('Leave without saving and sign out?'))return;
      const id=active,targets=rows.filter(r=>all||uid(r)===id).map(r=>uid(r)===uid(session)?session:r);
      if(!targets.length && !all)return;
      const detached=await unlink();guard(rev);
      if(all)await update(()=>({list:[],id:''}));else await drop(id);
      hide();
      const ok=(await Promise.all(targets.map(revoke))).every(Boolean);
      if(all||!rows.length)sessionStorage.clear();
      navigate('/app.html'+(!ok||!detached?'?signout=local':expiredSession?'?access=unavailable':''));
    });
  }
  async function abandon(){
    if(stopped)return;
    try{await signOut({expiredSession:true});}catch{if(!stopped)failClosed();}
  }
  function retry(){
    if(stopped)return;
    retrying=true;hide();
    root.innerHTML='<main class="mobile-wait"><section><p role="alert">Could not verify this sign-in. Reconnect and try again.</p><button id="retry-session" class="primary">Try again</button> <button type="button" data-signout>Sign out</button></section></main>';
    document.getElementById('retry-session').onclick=()=>location.replace('/app.html');
  }
  async function start(){
    if(starting||stopped||blocked())return;
    starting=true;retrying=false;
    const rev=epoch;
    try{
      await mobileTransport.requireNativeBuild();
      if(!vault)throw Error(message);
      const record=await vault.read();
      const {list,id}=unpack(record);
      head=recordKey(record);rows=list;active=id;opened=true;guard(rev);
      if(id){
        root.innerHTML='<main class="mobile-wait" role="status">Restoring your sign-in…</main>';
        const next=await refreshRow(lookup(id),rev);
        await upsert(next,true);guard(rev);
        setSession(next,true);
      }else if(!rows.length)await unlink();
      guard(rev);openPhone();
    }catch(e){
      if(stopped)return;
      if(!opened)return failClosed();
      if(invalid(e)&&active&&!blocked()){starting=false;await abandon();return;}
      retry();
    }finally{starting=false;}
  }
  async function verifyScreen(){
    const subject=uid(session),type=session.accountType,scope=data,when=epoch;
    const profile=session.workspaceProfile;
    const previousRole=session.appAccess?.staff_role;
    await checkAccess();
    guard(when);
    if(!isCurrent(subject) || session.accountType!==type || previousRole!==session.appAccess?.staff_role ||
       profile!==session.workspaceProfile)throw changed();
    if(!scope?.w)return;
    const list=await api('/rest/v1/workspaces?select=id,kind,owner_id,suspended&order=id',
      {signal:AbortSignal.timeout(15000)});
    const space=list.find(w=>w.id===scope.w.id);
    const business=view(session)==='business';
    const companies=list.filter(w=>w.kind==='Business');
    if(!space || space.kind!==scope.w.kind || space.suspended || space.owner_id!==scope.w.owner_id ||
       (profile && business!==(space.kind==='Business'))||
       (business && companies.length>1 && companies.some(w=>w.owner_id!==subject)))throw changed();
    if((business||profile) && scope.spaces.some(s=>!list.some(w=>w.id===s.id &&
       w.kind===s.kind && w.owner_id===s.owner_id && !!s.suspended===!!w.suspended)))throw changed();
    if(space.owner_id!==subject){
      const role=await api('/rest/v1/rpc/member_role',{method:'POST',body:{w:space.id},signal:AbortSignal.timeout(15000)});
      if(!role || role!==scope.role)throw changed();
    }
    guard(when);
    if(scope!==data||!isCurrent(subject))throw changed();
  }
  async function resume(){
    if(blocked())return false;
    await queue;
    if(blocked())return false;
    if(!opened||retrying||starting){if(!starting)location.replace('/app.html');return false;}
    if(session){
      try{
        if(recordKey(await vault.read())!==head)throw changed();
        await verifyScreen();
        if(blocked() || !isCurrent(uid(session)))return false;
      }catch(e){if(invalid(e))await abandon();else retry();return false;}
    }
    return true;
  }
  function persist(s){
    if(!s || !isCurrent(uid(s)))throw changed();
    const job=upsert(s);
    job.catch(()=>{if(!stopped)failClosed();});
    return job;
  }
  // Android's lock screen offers a sign-out action while reading credentials
  // is still forbidden. Erase the local snapshot without revealing an identity.
  async function lockedExit(){
    if(operating || leaving || !vault || !window.phoneLock?.blocked())return;
    operating=true;
    try{
      await queue;
      await window.androidPush?.unlink(null);
      await vault.clear();
      sessionStorage.clear();
      navigate('/app.html?signout=local');
    }catch{
      // The native screen remains in front and its sign-out control retries.
      window.phoneLock?.protect?.();
    }finally{operating=false;}
  }
  function pause(){++epoch;}
  function createMenu() {
    const customer=()=>(pairable(session)||mixed(session)) && isCurrent(uid(session));
    const kind=row=>workspaceProfiles.label(view(row));
    const glyph=row=>view(row)==='business'?
      '<path d="M3 7h18v13H3zM9 7V4h6v3M3 12q9 4 18 0M12 12v4"/>':
      '<path d="M3 11 12 3l9 8M5 9v11h14V9M10 20v-6h4v6"/>';
    function icon(row) {
      return '<span class="identity-icon" data-kind="'+safe(view(row))+'"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">'+glyph(row)+'</svg></span>';
    }
    function rowInfo(row,full=false) {
      const email=String(row.user.email||''),at=email.lastIndexOf('@');
      const mask=at>0?email.slice(0,Math.min(at,2))+'•••'+(at>3?email[at-1]:'')+email.slice(at):'Saved sign-in';
      return icon(row)+'<span class="identity-label"><strong>'+safe(kind(row))+'</strong><small><bdi>'+
        safe(full&&email?email:mask)+'</bdi></small></span>';
    }
    const notice='<p class="error" role="alert" hidden></p>';
    function button() {
      if(!customer())return '';
      const name=accountDisplayName(session.user);
      return '<button type="button" data-account-menu aria-haspopup="dialog" aria-label="Manage accounts, '+safe(kind(session))+'">'+
        '<span class="identity-avatar" aria-hidden="true">'+safe(accountInitials(name))+'</span>'+
        '<span class="identity-label"><strong dir="auto">'+safe(name)+'</strong><small>'+safe(kind(session))+'</small></span>'+
        '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.7"/></svg></button>';
    }
    function resume() {
      // Invitation, recovery and checkout pages have their own verification
      // destinations. Only offer a clean workspace here on ordinary sign-in.
      if(session || !['/sign-in','/app.html'].includes(loc()))return '';
      const params=new URLSearchParams(location.search);
      const warning=params.get('signout')==='local'?
        '<p role="status">Signed out on this device. Server sign-out could not be confirmed.</p>':'';
      if(params.has('next') && params.get('next')!=='reminder')return warning;
      const rows=entries().filter(canStore);
      if(!rows.length)return warning;
      return warning+'<section class="identity-panel identity-resume" aria-label="Saved sign-ins">'+
        '<h2>Continue with a saved account</h2>'+rows.map(row=>
          '<button type="button" class="identity-row" data-account-resume="'+safe(uid(row))+'">'+rowInfo(row)+
          '<span class="identity-action">Open</span></button>').join('')+notice+
        '<p class="identity-other">Or sign in with your email</p></section>';
    }
    function show(message='') {
      proof.cancel();
      if(!customer())return;
      const shared=rows.length===1 && mixed(session),target=workspaceProfiles.other(view(session));
      const other=shared?(session.savedProfiles?.includes(target)?{user:session.user,accountType:target}:null):
        entries().find(r=>uid(r)!==uid(session));
      const select=other?'<button type="button" class="identity-row" data-account-switch="'+safe(shared?target:uid(other))+'">'+
        rowInfo(other)+'<span class="identity-action">Switch</span></button>':
        '<button type="button" data-account-add><span aria-hidden="true">＋</span> Add another account</button>';
      modal('Accounts','<div class="identity-panel"><p class="identity-caption">On this device</p>'+
        '<div class="identity-row identity-current">'+rowInfo(session,true)+'<span class="identity-state">Current</span></div>'+
        select+'<p class="identity-help">'+(shared?
          (other?'Both workspaces use this sign-in. Signing out closes both.':'You can add your other workspace or sign in with a different email.'):
          (other?'Both accounts stay signed in when you switch.':'Keep up to two accounts signed in. Use your other email address.'))+'</p>'+
        '<p role="status" class="identity-result">'+safe(message)+'</p>'+notice+
        '<div class="identity-footer"><button type="button" data-account-out>'+(shared&&other?'Sign out of both workspaces':'Sign out of this account')+'</button>'+
        (!shared&&other?'<button type="button" data-account-all>Sign out of both accounts</button>':'')+'</div></div>');
    }
    function addForm() {
      // Credential fields are never financial drafts. The account API checks
      // unrelated unsaved forms and writes before and after authentication.
      const shared=mixed(session);
      modal('Add another account','<form class="identity-panel fields" method="post" data-account-form data-filter-form>'+
        workspaceProfiles.toggle(workspaceProfiles.other(view(session)))+
        '<p>'+(shared?'Keep this email for your other workspace, or enter a different account’s email.':'Sign in to your other account. You’ll stay in your current account until you switch.')+'</p>'+
        '<label>Email<input type="email" name="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" '+
        (shared?'value="'+safe(session.user.email)+'" ':'')+'required></label>'+
        '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>'+
        notice+'<button type="submit" class="dark">Add account</button>'+
        '<button type="button" data-account-back>Back to accounts</button></form>');
      dlg.querySelector(shared?'input[name=password]':'input[name=email]').focus();
    }
    function problem(error) {
      if(error.code==='session_expired' || error.code==='account_unavailable' || error.code==='session_changed')
        return 'This saved sign-in is no longer available. Sign in again to continue.';
      if(error.status===429)return 'Too many attempts. Please try again later.';
      if(error.status===400||error.status===401||error.status===403)return 'Check the email and password and confirm your email before signing in.';
      if(error.status || error instanceof TypeError)return 'Unable to reach Mushavo Budget. Check your connection and try again.';
      return error.message||'Please try again.';
    }
    function report(panel,message) {
      const line=panel.querySelector('[role=alert]');
      line.hidden=false;
      line.textContent=message;
    }
    async function perform(panel,operation) {
      if(!panel?.isConnected || panel.hasAttribute('aria-busy'))return;
      const owner=uid(session);
      const controls=[...panel.querySelectorAll('button,input,select'),dlg.querySelector('[data-close]')].filter(Boolean);
      panel.setAttribute('aria-busy','true');
      controls.forEach(b=>b.disabled=true);
      try {await operation();}
      catch(error) {
        if(uid(session)!==owner || !panel.isConnected)return;
        if(panel.matches('[data-account-form]')){
          panel.elements.password.value='';
          if(panel.elements.code)panel.elements.code.value='';
          if(error.factors){
            workspaceProfiles.promptForCode(panel,error.factors);
            return;
          }
          if(!error.retryCode){proof.cancel();proof.reset(panel);}
        }
        if(error.code==='profile_removed'){
          modal('Accounts','<div class="identity-panel"><p role="alert">'+safe(error.message)+
            '</p><button type="button" class="dark" data-close>Continue</button></div>');
          return;
        }
        if(panel.querySelector('[data-account-switch]') && entries().length<2) {
          show();
          panel=dlg.querySelector('.identity-panel');
        } else if(!owner) {
          for(const b of panel.querySelectorAll('[data-account-resume]'))if(!lookup(b.dataset.accountResume))b.remove();
        }
        if(panel)report(panel,problem(error));
      } finally {
        panel?.removeAttribute('aria-busy');
        controls.forEach(b=>b.disabled=false);
        if(panel?.isConnected && panel.elements?.code)panel.elements.code.focus();
      }
    }
    document.addEventListener('cancel',event=>{
      if(event.target===dlg && dlg.querySelector('.identity-panel[aria-busy]'))event.preventDefault();
    },true);
    window.addEventListener('pagehide',()=>proof.cancel());
    document.addEventListener('close',event=>{
      if(event.target===dlg && !dlg.open)proof.cancel();
      // Drop closed forms and previews so an old company or sign-in cannot
      // remain attached to the shared dialog after navigation.
      if(event.target===dlg && !dlg.open && dlg.querySelector('.identity-panel,[data-brand-form]'))dlg.replaceChildren();
    },true);
    document.addEventListener('input',event=>{
      const {name,form}=event.target;
      if((name!=='email' && name!=='workspace_profile') || !form?.matches('[data-account-form],[data-form="login"]'))return;
      const line=form.querySelector('[role=alert]');
      if(line){line.hidden=true;line.textContent='';}
      if(form.matches('[data-account-form]'))proof.changed(form);
    },true);
    document.addEventListener('submit',event=>{
      const f=event.target;
      if(!f.matches?.('[data-account-form]'))return;
      event.preventDefault();
      if(!customer() || !dlg.open || !dlg.contains(f))return;
      proof.changed(f);
      const email=f.elements.email.value.trim().toLowerCase();
      const password=f.elements.password.value,profile=f.elements.workspace_profile.value;
      const shared=mixed(session) && workspaceProfiles.sameEmail(session,email);
      void perform(f,async()=>{
        const added=await add({email,password,profile,form:f,code:f.elements.code?.value,factor:f.elements.factor?.value});
        f.elements.password.value='';
        if(dlg.open && f.isConnected)show(kind(added)+(shared?' workspace':' account')+' added. Select Switch to open it.');
      });
    },true);
    document.addEventListener('click',event=>{
      const b=event.target.closest?.('button');
      if(!b||b.disabled)return;
      const a=b.dataset,panel=b.closest('.identity-panel');
      if(a.accountResume && !session && panel?.matches('.identity-resume'))
        return void perform(panel,()=>switchTo(a.accountResume));
      if(!customer())return;
      if('accountMenu' in a || 'manageAccounts' in a) {
        if(dlg.open || globalThis.phoneLock?.blocked?.())return;
        if(typeof setWorkspaceDrawer==='function')setWorkspaceDrawer(false);
        show();
        return;
      }
      if(!panel || !dlg.open || !dlg.contains(panel))return;
      if('accountBack' in a)return show();
      if('accountAdd' in a) {
        if(busy())return report(panel,'Finish your current work before adding another account.');
        return addForm();
      }
      if(a.accountSwitch)return void perform(panel,()=>switchTo(a.accountSwitch));
      if('accountOut' in a)return void perform(panel,()=>signOut());
      if('accountAll' in a && confirm('Sign out of both accounts on this device?'))
        void perform(panel,()=>signOut({all:true}));
    });
    return {button,resume,customer};
  }

  const menu=createMenu();
  const controls=Object.freeze({isCurrent,list:()=>rows.length===1 && mixed(session)?
    session.savedProfiles.map(id=>({id,accountType:id,active:id===session.workspaceProfile})):
    rows.map(r=>({id:uid(r),accountType:view(r),active:uid(r)===active})),
    switchTo,signOut,add});
  return Object.freeze({start,login,persist,signOut,lockedExit,abandon,pause,resume,menu,controls,flush:async()=>{await queue;if(stopped)throw changed();},
    isCurrent,assertCurrent:id=>{if(!isCurrent(id))throw changed();},
    get active(){return active;},get paired(){return rows.length>1;},get opened(){return opened;},get stopped(){return stopped;},get operating(){return operating;}});
})();
const userAccounts=savedSession.menu;
globalThis.mushavoAccounts=savedSession.controls;
