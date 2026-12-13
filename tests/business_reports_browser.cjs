'use strict';

// Serialised into the isolated Business Chrome fixture by the daily-check harness.
module.exports=async function reports({width,paint,check,select,change,flush}) {
  const start='2025-11-01',sale='2025-11-05',due='2025-11-08',paid='2025-12-01';
  const account=(id,name,opening,balance,department)=>({id,name,currency:'USD',department,opening,opening_date:start,balance});
  const bill=(id,name,amount,extra={})=>({id,name,amount,currency:'USD',due_date:due,recurrence:'Once-off',...extra});
  const payment=(id,bill_id,amount,paid_date)=>({id,bill_id,amount,paid_date,due_date:due,method:'Cash'});
  const entry=(id,account_id,amount,kind,value_date)=>({id,account_id,amount,kind,value_date,currency:'USD',source_id:id});
  const original={businessBook:data.businessBook,w:data.w,role:data.role};
  const NativeBlob=window.Blob,click=HTMLAnchorElement.prototype.click,print=window.print;
  const records={
    bills:[bill('invoice','Materials','100.00',{supplier:'East Supplier'}),bill('claim','Travel','17.50',{category:'Transport'})],
    income:[{id:'sale',value_date:sale,title:'Studio services',currency:'USD',amount:'80.20'}],
    requests:[{id:'expense',title:'Travel',creator:'other',claimant_name:'Zara Employee',status:'Approved',
      bill_id:'claim',record_type:'Employee claim',amount:'17.50',currency:'USD',value_date:due}],
    payments:[payment('first','claim','8.50',due),payment('second','claim','9.00',due),payment('partial','invoice','30.00',paid)],
    budgets:[],cashbook:{accounts:[account('bank','Office bank','350.00','378.70','Trading'),
      account('till','Front till','100.00','82.50','Retail'),account('wallet','Wallet','50.00','70.00','Trading')],
      checks:[],entries:[entry('sale','bank','80.20','income',sale),entry('partial','bank','-30.00','payment',paid),
        entry('first','till','-8.50','payment',due),entry('second','till','-9.00','payment',due),
        entry('from','bank','-20.00','transfer',due),entry('to','wallet','20.00','transfer',due),
        entry('fee','bank','-1.50','fee',due)]}
  };
  const region=name=>select('[data-report-section="'+name+'"]');
  const figures=(name,expected)=>{
    const root=region(name);
    check(root,'Missing '+name);
    const actual=Array.from(root.querySelectorAll('strong'),node=>node.textContent);
    for(const n of expected)check(actual.includes(money(n,'USD')),name+' missing '+n+' in '+actual.join(' / '));
  };
  async function filter(fields) {
    const form=select('form[data-form="biz-filter"]');
    form.closest('details').open=true;
    for(const [name,value] of Object.entries(fields))change(form.elements.namedItem(name),value);
    form.requestSubmit();
    await flush();
  }
  const action=name=>select('[data-biz="'+name+'"]');
  const fits=()=>check(document.documentElement.scrollWidth<=width+1,'Business Reports overflows '+width);
  try {
    data.role='Owner';
    data.w={...data.w,owner_id:session.user.id,paid_through:'2099-01-01T00:00:00Z'};
    data.businessBook=records;
    paint('Reports');
    figures('totals',['80.20','49.00','31.20','70.00']);
    figures('statements',['378.70','82.50','70.00']);
    figures('aging',['70.00']);
    check(region('aging').textContent.includes('East Supplier'),'Supplier ageing');
    fits();
    // The December payment reduced a November bill. Its cash movement belongs in December.
    await filter({from:paid,to:paid,account:'bank'});
    figures('totals',['0.00','30.00','-30.00']);
    figures('statements',['408.70','378.70']);
    check(!region('aging')&&!region('statements').textContent.includes('Front till'),'December report scope');
    fits();
    let csv='',sheet='',download='';
    window.Blob=class extends NativeBlob {constructor(parts,options){super(parts,options);csv=parts.join('');}};
    HTMLAnchorElement.prototype.click=function(){download=this.download;};
    window.print=()=>{sheet=select('section.biz-report-print')?.textContent||'';};
    action('report-csv').click();
    await flush();
    action('report-print').click();
    await flush();
    check(download.endsWith('.csv')&&csv.includes('30.00'),'CSV amount or filename');
    for(const output of [csv,sheet])check(output.includes('Materials')&&!output.includes('Studio services')&&
      !output.includes('Zara Employee')&&!output.includes('Front till'),'Report export must match the filter');
    check(!select('section.biz-report-print'),'Temporary print sheet left behind');
    action('reset').click();
    await flush();
    await filter({department:'Retail',category:'Transport'});
    figures('totals',['17.50','-17.50']);
    check(!region('statements')&&!region('aging'),'Category slice displayed partial account balances');
    action('reset').click();
    await flush();
    data.businessBook={...records,read_only:true,read_role:'Owner'};
    paint('Reports');
    check(region('totals')&&!action('report-csv')&&!action('report-print'),'Expired report controls');
    data.w={...data.w,owner_id:'elsewhere'};
    data.role='Member';
    data.businessBook={...records,read_role:'Member'};
    paint('Reports');
    check(!region('totals')&&!region('statements')&&!region('aging')&&!action('report-csv')&&!action('report-print')&&
      !select('[name="account"]'),'Member sees company report controls');
  } finally {
    window.Blob=NativeBlob;
    HTMLAnchorElement.prototype.click=click;
    window.print=print;
    Object.assign(data,original);
  }
};
