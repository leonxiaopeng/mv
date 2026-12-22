import {realpath} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runReferenceStudy,injectReferenceStudy,materialReferenceNote,prepareProjectReference} from '../apps/server/src/breakdown/study.ts';

test('参考预处理：确定性脚本生成切点/截帧/逐字稿并注入只读上下文，不复制原片',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-study-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'breakdown');await mkdir(dir,{recursive:true});
 const skillRoot=path.join(root,'chaipian');await mkdir(path.join(skillRoot,'scripts'),{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# chaipian');
 await writeFile(path.join(dir,'原片.mp4'),'video');await writeFile(path.join(dir,'原字幕.srt'),'1\n00:00:00,000 --> 00:00:01,000\n开场\n');
 const calls=[];
 const runCommand=async(program,args,{cwd})=>{
  const name=path.basename(args[0]);calls.push(name);
  if(name==='transcribe.py')await writeFile(path.join(cwd,'逐字稿.json'),JSON.stringify([{start:0,end:1.5,text:'开场口播'}]));
  else if(name==='cuts.py'){await writeFile(path.join(cwd,'切点.txt'),'0.00\n2.00\n');await writeFile(path.join(cwd,'切点-疑似.txt'),'1.20\n')}
  else if(name==='frames.py'){await mkdir(path.join(cwd,'frames'),{recursive:true});await writeFile(path.join(cwd,'frames','镜001-a.jpg'),'frame');await writeFile(path.join(cwd,'镜头表.json'),JSON.stringify([{id:'001',start:0,end:2}]))}
  else if(name==='sheet.py')await writeFile(path.join(cwd,'总览-01.jpg'),'sheet');
 };
 const study=await runReferenceStudy({dir,videoFile:'原片.mp4',subtitleFile:'原字幕.srt',skillRoot,runCommand});
 assert.deepEqual(calls,['transcribe.py','cuts.py','frames.py','sheet.py']);
 assert.deepEqual(study.cuts,[0,2]);
 assert.deepEqual(study.suspected,[1.2]);
 assert.equal(study.transcript.length,1);
 assert.deepEqual(study.frames,['frames/镜001-a.jpg']);
 assert.deepEqual(study.warnings,[]);
 const cwd=path.join(root,'task');await mkdir(cwd,{recursive:true});
 const target=await injectReferenceStudy(cwd,study);
 assert.ok(target.endsWith(path.join('skills_producer','context','reference')));
 const meta=JSON.parse(await readFile(path.join(target,'meta.json'),'utf8'));
 assert.equal(meta.video,'原片.mp4');
 assert.deepEqual(meta.cuts,[0,2]);
 assert.equal(JSON.parse(await readFile(path.join(target,'transcript.json'),'utf8')).length,1);
 await access(path.join(target,'frames','镜001-a.jpg'));
 await assert.rejects(()=>access(path.join(target,'原片.mp4')));
 const note=materialReferenceNote({referenceSource:{title:'参考片'},referenceBreakdown:null});
 assert.match(note,/reference-analysis\.json/);
 assert.match(note,/只读/);
 assert.equal(materialReferenceNote({referenceSource:null,referenceBreakdown:null}),'');
});

test('参考预处理：无字幕且 Whisper 不可用时写入空逐字稿并给出提示',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-study2-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'breakdown');await mkdir(dir,{recursive:true});
 const skillRoot=path.join(root,'chaipian');await mkdir(path.join(skillRoot,'scripts'),{recursive:true});
 const runCommand=async(program,args,{cwd})=>{
  const name=path.basename(args[0]);
  if(name==='transcribe.py')throw new Error('no whisper');
  if(name==='cuts.py')await writeFile(path.join(cwd,'切点.txt'),'0\n');
 };
 const study=await runReferenceStudy({dir,videoFile:'原片.mp4',subtitleFile:null,skillRoot,runCommand});
 assert.deepEqual(study.transcript,[]);
 assert.ok(study.warnings.some(warning=>/Whisper/.test(warning)));
 assert.deepEqual(JSON.parse(await readFile(path.join(dir,'逐字稿.json'),'utf8')),[]);
});

test('直接参考在创作准备时冻结原片及字幕、只注入已有研究，无自动转录/截帧/拆片',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-study-lazy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'breakdown'),cwd=path.join(root,'project');await mkdir(dir);await mkdir(cwd);
 await writeFile(path.join(dir,'original.mp4'),'original');await writeFile(path.join(dir,'original.srt'),'1\n00:00:00,000 --> 00:00:01,500\n原字幕\n');
 await writeFile(path.join(dir,'changed.mp4'),'different new reference');
 const referenceSource={id:'ref',title:'冻结参考',videoFile:'original.mp4',subtitleFile:'original.srt'};
 const project={referenceSource};let calls=0;
 const breakdown={read:async()=>({id:'ref',videoFile:'changed.mp4'}),dirFor:()=>dir,runCommand:async()=>{calls++;throw Error('不可调用')},skillRoot:path.join(root,'missing-skill')};
 const result=await prepareProjectReference({project,cwd,breakdown});assert.ok(result.injected);assert.equal(calls,0);assert.deepEqual(result.readDirs,[await realpath(dir)]);assert.match(referenceSource._fingerprint,/^[a-f0-9]{64}$/);
 const meta=JSON.parse(await readFile(path.join(result.studyPath,'meta.json'),'utf8'));assert.equal(meta.sourceVideoPath,await realpath(path.join(dir,'original.mp4')));assert.equal(meta.available.cuts,false);assert.equal(meta.available.transcript,true);
 assert.deepEqual(JSON.parse(await readFile(path.join(result.studyPath,'transcript.json'),'utf8')),[{start:0,end:1.5,text:'原字幕'}]);
 await assert.rejects(()=>access(path.join(result.studyPath,'cuts.json')));await assert.rejects(()=>access(path.join(result.studyPath,'original.mp4')));
 const repeated=await prepareProjectReference({project,cwd,breakdown});assert.ok(repeated.injected);assert.equal(calls,0);
 await writeFile(path.join(dir,'original.mp4'),'mutated');const changed=await prepareProjectReference({project,cwd,breakdown});assert.equal(changed.injected,false);assert.match(changed.warnings.join(' '),/已变更/);assert.equal(calls,0);
});
