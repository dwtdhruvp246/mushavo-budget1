'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(fs.readFileSync('dist/android-release.js','utf8'), {window});
const {validVersion,compare,validUrl,urls} = window.BudgetRelease;
for (const version of ['0.0.0','1.3.10','9999.9999.9999']) assert.ok(validVersion(version));
for (const bad of [null,1,{},['1.0.1'],'1.09.0','-1.0.0','1.2.3.4','10000.1.0','1.0.0b','1.0.0\n','1.1',' 1.1.1']) {
  assert.equal(validVersion(bad),false);
  assert.equal(urls(bad).length,0);
  assert.ok(Number.isNaN(compare('1.1.1',bad)));
}
assert.ok(compare('1.3.10','1.3.9')>0);
assert.ok(compare('1.9.10','1.10.0')<0);
assert.ok(compare('2.0.0','1.9999.9999')>0);
assert.equal(compare('1.3.4','1.3.4'),0);
const version = '1.3.6';
const official = ['https://mushavobudget.com/downloads/Mushavo-Budget-1.3.6.apk',
  'https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v1.3.6/Mushavo-Budget-1.3.6.apk'];
assert.deepEqual([...urls(version)], official);
for (const link of official) {
  assert.ok(validUrl(link,version));
  assert.equal(validUrl(link,'1.3.5'),false);
  for (const unsafe of [[link],link+'#fragment',link+'?next=other',link+'\n',link.replace('.com/','.com.example/'),
    link.replace('.com/','.com@other.example/'),link.replace('https:', 'http:'),link.replace('1.3.6','1.3.7')]) {
    assert.equal(validUrl(unsafe,version),false);
  }
}
console.log('Android versions and download destinations verified.');

const apk = fs.readFileSync('dist/downloads/Mushavo-Budget-1.3.7.apk');
assert.equal(require('node:crypto').createHash('sha256').update(apk).digest('hex'),
  'e13eb1739c10e14a8f822acae355aa77cf32c227bc843b17ff362aa0de027d5d', 'The published APK must match the signed 1.3.7 release');

const upgrade=fs.readFileSync('dist/downloads/Mushavo-Budget-1.3.8.apk');
assert.equal(require('node:crypto').createHash('sha256').update(upgrade).digest('hex'),
  '4c6130cb6bc66c76ef70b9ee62c7165e6213cabc9a91e9a6009bc74cdef1fa9e', 'The published APK must match the signed 1.3.8 release');

const release139=fs.readFileSync('dist/downloads/Mushavo-Budget-1.3.9.apk');
assert.equal(require('node:crypto').createHash('sha256').update(release139).digest('hex'),
  'a9145df7ca25ba4b9884221fa188f3b086a4746401218966f5443b2c22011e67', 'The published APK must match the signed 1.3.9 release');

const release1310=fs.readFileSync('dist/downloads/Mushavo-Budget-1.3.10.apk');
assert.equal(require('node:crypto').createHash('sha256').update(release1310).digest('hex'),
  '20c3a2727f136ae721e3fa11b74b9a51b383aa8981b3c4fe6ab88438e1276b82', 'The published APK must match the signed 1.3.10 release');
