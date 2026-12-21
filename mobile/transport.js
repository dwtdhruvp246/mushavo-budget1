'use strict';

// The two same-origin web endpoints cannot run on the local Capacitor origin.
// Keep ordinary Supabase and binary uploads on the existing web transport.
const mobileTransport = (() => {
  const origin = 'https://mushavobudget.com';
  const project = '__APPROVED_PROJECT__';
  const keyDigest = '__PUBLISHABLE_DIGEST__';
  const unavailable = 'This feature needs a connected Mushavo app.';
  const changed = 'Your workspace changed. Open this screen again.';
  const native = () => window.Capacitor?.isNativePlatform?.() === true;

  async function requireNativeBuild() {
    if (!native() || config?.url !== project || config.siteOrigin !== origin ||
        !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.key)) throw Error(unavailable);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(config.key));
    if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('') !== keyDigest) {
      throw Error(unavailable);
    }
  }

  async function requireCustomer(scope) {
    await requireNativeBuild();
    if (!scope?.userId || scope !== data || session?.user?.id !== scope.userId ||
        session?.appAccess?.customer !== true || session.appAccess.staff_mfa_required ||
        !session.access_token) throw Error(changed);
  }

  async function worker(path, body) {
    const scope = data;
    await requireCustomer(scope);
    const options = {
      url: origin + path, method: body ? 'POST' : 'GET',
      headers: {Authorization: 'Bearer ' + session.access_token},
      disableRedirects: true, responseType: 'json', connectTimeout: 6500, readTimeout: body ? 30000 : 6500
    };
    if (body) {
      options.headers['Content-Type'] = 'application/json';
      options.data = body;
    }
    let response;
    try {
      response = await window.Capacitor.Plugins.CapacitorHttp.request(options);
    } catch {
      throw Error('Mushavo could not connect. Check your connection and try again.');
    }
    await requireCustomer(scope);
    if (response?.status !== 200 || !response.data || typeof response.data !== 'object') {
      const detail = response?.status === 400 && typeof response.data?.error === 'string' ? response.data.error : '';
      throw Error(detail || 'Mushavo could not complete this request. Please try again.');
    }
    return response.data;
  }

  async function rates(codes) {
    if (typeof codes !== 'string' || !/^[A-Z]{3}(?:,[A-Z]{3}){0,152}$/.test(codes)) throw Error('Choose valid currencies.');
    return worker('/api/exchange-rates?currencies=' + encodeURIComponent(codes));
  }

  async function importStatement(body) {
    if (typeof body?.csv !== 'string' || new TextEncoder().encode(body.csv).length > 2097152) {
      throw Error('Choose a CSV up to 2 MiB.');
    }
    return worker('/api/statement-import', body);
  }

  const proofProblem = 'This receipt is unavailable. Reopen the payment and try again.';
  async function openProof(payment) {
    const scope = data;
    const path = payment?.proof_path;
    if (!path || !/^[\w-]+\/[\w-]+(?:\.[\w-]+)?$/.test(path) ||
        !path.startsWith(payment.id + '/')) throw Error(proofProblem);
    await signedProof(scope,path,() => payment.proof_path === path &&
      (scope.payments?.includes(payment) || scope.commandPersonal?.payments?.includes(payment)));
  }

  async function openBusinessProof(scope,key,path,current) {
    if (scope?.w?.kind !== 'Business' || typeof path !== 'string' || !path.startsWith('business/'+key+'/') ||
        !/^business\/(income|bill|request|payment)\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.(jpg|png|webp|pdf)$/.test(path)) {
      throw Error(proofProblem);
    }
    await signedProof(scope,path,current);
  }

  async function signedProof(scope,path,current) {
    await requireCustomer(scope);
    if (!current()) throw Error(proofProblem);
    const route = '/object/sign/payment-proofs/' + path;
    try {
      const result = await post('/storage/v1' + route, {expiresIn: 60});
      const prefix = route + '?token=';
      const signed = result?.signedURL;
      if (typeof signed !== 'string' || !signed.startsWith(prefix) ||
          !/^[\w.-]+$/.test(signed.slice(prefix.length))) throw Error(proofProblem);
      await requireCustomer(scope);
      if (!current()) throw Error(proofProblem);
      await window.Capacitor.Plugins.Browser.open({url: project + '/storage/v1' + signed});
    } catch {
      // A failed browser or storage operation can carry the signed URL in its error.
      throw Error(proofProblem);
    }
  }

  // The owner can inspect their own subscription proof without sending a
  // private storage URL or a payment reference to any external application.
  async function requireInvoice(scope,row,button) {
    await requireCustomer(scope);
    const owner=scope.userId;
    const w=scope.w;
    const b=scope.billing;
    if (!w?.id || w.owner_id!==owner || b?.id!==w.id || b.role!=='Owner' ||
        row?.user_id!==owner || (row.workspace_id || row.source_workspace_id)!==w.id ||
        !b.invoices?.includes(row) || !button?.isConnected || button.dataset.id!==row.id ||
        selectedTab()!==(w.kind==='Business'?'Subscription & Billing':'Subscription') ||
        window.phoneLock?.blocked() || document.hidden) throw Error(changed);
  }

  function proofBytes(blob) {
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=reader.onabort=()=>reject(Error(proofProblem));
      reader.readAsDataURL(blob);
    });
  }

  let loadingProof=false;
  async function openBillingProof(scope,row,button) {
    if (loadingProof) return;
    loadingProof=true;
    const finish=globalThis.unsavedWork?.begin();
    let staging;
    try {
      const path=row?.proof_path;
      const parts=typeof path==='string'?path.split('/'):[];
      const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
      if (parts.length!==3 || parts[0]!==row.user_id || parts[1]!==row.id ||
          !uuid.test(parts[0]) || !uuid.test(parts[1]) || !/^[\w-][\w. -]*$/.test(parts[2])) throw Error();
      async function current() {
        await requireInvoice(scope,row,button);
        if (row.proof_path!==path || dlg.open) throw Error();
      }
      await current();
      const route='/object/sign/billing-proofs/'+parts.map(encodeURIComponent).join('/');
      const result=await post('/storage/v1'+route,{expiresIn:60});
      const prefix=route+'?token=',signed=result?.signedURL;
      if (typeof signed!=='string' || !signed.startsWith(prefix) ||
          !/^[\w.-]+$/.test(signed.slice(prefix.length))) throw Error();
      await current();
      const response=await fetch(project+'/storage/v1'+signed,{cache:'no-store',redirect:'error',
        credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(30000)});
      if (!response.ok || Number(response.headers.get('Content-Length'))>10485760) throw Error();
      const blob=await response.blob();
      validateReceipt(blob);
      await current();
      if (blob.type==='application/pdf') {
        const bytes=await proofBytes(blob);
        await current();
        staging='mushavo-proof-'+crypto.randomUUID()+'.pdf';
        await window.Capacitor.Plugins.Filesystem.writeFile({path:staging,directory:cache,data:bytes});
        await current();
        await window.Capacitor.Plugins.MushavoProof.showPdf({path:staging});
      } else {
        const image=new Image();
        image.className='phone-proof';
        image.alt='Proof of subscription payment';
        const url=URL.createObjectURL(blob);
        try {
          image.src=url;
          await image.decode();
          await current();
          modal('Payment proof','');
          dlg.append(image);
          await new Promise(resolve=>dlg.addEventListener('close',resolve,{once:true}));
        } finally {
          image.remove();
          URL.revokeObjectURL(url);
        }
      }
    } catch {
      throw Error('Could not display this proof. Reopen the invoice and try again.');
    } finally {
      if (staging) await discard(staging);
      finish?.();
      loadingProof=false;
    }
  }

  async function printReceipt(scope,row,button,html) {
    if (printing) return;
    printing=true;
    const finish=globalThis.unsavedWork?.begin();
    let sheet;
    try {
      await requireInvoice(scope,row,button);
      if (row.status!=='Approved' || !row.receipt || dlg.open) throw Error();
      sheet=document.createElement('section');
      sheet.className='bl-print phone-receipt';
      sheet.innerHTML=html;
      document.body.append(sheet);
      document.body.classList.add('phone-print-receipt');
      await window.Capacitor.Plugins.MushavoPrint.printReceipt();
    } catch {
      throw Error('Could not print this receipt. Reopen the invoice and try again.');
    } finally {
      sheet?.remove();
      document.body.classList.remove('phone-print-receipt');
      finish?.();
      printing=false;
    }
  }

  // A selected app may read the report after the native chooser has returned.
  // Keep it briefly in private cache. Sweep old exports on restart after process loss.
  const grace = 10 * 60 * 1000;
  const cache = 'CACHE';
  const reportName = /^mushavo-(?:\d{4}-\d\d|business-\d{4}-\d\d-\d\d|(?:invoice-audit|payments)-\d{4}-\d\d-\d\d-to-\d{4}-\d\d-\d\d)-[a-f0-9-]{36}\.csv$/;
  async function discard(path) {
    try { await window.Capacitor.Plugins.Filesystem.deleteFile({path, directory:cache}); }
    catch { /* The OS may already have cleared its cache. */ }
  }
  async function sweep() {
    await requireNativeBuild();
    const {files} = await window.Capacitor.Plugins.Filesystem.readdir({path:'',directory:cache});
    for (const file of files) {
      if (file.type !== 'file' || !reportName.test(file.name) || !Number.isFinite(file.mtime)) continue;
      const remaining = file.mtime + grace - Date.now();
      if (remaining <= 0) await discard(file.name);
      else setTimeout(() => discard(file.name), Math.min(remaining,grace));
    }
  }
  void sweep().catch(() => {});

  let printing = false;
  async function printReport(scope) {
    if (printing) return;
    printing = true;
    try {
      await requireCustomer(scope);
      if (selectedTab() !== 'Reports') throw Error(changed);
      await window.Capacitor.Plugins.MushavoPrint.print();
    } catch {
      throw Error('Could not open the print preview. Reopen the report and try again.');
    } finally { printing = false; }
  }

  let sharing = false;
  async function shareReport(period, csv, business = false) {
    if (sharing) return;
    const scope = data;
    if (business) {
      if (scope?.w?.kind !== 'Business' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(period)) {
        throw Error('Choose a company report date.');
      }
    } else if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw Error('Choose a report month.');
    const path = (business ? 'mushavo-business-' : 'mushavo-') + period + '-' + crypto.randomUUID() + '.csv';
    return shareCSV(path,csv,()=>requireCustomer(scope));
  }

  async function sharePayments(start,end,csv,active) {
    const scope = data;
    const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
    if (!date(start) || !date(end) || end < start) throw Error('Choose valid payment dates.');
    async function verify() {
      await requireCustomer(scope);
      const w = scope.w;
      if (selectedTab() !== 'Reports' || !['Personal','Family'].includes(w?.kind) || w.plan !== w.kind ||
          w.suspended || !(Date.parse(w.paid_through) > Date.now()) || !active()) throw Error(changed);
    }
    const path = 'mushavo-payments-'+start+'-to-'+end+'-'+crypto.randomUUID()+'.csv';
    return shareCSV(path,csv,verify);
  }

  // The website checks each audit page and reconciles the totals before calling
  // this handoff. Confirm the same verified operator and screen around the write.
  async function shareAudit(report,csv,active) {
    const view = adminData;
    const date = /^\d{4}-\d{2}-\d{2}$/;
    if (!date.test(report?.start) || !date.test(report?.end)) throw Error('Choose a valid report period.');
    async function verify() {
      await requireNativeBuild();
      if (!active() || !view || adminData!==view || view.finance!==report || view.role!=='Super Admin' ||
          !session?.access_token || session.user?.id!==view.userId || selectedTab()!=='Analytics' ||
          session.appAccess?.staff_role!=='Super Admin' || session.appAccess.staff_mfa_required) throw Error(changed);
    }
    const path = 'mushavo-invoice-audit-'+report.start+'-to-'+report.end+'-'+crypto.randomUUID()+'.csv';
    return shareCSV(path,csv,verify);
  }

  async function shareCSV(path,csv,verify) {
    if (sharing) throw Error('Another report is being shared.');
    sharing = true;
    let started = false;
    try {
      await verify();
      const {Filesystem, Share} = window.Capacitor.Plugins;
      started = true;
      const {uri} = await Filesystem.writeFile({path, directory:cache, data:csv, encoding:'utf8'});
      await verify();
      const file = new URL(uri);
      if (file.protocol !== 'file:' || file.host || file.search || file.hash || !file.pathname.endsWith('/' + path)) throw Error();
      await Share.share({title:'Mushavo Budget report', dialogTitle:'Share CSV report', files:[file.href]});
      setTimeout(() => discard(path), grace);
    } catch {
      if (started) await discard(path);
      throw Error('The report was not shared. Try again to choose a destination.');
    } finally {
      sharing = false;
    }
  }

  return Object.freeze({requireNativeBuild, rates, importStatement, openProof, openBusinessProof, openBillingProof, printReceipt, shareReport, sharePayments, shareAudit, printReport});
})();
