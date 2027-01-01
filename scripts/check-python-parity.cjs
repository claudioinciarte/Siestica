/* eslint-disable @typescript-eslint/no-require-imports -- hook CommonJS para transpilar el motor sin generar archivos */
// Offline reproducible comparison. No individual records are printed or written.
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const text = readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
};
const [pythonFile, csvFile, cutoff = '2026-12-01'] = process.argv.slice(2);
if (!pythonFile || !csvFile) throw new Error('Uso: node scripts/check-python-parity.cjs <siestica.py> <csv> [fecha corte]');
const python = [
  'import contextlib, datetime, importlib.util, io, json, sys',
  'spec=importlib.util.spec_from_file_location("ref",sys.argv[1])',
  'm=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)',
  'with contextlib.redirect_stdout(io.StringIO()): data=list(m.samples(sys.argv[2]))',
  'results=[{"inputs":[str(r[0]),*r[1:5]],"gap":r[5],"kind":r[6],"prediction":m.predict(data,*r[:5]),"details":m.predict_details(data,*r[:5])} for r in data if str(r[0])>=sys.argv[3]]',
  'print(json.dumps({"days":len(set(r[0] for r in data)),"samples":len(data),"results":results}))',
].join('\n');
const proc = spawnSync('python', ['-B','-c',python,path.resolve(pythonFile),path.resolve(csvFile),cutoff], {encoding:'utf8',maxBuffer:10_000_000});
if(proc.status!==0) throw new Error('No se pudo ejecutar Python de referencia.');
const ref=JSON.parse(proc.stdout);
const {analyzeCsvImport}=require('../src/domain/csvImporter.ts');
const {buildSamplesFromEvents,predictFromSamples}=require('../src/domain/predictor.ts');
const csvText = readFileSync(csvFile,'utf8');
const pre = analyzeCsvImport({csvText,childId:'evaluation',timezone:'Europe/Madrid',existingEvents:[]});
const repeat=analyzeCsvImport({csvText,childId:'evaluation',timezone:'Europe/Madrid',existingEvents:pre.acceptedEvents});
const {samples, completeDaysCount}=buildSamplesFromEvents(pre.acceptedEvents);
let maxDelta=0, typeMismatch=0, absoluteSum=0, within20=0;
let maxProbabilityDelta=0, maxNapWaitDelta=0, maxBedWaitDelta=0, uncertainMismatch=0;
const maxByMethod={reloj:0,vigilia:0,mixto:0,similares:0};
for(const item of ref.results){
  const prediction=predictFromSamples(samples,...item.inputs);
  const [values,kind]=item.prediction;
  if(prediction.kind!==kind) typeMismatch++;
  for(const key of Object.keys(values)){
    const delta=Math.abs(values[key]-prediction.estimates[key]);
    maxDelta=Math.max(maxDelta,delta);
    maxByMethod[key]=Math.max(maxByMethod[key],delta);
  }
  maxProbabilityDelta=Math.max(maxProbabilityDelta,Math.abs(item.details.probability_bedtime-prediction.probabilityBedtime));
  maxNapWaitDelta=Math.max(maxNapWaitDelta,Math.abs(item.details.nap_wait-prediction.napWaitMinutes));
  maxBedWaitDelta=Math.max(maxBedWaitDelta,Math.abs(item.details.bed_wait-prediction.bedWaitMinutes));
  if(item.details.uncertain!==prediction.uncertain) uncertainMismatch++;
  const err=Math.abs(prediction.estimates.similares-item.gap);
  absoluteSum+=err;if(err<=20)within20++;
}
const out={modelVersion:'v0.2-fase5',total:pre.totalRows,accepted:pre.acceptedEvents.length,rejected:pre.rejectedCount,ambiguous:pre.ambiguousCount,other:pre.otherCategoryCount,repeatAdded:repeat.acceptedEvents.length,pythonDays:ref.days,tsDays:completeDaysCount,pythonSamples:ref.samples,tsSamples:samples.length,comparedEvents:ref.results.length,maxDelta,maxByMethod,maxProbabilityDelta,maxNapWaitDelta,maxBedWaitDelta,uncertainMismatch,typeMismatch,mae:absoluteSum/ref.results.length,within20};
console.log(JSON.stringify(out,null,2));
process.exitCode=ref.results.length>0&&typeMismatch===0&&maxDelta<0.01&&maxProbabilityDelta<1e-6&&maxNapWaitDelta<0.01&&maxBedWaitDelta<0.01&&uncertainMismatch===0&&ref.days===completeDaysCount&&ref.samples===samples.length&&repeat.acceptedEvents.length===0?0:1;
