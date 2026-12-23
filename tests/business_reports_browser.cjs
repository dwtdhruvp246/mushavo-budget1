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
    bills:[bill('invoice','Materials','100.00',{supplier:'East Supplier',business_reference:'INV-103',category:'Supplies',business_tag:'Factory'}),
      bill('claim','Travel','17.50',{category:'Transport'})],
    income:[{id:'sale',value_date:sale,title:'Studio services',currency:'USD',amount:'80.20'}],
    requests:[{id:'expense',title:'Travel',creator:'other',claimant_name:'Zara Employee',status:'Approved',
      bill_id:'claim',record_type:'Employee claim',amount:'17.50',currency:'USD',value_date:due}],
    payments:[payment('first','claim','8.50',due),payment('second','claim','9.00',due),{...payment('partial','invoice','30.00',paid),reference:'TX-103'}],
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
    check(form,'Missing Business filters');
    // Overview has just the period. Reports keeps extra filters in the form,
    // while the activity and approval registers wrap the whole form.
    const details=form.querySelector('details')||form.closest('details');
    if(details)details.open=true;
    for(const [name,value] of Object.entries(fields))change(form.elements.namedItem(name),value);
    check(form.isConnected,'A change discarded Business filters before Apply');
    form.requestSubmit();
    await flush();
    const applied=new FormData(select('form[data-form="biz-filter"]'));
    for(const [name,value] of Object.entries(fields))check(applied.get(name)===value,'Business filter lost '+name);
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
    // The only overdue item is also partially settled. Both choices must exist.
    for(const status of ['Overdue','Partial']) {
      check(Array.from(select('select[name="businessStatus"]').options).some(o=>o.value===status),'Missing status option '+status);
      await filter({businessStatus:status});
      figures('totals',['0.00','70.00']);
      const row=select('article.biz-row');
      check(row.textContent.includes('Partial')&&row.textContent.includes('Overdue'),'Late partial needs both badges');
      fits();
    }
    action('reset').click();
    await flush();
    // The December payment reduced a November bill. Its cash movement belongs in December.
    await filter({period:'custom',from:paid,to:paid,account:'bank'});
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
    await filter({period:'custom',from:paid,to:paid,account:'bank',department:'Trading',currency:'USD',category:'Supplies',tag:'Factory',
      type:'Bill settlement',businessStatus:'Paid',source:'Cash',search:'inv-103'});
    figures('totals',['30.00','-30.00']);
    csv='';sheet='';
    action('report-csv').click();await flush();
    action('report-print').click();await flush();
    for(const output of [select('article.biz-row').textContent,csv,sheet]) {
      check(output.includes('INV-103')&&output.includes('TX-103'),'Missing supplier invoice or payment reference');
    }
    fits();
    action('reset').click();await flush();
    await filter({department:'Retail',category:'Transport'});
    figures('totals',['17.50','-17.50']);
    check(!region('statements')&&!region('aging'),'Category slice displayed partial account balances');
    action('reset').click();
    await flush();
    // Each register uses this filter and must keep the selection until Apply.
    for(const [screen,status] of [['Activity & Transactions','Overdue'],['Bills & Recurring','Partial'],['Requests & Approvals','Paid']]) {
      paint(screen);
      await filter({businessStatus:status});
      check(select('.biz-count').textContent==='1 record',screen+' status filter');
      action('reset').click();await flush();
    }
    // Freeze the company day for the financial year boundary and the January
    // bill 33 days ahead. Restore the clock before testing access restrictions.
    const NativeDate=window.Date,company=data.w;
    try {
      window.Date=class extends NativeDate {
        constructor(...args){super(...(args.length?args:[NativeDate.parse('2026-12-23T10:00:00Z')]));}
        static now(){return NativeDate.parse('2026-12-23T10:00:00Z');}
      };
      data.w={...company,id:'reporting-periods',business_preferences:{timezone:'Africa/Harare',year_start:1,period_start:25}};
      data.businessBook={requests:[],payments:[],budgets:[],
        income:[['2025-12-31','125.00'],['2026-06-30','75.00'],['2026-07-01','200.00'],['2026-12-22','150.00']]
          .map(([value_date,amount])=>({id:value_date,value_date,amount,currency:'USD',title:'Income '+value_date})),
        bills:[bill('recurring','Office cleaning','80.00',{due_date:'2027-01-25',recurrence:'Monthly'}),
          bill('once','Stationery','20.00',{due_date:'2027-01-25'})]};
      const period=()=>select('form[data-form="biz-filter"] select[name="period"]')?.value;
      const overview=amount=>{
        paint('Overview');
        check(select('.biz-metrics')?.textContent.includes(money(amount,'USD')),'Overview missing '+amount);
        fits();
      };
      paint('Overview');
      await filter({period:'ytd'});
      overview('425.00');
      paint('Reports');
      check(period()==='ytd','Overview selection lost on Reports');
      figures('totals',['425.00']);
      data.w.business_preferences.year_start=7;
      paint('Reports');
      figures('totals',['350.00']);
      await filter({period:'prior'});
      figures('totals',['200.00']);
      overview('200.00');
      check(period()==='prior','Reports selection lost on Overview');
      paint('Reports');
      await filter({period:'custom',from:'2027-01-01',to:'2027-01-31'});
      figures('totals',['100.00']);
      fits();
      csv='';sheet='';
      action('report-csv').click();await flush();
      action('report-print').click();await flush();
      for(const output of [region('totals').textContent,csv,sheet]) {
        check(output.includes('100.00')&&/forecast|projected/i.test(output),'Missing full January forecast');
      }
      for(const output of [csv,sheet])check(output.includes('Office cleaning')&&output.includes('Stationery')&&
        !output.includes('Income 2026'),'Wrong period detail in export');
      overview('100.00');
      check(period()==='custom','Overview lost the custom period');
      paint('Reports');
      await filter({businessStatus:'Forecast'});
      paint('Overview');
      await filter({period:'ytd'});
      paint('Reports');
      check(select('select[name="businessStatus"]').value==='Forecast'&&!region('totals'),
        'The applied Forecast status disappeared after changing period');
    } finally {
      window.Date=NativeDate;
      data.w=company;
    }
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
