'use strict';

const specimens = {
  email: 'ledger246@example.org',
  name: 'Alexandra Whitaker Morgan Johnstone Carlisle',
  account: 'Operations reserve ' + 'LedgerReference'.repeat(5),
  amount: '987654321.12',
  message: 'Please check this payment reference before reviewing the scheduled instalment. ' + 'Reference'.repeat(9)
};

// The fixture server supplies the records. Inspect glyph ranges so an ellipsis or a clipped
// child cannot pass merely because the document and its containing card fit the viewport.
async function checkTextLayout({frame, doc, q, resize, until, fits, expect}, sample) {
  const widths = [320, 390, 901, 1440];
  const open = async (path, ready) => {
    const previous = doc();
    frame.src = path;
    await until(() => doc() !== previous && ready(), 'Long text fixture could not open '+path);
    await doc().fonts.ready;
  };
  function characters(element) {
    const walker = doc().createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = doc().createRange();
    const result = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let i=0; i<node.length; i++) {
        range.setStart(node,i);
        range.setEnd(node,i+1);
        result.push({letter:node.data[i], box:range.getBoundingClientRect()});
      }
    }
    return result;
  }
  function readable(element, card, value, label) {
    expect(element && card, label+' missing');
    const chars = characters(element), text = chars.map(c=>c.letter).join('');
    const start = text.indexOf(value);
    expect(start>=0, label+' is incomplete');
    const glyphs = chars.slice(start,start+value.length);
    const bounds = card.getBoundingClientRect();
    let left = Math.max(0,bounds.left), right = Math.min(frame.contentWindow.innerWidth,bounds.right);
    for (let el=element; el; el=el.parentElement) {
      const style = frame.contentWindow.getComputedStyle(el);
      if (style.overflowX === 'visible') continue;
      const box = el.getBoundingClientRect();
      left=Math.max(left,box.left+el.clientLeft);
      right=Math.min(right,box.left+el.clientLeft+el.clientWidth);
    }
    for (const {letter,box} of glyphs) {
      if (!letter.trim()) continue;
      if (box.width>0 && box.left>=left-1 && box.right<=right+1 && box.top>=bounds.top-2 && box.bottom<=bounds.bottom+2) continue;
      const coords = rect => [rect.left,rect.top,rect.right,rect.bottom].map(n=>Math.round(n*10)/10).join(',');
      throw new Error(label+' clipped "'+letter+'" at '+frame.contentWindow.innerWidth+'px. Glyph ['+coords(box)+
        '], container ['+coords(bounds)+'], horizontal clip ['+left.toFixed(1)+','+right.toFixed(1)+']');
    }
    return glyphs;
  }
  function sameLine(glyphs) {
    return glyphs.length>0 && glyphs.every(c=>Math.abs(c.box.top-glyphs[0].box.top)<2);
  }
  async function session(user,token) {
    await open('about:blank',()=>doc()?.location.href==='about:blank');
    localStorage.setItem('mb.session',JSON.stringify({user,access_token:token,refresh_token:'fixture-refresh'}));
  }
  document.cookie='text_layout=1; path=/';
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
  await session({id:'fixture-staff',email:sample.email},'fixture-access');
  await open('/admin?tab=Enquiries',()=>q('.staff-content [data-close-enquiry]'));
  for (const width of widths) {
    await resize(width);
    const menu = q('.staff-menu-toggle');
    if (width<=900) menu.click();
    const glyphs = readable(q('.staff-account strong'),q('.staff-account'),sample.email,'Staff identity');
    expect(sameLine(glyphs),'Ordinary email split in the staff sidebar at '+width+'px');
    readable(q('.staff-content .entry .muted'),q('.staff-content .entry'),sample.message,'Enquiry message and reference');
    expect(fits(width),'Enquiries overflow at '+width+'px');
    if (width<=900) menu.click();
  }
  await open('/admin?tab=Users',()=>q('[data-family-allowance]'));
  const address='customer'+'x'.repeat(65)+'@example.invalid';
  for (const width of [320,901,1440]) {
    await resize(width);
    const row=q('.staff-content .entry');
    const glyphs=readable(row.querySelector('b'),row,address,'Directory email');
    expect(sameLine(glyphs.slice(address.indexOf('@')+1)),'Directory split the short email domain at '+width+'px');
    expect(fits(width),'Directory text overflow at '+width+'px');
  }

  await session({id:'currency-owner',email:'owner@example.invalid',user_metadata:{full_name:sample.name}},'currency-customer');
  await open('/workspace?workspace=currency-personal&tab=Cashbook',()=>q('[data-cb-section=Accounts]'));
  q('[data-cb-section=Accounts]').click();
  await until(()=>q('.cb-account'),'Cashbook accounts did not open');
  for (const width of widths) {
    await resize(width);
    if (width<=1180) q('[data-workspace-menu]').click();
    const profile=q('.workspace-profile');
    const glyphs=readable(profile.querySelector('strong'),profile,sample.name,'Workspace profile name');
    for (const word of sample.name.split(' ')) {
      const start=sample.name.indexOf(word);
      expect(sameLine(glyphs.slice(start,start+word.length)),'Name split inside '+word+' at '+width+'px');
    }
    if (width<=1180) q('.drawer-close').click();
    const card=[...doc().querySelectorAll('.cb-account')].find(el=>el.textContent.includes(sample.account));
    readable(card?.querySelector('h3'),card,sample.account,'Cashbook account and reference');
    readable(card?.querySelector('small'),card,'987,654,321.12','Cashbook opening amount');
    readable(card?.querySelector('strong'),card,'987,654,421.12','Cashbook tracked amount');
    expect(fits(width),'Cashbook text overflow at '+width+'px');
  }

  await open('about:blank',()=>doc()?.location.href==='about:blank');
  localStorage.removeItem('mb.session');
  document.cookie='pricing_fixture=on; path=/';
  await open('/pricing/?currency=USD',()=>q('#personal [data-price]')?.textContent.includes('987,654,321.12'));
  for (const width of widths) {
    await resize(width);
    const price=q('#personal [data-price]');
    readable(price,q('#personal'),'987,654,321.12','Published plan price');
    for (const word of ['Mushavo','Budget']) {
      const brand=q('.pub-header .pub-brand');
      expect(sameLine(readable(brand,brand,word,'Brand name')),'Public header split '+word+' at '+width+'px');
    }
    expect(fits(width),'Pricing text overflow at '+width+'px');
  }
  document.cookie='text_layout=; max-age=0; path=/';
  document.cookie='pricing_fixture=; max-age=0; path=/';
}
module.exports = {specimens,checkTextLayout};
