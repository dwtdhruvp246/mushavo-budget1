'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const pages = fs.readdirSync('dist',{recursive:true}).filter(name=>name.endsWith('.html'));
assert.ok(pages.includes('index.html') && pages.includes('workspace/index.html'));
for (const page of pages) {
  const html = fs.readFileSync('dist/'+page,'utf8');
  assert.equal(/<link\b[^>]*\brel=["']manifest["']/i.test(html),false,page+' advertises installation to every device');
  const head = html.split('</head>')[0];
  assert.equal(head.split('src="/pwa-install.js"').length,2,'Load the install check once on '+page);
}

const script = new vm.Script(fs.readFileSync('dist/pwa-install.js','utf8'));
function check(label, expected, userAgent, {touch=0, fine=true, hints, platform='', native=false, width=1366}={}) {
  const links = [];
  const window = new EventTarget();
  window.innerWidth = width;
  if (native) window.Capacitor = {isNativePlatform:()=>true};
  const navigator = {userAgent, platform, maxTouchPoints:touch, userAgentData:hints};
  const document = {head:{append:link=>links.push(link)},createElement:tag=>({tag})};
  const matchMedia = query=>({matches:query==='(hover: hover) and (pointer: fine)' && fine});
  script.runInNewContext({window,document,navigator,matchMedia});
  assert.deepEqual(links, expected ? [{tag:'link',rel:'manifest',href:'/manifest.webmanifest'}] : [],label);
  for (let attempt=0;attempt<2;attempt++) {
    const event = new Event('beforeinstallprompt',{cancelable:true});
    window.dispatchEvent(event);
    assert.equal(event.defaultPrevented,!expected,label+' install prompt');
  }
}

const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const linux = 'Mozilla/5.0 (X11; Linux x86_64)';
check('narrow desktop',true,windows,{width:390});
check('macOS',true,mac,{platform:'MacIntel'});
check('Linux',true,linux);
check('touch laptop with trackpad',true,windows,{touch:10});
check('Chromebook',true,'Mozilla/5.0 (X11; CrOS x86_64)',{platform:'Linux x86_64',touch:10});
check('Windows tablet',false,windows,{touch:10,fine:false});
check('iPhone',false,'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',{touch:5});
check('iPad',false,'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)',{touch:5});
check('iPad with trackpad and desktop UA',false,mac,{platform:'MacIntel',touch:5});
check('Android phone',false,'Mozilla/5.0 (Linux; Android 10; K) Mobile',{touch:5});
check('Android tablet without Mobile token',false,'Mozilla/5.0 (Linux; Android 10; K)');
check('Android tablet using desktop site',false,linux,{touch:5,hints:{platform:'Linux',mobile:false}});
check('Android platform hint',false,linux,{hints:{platform:'Android',mobile:false}});
check('mobile hint',false,windows,{hints:{mobile:true}});
check('native wrapper',false,windows,{native:true});
check('unknown device',false,'');
console.log('Desktop PWA installation and phone/tablet suppression passed across '+pages.length+' pages.');
