'use strict';

// Isolate positioning logic from the browser and control scroll/resize timing.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=file=>fs.readFileSync(path.join(__dirname,'../dist',file),'utf8');
const events={},frame=[],cards=[];
let mutation,bar=68;
const listen=(type,fn)=>{events[type]=fn};
class Node {
  children=[];
  style={};
  attrs={};
  isConnected=true;
  constructor(text=''){this.textContent=text}
  append(el){this.children.push(el);el.parent=this}
  remove(){this.parent.children=this.parent.children.filter(c=>c!==this)}
  get firstChild(){return this.children[0]}
  get offsetHeight(){return 46}
  closest(sel){
    if(sel.includes('[hidden]'))return this.hidden?this:null;
    return sel.includes('.auth')?this.page:this.panel;
  }
  querySelector(){return this.control}
  setAttribute(name,val){this.attrs[name]=val}
  removeAttribute(name){delete this.attrs[name]}
  toggleAttribute(name,on){if(on)this.attrs[name]='';else delete this.attrs[name]}
  contains(el){return this===el}
}
const doc={
  body:new Node(),documentElement:{clientWidth:1200},addEventListener:listen,
  querySelector:()=>({getBoundingClientRect:()=>({bottom:bar})}),
  querySelectorAll:()=>cards.filter(c=>c.isConnected)
};
const win={addEventListener:listen,scrollY:0};
doc.createElement=()=>new Node();
function rect(x,y,w,h){
  return {getBoundingClientRect:()=>({top:y-win.scrollY,bottom:y+h-win.scrollY,left:x,right:x+w,width:w,height:h})};
}
const page=rect(180,bar,1020,3000);
function card(label,x,y,w,h){
  const c=Object.assign(new Node(label),rect(x,y,w,24),{page,panel:rect(x,y-20,w,h)});
  cards.push(c);
  return c;
}
const first=card('Settings',180,100,1020,390);
const second=card('Family',180,510,500,440);
const control=card('Action',180,600,500,150);
control.control=true;
card('Team',710,520,490,1600);
const next=card('Invites',180,1000,500,460);
const last=card('Reports',180,2300,1020,700);
const css=source('section-headers.css');
assert.match(css,/transition:\s*transform \d+ms ease-in-out/);
assert.match(css,/prefers-reduced-motion:\s*no-preference/);
assert.match(css,/@media print[\s\S]*display: none/);
vm.runInNewContext(source('section-headers.js'),{
  document:doc,window:win,innerHeight:800,
  MutationObserver:class{constructor(fn){mutation=()=>fn([{target:doc.body}])}observe(){}},
  requestAnimationFrame:fn=>frame.push(fn)
});
const strip=doc.body.firstChild;
function scroll(y,expected){
  win.scrollY=y;
  events.scroll();events.scroll();
  assert.equal(frame.length,1,'Should schedule a single draw per frame');
  frame.shift()();
  assert.deepEqual(strip.children.map(c=>c.firstChild.textContent).sort(),expected.slice().sort(),'Titles at scroll '+y);
}
assert.equal(strip.attrs['aria-hidden'],'true');
scroll(0,[]);
scroll(170,['Settings']);
assert.equal(strip.style.top,'68px');
scroll(420,['Settings']);
assert.equal(strip.firstChild.style.transform,'translateY(-24px)');
scroll(442,['Family']);
assert.equal(first.attrs['data-section-pinned'],undefined);
scroll(570,['Family','Team']);
scroll(909,['Family','Team']);
assert.equal(strip.firstChild.style.transform,'translateY(-23px)');
scroll(980,['Invites','Team']);
scroll(1760,['Team']);
scroll(2280,['Reports']);
bar=82;events.resize();
scroll(570,['Family','Team']);
assert.equal(strip.style.top,'82px');
second.textContent='Changed';
mutation();scroll(570,['Changed','Team']);
second.hidden=true;mutation();
assert.equal(strip.children.length,1,'Retained a hidden account title');
scroll(570,['Team']);
for(const c of cards)c.isConnected=false;
mutation();
assert.equal(strip.children.length,0,'Retained account text after leaving');
assert.equal(next.attrs['data-section-pinned'],undefined);
assert.equal(last.attrs['data-section-pinned'],undefined);
console.log('Sticky headings passed forward and reverse handoffs, column bounds, changing navigation and account replacement.');
