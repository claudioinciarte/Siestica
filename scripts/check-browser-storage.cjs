/* eslint-disable @typescript-eslint/no-require-imports -- integración offline Node/Chrome */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const ts = require('typescript');
const root = path.join(__dirname, '../src');
const files = fs.readdirSync(path.join(root,'domain')).filter(n=>n.endsWith('.ts')).map(n=>'domain/'+n).concat('data/indexedDbStore.ts');
const sources = files.map(name=>{
  const code=ts.transpileModule(fs.readFileSync(path.join(root,name),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  return JSON.stringify(name.replace(/\.ts$/,''))+':function(require,module,exports){'+code+'}';
});
// Avoid escaping a regex inside a JavaScript source string: it previously emitted /^.//.
const bundle = 'const modules={'+sources.join(',')+'};\n' + `
const cache={};
function load(id){
  if(cache[id])return cache[id].exports;
  if(!modules[id])throw Error('Módulo desconocido: '+id);
  const m={exports:{}};
  cache[id]=m;
  modules[id]((name)=>load(name.startsWith('@/') ? name.slice(2) : id.split('/').slice(0,-1).join('/')+'/'+(name.startsWith('./') ? name.slice(2) : name)),m,m.exports);
  return m.exports;
}
`;
const common = `
const db=load('data/indexedDbStore');
const engine=load('domain/syncEngine');
const assert=(condition,message)=>{if(!condition)throw Error(message);};
`;
const worker = common + `
(async()=>{try{
  const actor = new URL(location.href).searchParams.get('actor');
  await db.withHouseholdLock(async()=>{
    const initial=await db.readCanonicalFromIdb();
    // Demora intencionada entre lectura y escritura para provocar actualización perdida sin bloqueo.
    await new Promise(resolve=>setTimeout(resolve,80));
    const childId=actor==='caregiver-a'?'child-luna':'child-mateo';
    const command=engine.buildSyncCommand({actorId:actor,childId,action:'update_child',childPatch:{alias:actor,birthDate:null}});
    const result=engine.applyCommandToCanonical(initial,command);
    await db.writeCanonicalAndDeviceToIdb(result.canonical,db.createInitialDeviceRecord(actor,result.canonical));
  });
  parent.postMessage({ok:true},location.origin);
}catch(e){parent.postMessage({ok:false,error:String(e)},location.origin);}})();
`;
const parent = common + `
(async()=>{try{
  assert(window.isSecureContext && navigator.locks,'Web Locks no disponible');
  await db.resetAllIdbState(engine.createInitialCanonicalState());
  await new Promise((resolve,reject)=>{
    let completed=0;
    window.addEventListener('message',e=>{
      if(e.origin!==location.origin)return;
      if(!e.data.ok)reject(Error(e.data.error));
      else if(++completed===2)resolve();
    });
    for(const actor of ['caregiver-a','caregiver-b']){
      const frame=document.createElement('iframe');frame.src='/worker?actor='+actor;document.body.append(frame);
    }
  });
  const result=await db.readCanonicalFromIdb();
  assert(result.children.every(c=>c.alias.startsWith('caregiver-')),'actualización perdida');
  const device=await db.readDeviceRecordFromIdb('caregiver-a',result);
  const bad={...device,notCloneable:()=>{}};
  let rejected=false;
  try {await db.writeCanonicalAndDeviceToIdb({...result,updatedAtMs:999},bad,true);} catch {rejected=true;}
  assert(rejected,'la transacción no rechazó el error de persistencia');
  assert((await db.readCanonicalFromIdb()).updatedAtMs===result.updatedAtMs,'commit parcial');
  const queued=engine.buildSyncCommand({actorId:'caregiver-a',childId:'child-luna',action:'update_child',childPatch:{alias:'pendiente',birthDate:null}});
  await db.writeDeviceRecordToIdb({...device,outbox:[queued]},true);
  await db.writeDeviceRecordToIdb({...device,outbox:[]});
  assert((await db.readDeviceRecordFromIdb('caregiver-a',result)).outbox.length===1,'cola borrada por snapshot obsoleto');
  document.body.dataset.result='PASS';document.title='PASS';
  document.getElementById('status').textContent='PASS: dos contextos, transacción abortada y cola preservada.';
  await fetch('/result?ok=1');
}catch(e){document.body.dataset.result='FAIL';document.title='FAIL';document.getElementById('status').textContent='FAIL: '+String(e);await fetch('/result?ok=0&error='+encodeURIComponent(String(e)));}})();
`;
// Validate the exact source sent to each browser context before starting the server.
// Also check that all browser modules resolve, without invoking IndexedDB in Node.
const parentScript = bundle + parent;
const workerScript = bundle + worker;
new vm.Script(parentScript, { filename: 'browser-parent.js' });
new vm.Script(workerScript, { filename: 'browser-worker.js' });
new vm.Script(bundle + common, { filename: 'browser-modules.js' }).runInNewContext({ console });
if (process.argv.includes('--check')) {
  console.log('PASS: sintaxis de ambos contextos y resolución de módulos. No ejecuta IndexedDB.');
  process.exit(0);
}
const serveOnly=process.argv.includes('--serve');
const browser=process.argv[2]||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'siestica-h020-test-'));
let chrome;
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  if(u.pathname==='/result'){
    const ok=u.searchParams.get('ok')==='1';
    console.log(ok?'PASS: dos contextos, transacción abortada y cola preservada.':'FAIL: '+u.searchParams.get('error'));
    res.end('ok');clearTimeout(timeout);server.close();chrome?.kill();process.exitCode=ok?0:1;return;
  }
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><title>Siestica · ensayo IndexedDB</title><body><p id="status">Ejecutando ensayo de almacenamiento…</p><script>'+ (u.pathname==='/worker'?workerScript:parentScript) +'</script>');
});
const timeout=setTimeout(()=>{console.error('Tiempo agotado en prueba de navegador');chrome?.kill();server.close();process.exitCode=1;},serveOnly?120000:25000);
server.listen(0,'127.0.0.1',()=>{
 console.log('Prueba local: http://127.0.0.1:'+server.address().port);
 if(serveOnly)return;
 chrome=spawn(browser,['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port],{stdio:'ignore',windowsHide:true});
 chrome.on('exit',(code)=>{ if(code && server.listening){console.error('Chrome salió con código '+code);clearTimeout(timeout);server.close();process.exitCode=1;} });
 chrome.on('error',e=>{console.error('No se pudo iniciar navegador:',e.message);clearTimeout(timeout);server.close();process.exitCode=1;});
});
