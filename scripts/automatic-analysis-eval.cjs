// Opt-in live evaluation. Run with Electron; encrypted credentials stay in main.
const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2]);
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
app.setName('Chorale');
app.setPath('userData', path.join(os.tmpdir(), `chorale-analysis-eval-${process.pid}`));
const write = (p,v) => fs.writeFile(p,JSON.stringify(v,null,2)+'\n');
const pause = ms => new Promise(r=>setTimeout(r,ms));

async function main() {
  const sourceFile = path.join(root,'electron/ai/scoreAnalysis.ts');
  const original = await fs.readFile(sourceFile,'utf8');
  const sourceHash = hash(original);
  const needle = '{ signal: input.signal, maxTokens: Math.min(ANALYSIS_LIMITS.outputTokens, runtime.model.maxTokens) }';
  if (!original.includes(needle)) throw new Error('Coordinator changed; review the experiment adapter.');
  const bundleDir = await fs.mkdtemp(path.join(root,'node_modules/.cache/analysis-live-'));
  const bundle = path.join(bundleDir,'adapters.mjs');
  await require('esbuild').build({
    stdin:{contents:[
      "export { AIConnectionStore } from './electron/ai/connectionStore.ts';",
      "export { ElectronSecretCipher } from './electron/ai/electronCipher.ts';",
      "export { ScoreAnalysisCoordinator } from './electron/ai/scoreAnalysis.ts';",
      "export { createScoreSnapshot } from './src/music/scoreSnapshot.ts';",
    ].join('\n'),resolveDir:root},
    outfile:bundle,bundle:true,platform:'node',format:'esm',packages:'external',logLevel:'silent',
    plugins:[{name:'explicit-high-and-capture',setup(build){
      build.onLoad({filter:/server\/(music21|music21-python)\.mjs$/},async args=>({contents:(await fs.readFile(args.path,'utf8')).replaceAll('import.meta.url',JSON.stringify(pathToFileURL(args.path).href)),loader:'js',resolveDir:path.dirname(args.path)}));
      build.onLoad({filter:/electron\/ai\/scoreAnalysis\.ts$/},async()=>({
      contents:original.replace(needle,'{ signal: input.signal, reasoning: "high", maxTokens: Math.min(ANALYSIS_LIMITS.outputTokens, runtime.model.maxTokens) }')
        .replace('const response = await runtime.models.completeSimple', 'await globalThis.__analysisCapture("request", { systemPrompt: input.systemPrompt, prompt: input.prompt, model: runtime.model.id, reasoning: "high", maxTokens: Math.min(ANALYSIS_LIMITS.outputTokens, runtime.model.maxTokens) });\n      const response = await runtime.models.completeSimple')
        .replace("if (response.stopReason === 'error'", 'await globalThis.__analysisCapture("response", { text: response.content.filter(p=>p.type === "text").map(p=>p.text).join(""), stopReason: response.stopReason, usage: response.usage, errorMessage: response.errorMessage ? redactSecretValues(response.errorMessage, this.store.getSecret(input.selection.connectionId)) : undefined });\n      if (response.stopReason === \'error\''),
      loader:'ts',resolveDir:path.dirname(sourceFile),
    }));}}],
  });
  const {AIConnectionStore,ElectronSecretCipher,ScoreAnalysisCoordinator,createScoreSnapshot}=await import(pathToFileURL(bundle));
  const store=new AIConnectionStore(path.join(app.getPath('appData'),'Chorale/chorale-data'),new ElectronSecretCipher());
  await store.initialize();
  const connection=store.listConnections().find(c=>c.kind==='openai-codex'&&c.status==='ready');
  if(!connection)throw new Error('A ready desktop Codex connection is required.');
  const model=store.getModels(connection.id).find(m=>m.id==='gpt-6.1-sol');
  if(!model)throw new Error('The desktop connection does not offer gpt-6.1-sol.');
  const selection={connectionId:connection.id,modelId:model.id};
  const inputsText=await fs.readFile(path.join(output,'inputs.json'),'utf8');
  const inputs=JSON.parse(inputsText);
  const manifest={version:1,startedAt:new Date().toISOString(),model:model.id,reasoning:'high',
    coordinatorSha256:sourceHash,inputSha256:hash(inputsText),provider:connection.kind,
    lenses:['chords','modulation','cadences','non-chord-tones','voice-leading'],repetitions:3,
    adapter:'Current coordinator with explicit high effort and public request/response capture; production limits retained.'};
  const manifestFile=path.join(output,'run-manifest.json');
  try { const previous=JSON.parse(await fs.readFile(manifestFile,'utf8'));if(previous.coordinatorSha256!==sourceHash||previous.inputSha256!==manifest.inputSha256)throw new Error('Frozen experiment inputs changed.'); }
  catch(e){if(e.code==='ENOENT')await write(manifestFile,manifest);else throw e;}
  let failures=0;
  const only=process.env.CHORALE_ANALYSIS_EVAL_ONLY?.split(',');
  const repeatLimit=Number(process.env.CHORALE_ANALYSIS_EVAL_REPEATS||3);
  for(let repetition=1;repetition<=repeatLimit;repetition++)for(const item of inputs){
    if(only&&!only.includes(item.id))continue;
    const directory=path.join(output,'runs',`${item.id}-r${repetition}`);
    try{await fs.access(path.join(directory,'state.json'));continue;}catch{}
    if(hash(await fs.readFile(sourceFile,'utf8'))!==sourceHash)throw new Error('Coordinator changed during run.');
    await fs.mkdir(directory,{recursive:true});
    const requests=[];let n=0;
    globalThis.__analysisCapture=async(kind,value)=>{if(kind==='request')n++;requests.push({kind,request:n,...value});await write(path.join(directory,`${String(n).padStart(2,'0')}-${kind}.json`),value);};
    const proxy=new Proxy(store,{get(target,key){if(key==='getAnalysisSelection')return()=>selection;if(key==='analysisDirectory')return path.join(directory,'cache');const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
    const coordinator=new ScoreAnalysisCoordinator(proxy);
    const context={id:`${item.id}-r${repetition}`,documentId:item.id,revision:1,abc:item.abc,fileName:'Untitled study',annotations:[],capturedAt:new Date().toISOString()};
    await write(path.join(directory,'snapshot.json'),createScoreSnapshot({...context,snapshotId:context.id}));
    await coordinator.preferences(item.id,{lenses:manifest.lenses,autoRefresh:true});
    const started=Date.now();console.log(`Starting ${item.id} repeat ${repetition}`);
    await coordinator.request({context});
    let state=await coordinator.get(item.id);
    while(state.status==='running'){await pause(250);state=await coordinator.get(item.id);}
    await write(path.join(directory,'state.json'),{...state,latencySeconds:(Date.now()-started)/1000,requests:n});
    console.log(`Finished ${item.id} repeat ${repetition}: ${state.status}; ${state.result?.findings.length??0} findings; ${((Date.now()-started)/1000).toFixed(1)}s${state.message?' · '+state.message:''}`);
    failures=state.status==='error'?failures+1:0;
    if(failures>=3)throw new Error('Paused after three consecutive failed jobs; raw attempts preserved.');
    await pause(1000);
  }
  await fs.rm(bundleDir,{recursive:true,force:true});
}
app.whenReady().then(main).then(()=>app.quit()).catch(e=>{console.error(e.message);app.exit(1);});
