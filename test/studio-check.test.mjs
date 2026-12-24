import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';import path from 'node:path';
import {runStudioCheck,main,studioSourceDigest} from '../packages/shared/src/studio-check.ts';
const execFileAsync=promisify(execFile);
const input=(over={})=>({stage:'production',aspect:'16:9',motionCardIds:['kinetic-title'],assetPaths:[],...over});
const storyboard=()=>({schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'s1',durationFrames:30,narration:'',design:'标题',assets:[]}]});
async function ws(t){const cwd=await mkdtemp(path.join(os.tmpdir(),'studio-check-'));t.after(()=>rm(cwd,{recursive:true,force:true}));await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});return cwd}

test('干净工程：ok、摘要一致、无 error',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 const r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,true);assert.equal(r.sourceDigest,await studioSourceDigest(cwd));
 assert.equal(r.items.filter(i=>i.severity==='error').length,0);
});

test('索引路径缺失是 error，plan 阶段不要求作品入口',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:{entry:'missing.html',scenes:{}}}));
 let r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,false);assert.ok(r.items.some(i=>i.rule==='index-path'&&i.severity==='error'));
 const empty=await ws(t);
 assert.equal((await runStudioCheck({cwd:empty,input:input()})).ok,false,'production 缺入口是 error');
 assert.equal((await runStudioCheck({cwd:empty,input:input({stage:'plan'})})).ok,true);
});

test('非法 timeline、未知动效组件是 error；缺素材与字幕越界是 warning',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({schemaVersion:1}));
 assert.equal((await runStudioCheck({cwd,input:input()})).items.some(i=>i.rule==='timeline-json'&&i.severity==='error'),true);
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'s1',durationFrames:30,layers:[{kind:'motion',component:'nope'},{kind:'image',src:'assets/missing.png'}]}],subtitles:{cues:[{startFrame:0,endFrame:99,text:'越界'}]}}));
 const r=await runStudioCheck({cwd,input:input()});
 assert.ok(r.items.some(i=>i.rule==='unknown-motion'&&i.severity==='error'));
 assert.ok(r.items.some(i=>i.rule==='missing-asset'&&i.severity==='warning'));
 assert.ok(r.items.some(i=>i.rule==='subtitle-cue'&&i.severity==='warning'));
});

test('未知动效卡（storyboard.motionRefs）是 warning',async t=>{
 const cwd=await ws(t);const sb=storyboard();sb.scenes[0].motionRefs=['unknown-card'];
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
 const r=await runStudioCheck({cwd,input:input()});
 assert.ok(r.items.some(i=>i.rule==='unknown-motion-card'&&i.severity==='warning'));assert.equal(r.ok,true);
});

test('CLI check 写报告并按 error 返回退出码；progress 写 jobId',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'skills_producer/context/check-input.json'),JSON.stringify(input()));
 const mod=path.resolve('packages/shared/src/studio-check.ts');
 await execFileAsync(process.execPath,[mod,'check'],{cwd});
 const report=JSON.parse(await readFile(path.join(cwd,'skills_producer/context/check-report.json'),'utf8'));
 assert.equal(report.ok,true);assert.ok(report.checkedAt);
 await writeFile(path.join(cwd,'skills_producer/context/task.json'),JSON.stringify({id:'job-1'}));
 await main(['progress','read-input','正在看素材'],cwd);
 const p=JSON.parse(await readFile(path.join(cwd,'skills_producer/context/progress.json'),'utf8'));
 assert.deepEqual({jobId:p.jobId,step:p.step,detail:p.detail},{jobId:'job-1',step:'read-input',detail:'正在看素材'});
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',nmt:{entry:'gone.html'}}));
 await assert.rejects(execFileAsync(process.execPath,[mod,'check'],{cwd}),e=>e.code===1);
});

test('timeline.json sidecar（version 1）按合法时间轴处理，不因缺少 schemaVersion 误报',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({version:1,scenes:[{id:'s1',layers:[{kind:'text',text:'你好'}]}]}));
 let r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,true);assert.equal(r.items.filter(i=>i.severity==='error').length,0);
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({version:1,scenes:[{id:'s1',layers:[{kind:'motion',component:'nope'}]}]}));
 r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,true);assert.ok(r.items.some(i=>i.rule==='unknown-motion'&&i.severity==='warning'),'sidecar 未知组件沿用平台跳过+警告的降级规则');
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({version:2,scenes:[{id:'s1',layers:[]}]}));
 r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,true);assert.ok(r.items.some(i=>i.rule==='timeline-json'&&i.severity==='warning'),'错误版本 sidecar 沿用现有忽略语义');
});

test('remotion 入口按 root 解析；原生自动发现入口不误报',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await mkdir(path.join(cwd,'native/src'),{recursive:true});
 await writeFile(path.join(cwd,'native/src/index.tsx'),'x');await writeFile(path.join(cwd,'native/src/video.tsx'),'x');
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'native',storyboard:'storyboard.json',remotion:{root:'native',entry:'src/index.tsx',componentModule:'src/video.tsx'}}));
 assert.equal((await runStudioCheck({cwd,input:input()})).ok,true);
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'native',storyboard:'storyboard.json',remotion:{root:'native',entry:'src/missing.tsx'}}));
 const r=await runStudioCheck({cwd,input:input()});
 assert.ok(r.items.some(i=>i.rule==='index-path'&&i.severity==='error'));
 const auto=await ws(t);await mkdir(path.join(auto,'remotion/src'),{recursive:true});await writeFile(path.join(auto,'remotion/src/index.tsx'),'x');
 assert.equal((await runStudioCheck({cwd:auto,input:input()})).ok,true,'自动发现 remotion 入口不算缺入口');
 const html=await ws(t);await writeFile(path.join(html,'index.html'),'<html></html>');
 assert.equal((await runStudioCheck({cwd:html,input:input()})).ok,true,'纯 index.html 入口不算缺入口');
});

test('非对象 JSON 不会让 check 崩溃：storyboard=[] 报错项，index=[] 报错项',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),'[]');
 const r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,false);assert.ok(r.items.some(i=>i.rule==='storyboard-json'));
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'studio-artifacts.json'),'[]');
 const r2=await runStudioCheck({cwd,input:input()});
 assert.equal(r2.ok,false);assert.ok(r2.items.some(i=>i.rule==='index-json'));
});
