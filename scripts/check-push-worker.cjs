/* eslint-disable @typescript-eslint/no-require-imports -- ejecución local VM */
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const handlers = {};
const shown = [];
const self = { addEventListener: (name, fn) => { handlers[name]=fn; }, registration: { showNotification: async (title,opts)=>shown.push({title,opts}) }, location: {origin:'https://test.invalid'} };
vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname,'../public/sw.js'),'utf8'),{self,URL,Response,Set});
(async()=>{
 for(const stage of ['prepare','due','followup']) {
  let done; handlers.push({data:{json:()=>({stage,childAlias:'Ejemplo',showName:false,tag:`test-${stage}`})},waitUntil:p=>{done=p;}}); await done;
 }
 assert.equal(shown.length,3); assert.ok(shown.every(x=>!x.title.includes('Ejemplo'))); assert.equal(new Set(shown.map(x=>x.opts.tag)).size,3);
 let done; handlers.push({data:{json:()=>({stage:'due',childAlias:'Ejemplo',showName:true})},waitUntil:p=>{done=p;}}); await done;
 assert.ok(shown[3].title.includes('Ejemplo'));
 let intercepted=false; handlers.fetch({request:{url:'https://database.invalid/rest/v1/events',method:'GET',headers:new Headers(),mode:'cors'},respondWith:()=>{intercepted=true;}}); assert.equal(intercepted,false);
 console.log('PASS: tres etapas, privacidad opt-in, JavaScript del worker y exclusión de datos externos.');
})().catch(err=>{console.error(err);process.exit(1);});
