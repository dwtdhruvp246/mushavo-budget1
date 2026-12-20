'use strict';

// Adapt copies of the customer screens. Refuse drift in the affected web flows.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {Script} = require('node:vm');
const production = require('../config/production.json');

module.exports = function installTransport(dir) {
  if (fs.realpathSync(dir) === fs.realpathSync(path.join(__dirname, '../dist'))) {
    throw Error('Mobile transport must run on a separate bundle.');
  }
  if (production.siteOrigin !== 'https://mushavobudget.com' ||
      !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(production.url) ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(production.key)) {
    throw Error('Review the approved mobile service configuration.');
  }
  const files = new Map();
  function change(file, before, after) {
    const source = files.get(file) ?? fs.readFileSync(path.join(dir,file),'utf8').replaceAll('\r\n','\n');
    if (source.indexOf(before) < 0 || source.indexOf(before) !== source.lastIndexOf(before)) {
      throw Error(file + ' changed. Review the mobile transport adapter before building.');
    }
    files.set(file, source.replace(before, () => after));
  }

  const ratesOptions = "headers:{Authorization:'Bearer '+session.access_token},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(6500)";
  change('app.js', `    const params=new URLSearchParams({currencies:codes});
    const response=await fetch('/api/exchange-rates?'+params,{
      ${ratesOptions}
    });
    if(response.ok) snapshot=await response.json();`, '    snapshot=await mobileTransport.rates(codes);');
  change('business-ledger.js', `      const query=new URLSearchParams({currencies:[...missing].join(',')});
      fetch('/api/exchange-rates?'+query,{${ratesOptions}})
        .then(response=>response.ok?response.json():null)`, "      mobileTransport.rates([...missing].join(','))");

  const statement = '{account:s.account.id,id:s.fileId,source:s.source,csv:s.csv,settings:s.settings,...extra}';
  change('budget-planner.js', `    const res=await fetch('/api/statement-import',{method:'POST',credentials:'omit',redirect:'error',headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
      body:JSON.stringify(${statement})});
    const result=await res.json();if(!res.ok)throw Error(result.error||'Import failed.');return result;`,
    '    return mobileTransport.importStatement(' + statement + ');');

  change('shared.js', "if('proof'in a){let p=data.payments.find(p=>p.id===a.proof),v=await post('/storage/v1/object/sign/payment-proofs/'+p.proof_path,{expiresIn:60});let link=document.createElement('a');link.href=config.url+'/storage/v1'+v.signedURL;link.target='_blank';link.rel='noopener';link.click()}",
    "if('proof'in a)await mobileTransport.openProof(data.payments.find(p=>p.id===a.proof));");
  change('command-center.js', `      const scope=data;
      const signed=await post('/storage/v1/object/sign/payment-proofs/'+p.proof_path,{expiresIn:60});
      if(data!==scope || !signed?.signedURL)return;
      const link=document.createElement('a');
      link.href=backendUrl('/storage/v1'+signed.signedURL); link.target='_blank'; link.rel='noopener'; link.click();`,
    '      await mobileTransport.openProof(p);');
  change('business-receipts.js', `    const popup=window.open('about:blank','_blank');
    if(!popup) {
      alert.hidden=false;
      alert.textContent='Allow a new tab to view this receipt.';
      return;
    }
    popup.opener=null;
    button.disabled=true;
    try {
      const name=path.split('/').map(encodeURIComponent).join('/');
      const result=await post('/storage/v1/object/sign/payment-proofs/'+name,{expiresIn:60});
      if(!current()||!result.signedURL?.startsWith('/object/sign/payment-proofs/'))throw Error();
      popup.location.replace(backendUrl('/storage/v1'+result.signedURL));
    } catch {
      popup.close();`, `    button.disabled=true;
    try {
      await mobileTransport.openBusinessProof(scope,key,path,current);
    } catch {`);

  // Keep the original dates, amounts, CSV quoting and spreadsheet formula protection.
  change('app.js', '<button data-export>Export CSV</button>', '<button data-export>Share CSV</button>');
  change('app.js', `    const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mushavo-' + month + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);`, `    await mobileTransport.shareReport(month, csv);
  } catch (error) {
    notify(error.message);`);
  change('shared.js', `document.addEventListener('click',event=>{
  if (!event.target.closest?.('button')?.hasAttribute('data-print')) return;
  const finish = globalThis.unsavedWork?.begin();
  try { window.print(); } finally { finish?.(); }
});`, `document.addEventListener('click',async event=>{
  if (!event.target.closest?.('button')?.hasAttribute('data-print')) return;
  const finish = globalThis.unsavedWork?.begin();
  try { await mobileTransport.printReport(data); }
  catch (error) { notify(error.message); }
  finally { finish?.(); }
});`);
  change('business-ledger.js', "button('Export CSV','report-csv')", "button('Share CSV','report-csv')");
  change('business-ledger.js', 'try {window.print();} finally {sheet.remove();}',
    'try {await mobileTransport.printReport(scope);} finally {sheet.remove();}');
  change('business-ledger.js', `        const url=URL.createObjectURL(new Blob([reportCSV(d)],{type:'text/csv;charset=utf-8'}));
        const link=document.createElement('a');
        link.href=url;
        link.download='mushavo-business-'+d.asOf+'.csv';
        try {link.click();} finally {setTimeout(()=>URL.revokeObjectURL(url),1000);}`,
    '        await mobileTransport.shareReport(d.asOf,reportCSV(d),true);');

  change('staff-finance.js', '>Export CSV</button>', '>Share CSV</button>');
  change('staff-finance.js', `    const blob=new Blob(['\\uFEFF',csv(rows)],{type:'text/csv;charset=utf-8'});
    const anchor=document.createElement('a');
    anchor.href=URL.createObjectURL(blob);
    anchor.download='Mushavo-invoice-audit-'+report.start+'-to-'+report.end+'.csv';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(anchor.href),30000);`,
    "    await mobileTransport.shareAudit(report,'\\uFEFF'+csv(rows),active);");
  files.set('transport.js', fs.readFileSync(path.join(__dirname,'transport.js'),'utf8'));
  change('transport.js', '__APPROVED_PROJECT__', production.url);
  change('transport.js', '__PUBLISHABLE_DIGEST__', createHash('sha256').update(production.key).digest('hex'));
  for (const [name, content] of files) {
    const stat = fs.lstatSync(path.join(dir,name), {throwIfNoEntry:false});
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error(name + ' must be a standalone copy.');
    if (name !== 'transport.js' && /fetch\(['"]\/api\/|\.signedURL|window\.print\(|link\.download/.test(content)) {
      throw Error('Review unhandled web-only actions in ' + name);
    }
    new Script(content,{filename:name});
  }
  for (const [name, content] of files) fs.writeFileSync(path.join(dir,name),content);
};
