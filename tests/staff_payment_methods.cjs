'use strict';

// The loopback browser harness keeps a fictional account in memory for this run only.
function methodFixture() {
  const methods=Object.entries({bank_transfer:'Bank transfer',ecocash:'EcoCash',innbucks:'InnBucks',cash:'Cash',other:'Other'})
    .map(([key,label])=>({key,label,enabled:false,details:{},revision:0}));
  return async (endpoint,req,send)=>{
    if (endpoint==='staff_payment_methods') return send('application/json', JSON.stringify(methods));
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const {p_key,p_revision,p_enabled,p_details}=JSON.parse(Buffer.concat(chunks).toString());
    const row=methods.find(item=>item.key===p_key);
    if (!row || typeof p_enabled!=='boolean' || !p_details) return send('application/json','{}',400);
    if (row.revision!==p_revision || p_details.note==='Conflict')
      return send('application/json',JSON.stringify({code:'40001',message:'Internal fixture message'}),409);
    row.revision++;
    row.details=p_details;
    row.enabled=p_enabled;
    return send('application/json',JSON.stringify(row));
  };
}

async function checkStaffMethods({frame,doc,q,go,until,expect,resize,fits,widths,preview}) {
  const url='/admin?tab=Payment+Methods';
  const manage=key=>q('[data-staff-method="'+key+'"]');
  const editor=()=>q('dialog[open] [data-form="staff-method"]');
  const enabled=key=>manage(key)?.closest('li').querySelector('[data-enabled]')?.dataset.enabled==='true';
  const feedback=key=>q('[data-method-feedback="'+key+'"]')?.textContent;
  async function open(key) {
    manage(key).click();
    await until(()=>editor()?.dataset.key===key,'Could not edit '+key);
    const f=editor();
    expect(doc().activeElement===f.querySelector('[data-method-required]'),'Focus did not move to the first detail');
    expect(f.elements.enabled.getAttribute('role')==='switch' && f.elements.note.maxLength===1000,'Missing switch or note');
    return f;
  }
  async function save(key,state) {
    editor().requestSubmit();
    await until(()=>!editor() && feedback(key)?.includes('saved.') && enabled(key)===state,'No save confirmation for '+key);
    await until(()=>!q('dialog [data-form="staff-method"]'),'Payment details remained in closed dialog');
    expect(doc().activeElement===manage(key),'Focus did not return to '+key);
  }
  const marker='Fixture <recipient> & "payee"';
  await go('/admin','Dashboard');
  const original=doc();
  q('#staff-sections a[href="'+url+'"]').click();
  await until(()=>manage('bank_transfer'),'Missing payment management section');
  expect(original===doc() && q('#staff-sections [aria-current]')?.textContent==='Payment Methods','Navigation must stay in this console');
  expect(q('.staff-method-count')?.textContent==='0 of 5 enabled' && q('main').textContent.includes('USD'),'Incorrect initial status');
  for (const width of widths) {
    await resize(width);
    expect(fits(width) && manage('other').getBoundingClientRect().right<=width,'Method list overflows at '+width);
  }
  await preview('staff-methods-desktop',1440,920);
  await preview('staff-methods-mobile',375,900);
  await resize(320);
  let bank=await open('bank_transfer');
  expect(!bank.elements.enabled.checked && bank.elements.account_number.maxLength===64,'Disabled bank or account number is invalid');
  expect(fits(320) && q('dialog').scrollWidth<=q('dialog').clientWidth,'Bank editor overflows on a phone');
  await preview('staff-bank-mobile',375,900);
  bank.elements.enabled.click();
  expect(!bank.checkValidity() && bank.elements.branch.required && !bank.elements.note.required,'Incomplete bank was eligible for publication');
  bank.elements.enabled.click();
  bank.elements.bank.value=marker;
  await save('bank_transfer',false);
  expect(!q('main').textContent.includes('Fixture') && !q('recipient'),'Draft recipient leaked onto the index');
  bank=await open('bank_transfer');
  expect(bank.elements.bank.value===marker && !q('recipient') && bank.dataset.revision==='1','Draft did not round-trip safely');
  bank.elements.account_name.value='Fictional Account';
  bank.elements.account_number.value='001002';
  bank.elements.branch.value='  ';
  bank.elements.enabled.click();
  bank.requestSubmit();
  await until(()=>!bank.querySelector('[role=alert]').hidden,'Whitespace-only branch passed validation');
  expect(!enabled('bank_transfer'),'Published an incomplete bank account');
  bank.elements.branch.value='Fixture Branch';
  await save('bank_transfer',true);
  await resize(1440);
  bank=await open('bank_transfer');
  expect(bank.elements.account_number.value==='001002' && bank.elements.enabled.checked && bank.dataset.revision==='2',
    'Account number or enabled status did not persist');
  bank.elements.enabled.click();
  await save('bank_transfer',false);
  for (const key of ['ecocash','innbucks','cash','other']) {
    const f=await open(key);
    f.elements.enabled.click();
    expect(!f.checkValidity(),'Incomplete method could be enabled for '+key);
    if (key==='ecocash' || key==='innbucks') {
      f.elements.namedItem('name').value=marker;
      f.elements.number.value='0770000000';
    } else f.elements.instructions.value='Fixture payment instructions';
    if (key==='cash') {
      f.elements.note.value='Conflict';
      f.requestSubmit();
      await until(()=>f.querySelector('[role=alert]').textContent.includes('Close and reopen'),'Stale edits did not receive recovery advice');
      expect(!enabled(key) && !f.textContent.includes('Internal fixture'),'Stale or leaked payment response');
      q('dialog [data-close]').click();
      await open(key);
      editor().elements.enabled.click();
      editor().elements.instructions.value='Revised instructions';
    }
    await save(key,true);
  }
  await go(url,'Payment Methods');
  expect(q('.staff-method-count')?.textContent==='4 of 5 enabled' && !enabled('bank_transfer'),'Wrong saved enabled count');
  expect(!q('main').textContent.includes('recipient') && !q('main').textContent.includes('0770000000'),'Recipient details escaped the editor');
  for (const role of ['Finance','Support']) {
    document.cookie='staff_fixture_role='+role+'; path=/';
    await go(url,'Payment Methods');
    expect(q('main [role=alert]') && !manage('cash') && !q('nav a[href="'+url+'"]'),'Restricted user saw payment methods');
  }
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
}
module.exports={methodFixture,checkStaffMethods};
