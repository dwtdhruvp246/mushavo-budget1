'use strict';

const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const stampLine = /^const cacheName = 'mushavo-shell-[0-9a-f]{20}';$/m;
function outputFiles(directory) {
  return fs.readdirSync(directory,{withFileTypes:true}).flatMap(entry => {
    const file = path.join(directory,entry.name);
    return entry.isDirectory() ? outputFiles(file) : [file];
  });
}

function buildWorker(root) {
  const dist = path.join(root,'dist');
  const workerFile = path.join(dist,'sw.js');
  const worker = fs.readFileSync(workerFile,'utf8');
  if (!stampLine.test(worker)) throw Error('Missing service worker build stamp');

  const release = createHash('sha256');
  for (const file of outputFiles(dist).sort()) {
    const name = path.relative(dist,file).split(path.sep).join('/');
    let content;
    if (name === 'sw.js') content = worker.replace(stampLine,'');
    // Hosting injects environment-specific preview configuration; the release ID
    // tracks its canonical inputs and stays identical across the checked build and deployment.
    else if (name === 'config.js') {
      content = Buffer.concat([fs.readFileSync(path.join(root,'config/production.json')),
        Buffer.from([0]), fs.readFileSync(path.join(root,'scripts/pages-config.cjs'))]);
    } else content = fs.readFileSync(file);
    release.update(name).update('\0').update(createHash('sha256').update(content).digest());
  }
  const revision = release.digest('hex').slice(0,20);
  const next = worker.replace(stampLine,"const cacheName = 'mushavo-shell-" + revision + "';");
  if (worker !== next) fs.writeFileSync(workerFile,next);
  return revision;
}

if (require.main === module) buildWorker(path.resolve(__dirname,'..'));
module.exports = {buildWorker};
