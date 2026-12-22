import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {checkMaterialDraft} from '../apps/server/src/material/check.ts';
import {autoNarrationTrack} from '../apps/server/src/workflow/material-ops.ts';
import {buildCreativePrompt} from '../apps/server/src/workflow/creative-context.ts';

const html=`<!doctype html><meta charset="utf-8"><script>window.ready=Promise.resolve(true);window.CUES=[];window.renderAt=t=>{}</script>`;

async function writeValidDraft(root){
 const plan={schemaVersion:2,understanding:{summary:'开场',narrationAsset:'public/assets/video-001/audio/full.wav'},style:{direction:'黑白分格'},assets:{existing:[],needs:[]},scenes:[
  {id:'s1',purpose:'开场',narration:'第一句',visual:'大字',durationSeconds:1},
  {id:'s2',purpose:'展开',narration:'第二句',visual:'图片',durationSeconds:1},
 ],skillSources:[]};
 const script={source:'用户文字需求',format:'script',paragraphs:[
  {id:'p1',narration:'第一句',sceneId:'s1'},
  {id:'p2',narration:'第二句',sceneId:'s2'},
 ]};
 const board={schemaVersion:1,fps:12,width:320,height:180,scenes:[
  {id:'s1',startFrame:0,durationFrames:12,narration:'第一句',design:'大字',assets:[]},
  {id:'s2',startFrame:12,durationFrames:12,narration:'第二句',design:'图片',assets:[]},
 ]};
 const index={engine:'nmt',storyboard:'storyboard.json',nmt:{entry:'index.html',scenes:{s1:{entry:'shots/s1.html'},s2:{entry:'shots/s2.html',dependencies:['shared.css']}},audioTracks:[]}};
 await mkdir(path.join(root,'public/assets/video-001/audio'),{recursive:true});
 await mkdir(path.join(root,'shots'),{recursive:true});
 await mkdir(path.join(root,'audio/sfx'),{recursive:true});
 await writeFile(path.join(root,'public/assets/video-001/audio/full.wav'),'wav');
 await writeFile(path.join(root,'audio/sfx/ding.wav'),'wav');
 await writeFile(path.join(root,'shared.css'),'body{}');
 await writeFile(path.join(root,'index.html'),html);
 await writeFile(path.join(root,'shots/s1.html'),html);
 await writeFile(path.join(root,'shots/s2.html'),html);
 await writeFile(path.join(root,'creative-plan.json'),JSON.stringify(plan));
 await writeFile(path.join(root,'creative-script.json'),JSON.stringify(script));
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(board));
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 await writeFile(path.join(root,'audio/sfx-index.json'),JSON.stringify({schemaVersion:1,assets:{'sfx-ding':{id:'sfx-ding',file:'audio/sfx/ding.wav',sha256:'x',title:'叮',tags:[],source:{kind:'user'}}}}));
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[{id:'e1',sceneId:'s1',eventId:'hit',plannedFrame:3,sfxId:'sfx-ding'}]}));
 await writeFile(path.join(root,'draft-issues.json'),JSON.stringify({issues:[{kind:'other',message:'待确认'}]}));
}

test('素材创作自检脚本：完整初稿通过，并提示口播已自动进入混音',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-check-ok-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeValidDraft(root);
 const report=await checkMaterialDraft(root);
 assert.equal(report.ok,true,JSON.stringify(report.errors));
 assert.deepEqual(report.info,{scenes:2,durationFrames:24,fps:12,durationSeconds:2,narrationFile:'public/assets/video-001/audio/full.wav',sfxEvents:1,sfxAssets:1});
 assert.ok(report.warnings.some(warning=>/平台会自动把它作为 voice 音轨/.test(warning)));
});

test('素材创作自检脚本：缺少每镜入口、时间轴不连续、依赖/口播/sfxId 缺失都给出具体错误',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-check-bad-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeValidDraft(root);
 const index=JSON.parse(await (await import('node:fs/promises')).readFile(path.join(root,'studio-artifacts.json'),'utf8'));
 delete index.nmt.scenes.s2;
 index.nmt.scenes.s1.dependencies=['missing.js'];
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 const board=JSON.parse(await (await import('node:fs/promises')).readFile(path.join(root,'storyboard.json'),'utf8'));
 board.scenes[1].startFrame=99;
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(board));
 const plan=JSON.parse(await (await import('node:fs/promises')).readFile(path.join(root,'creative-plan.json'),'utf8'));
 plan.understanding.narrationAsset='video-001/audio/nope.wav';
 await writeFile(path.join(root,'creative-plan.json'),JSON.stringify(plan));
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[{id:'e1',sceneId:'s9',plannedFrame:3,sfxId:'sfx-missing'}]}));
 const report=await checkMaterialDraft(root);
 assert.equal(report.ok,false);
 assert.ok(report.errors.some(error=>/nmt\.scenes 缺少镜头 s2/.test(error)),report.errors.join('\n'));
 assert.ok(report.errors.some(error=>/依赖文件不可用：missing\.js/.test(error)));
 assert.ok(report.errors.some(error=>/startFrame 应为 12/.test(error)));
 assert.ok(report.errors.some(error=>/narrationAsset 指向的文件在工程内不存在/.test(error)));
 assert.ok(report.errors.some(error=>/sfxId 不在 audio\/sfx-index\.json/.test(error)));
 assert.ok(report.errors.some(error=>/sceneId 不在 storyboard 中/.test(error)));
});

test('口播音轨自动推导：从 narrationAsset 补 voice 音轨且不重复添加',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-narration-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'public/assets/video-001/audio'),{recursive:true});
 await writeFile(path.join(root,'public/assets/video-001/audio/full.wav'),'wav');
 const artifact={narrationAsset:'public/assets/video-001/audio/full.wav',nmt:{entry:'index.html',scenes:{},audioTracks:[]}};
 autoNarrationTrack(root,artifact);
 assert.deepEqual(artifact.nmt.audioTracks,[{file:'public/assets/video-001/audio/full.wav',startFrame:0,kind:'voice'}]);
 autoNarrationTrack(root,artifact);
 assert.equal(artifact.nmt.audioTracks.length,1);
 // 已有显式 voice 音轨时保留原样
 const explicit={narrationAsset:'public/assets/video-001/audio/full.wav',nmt:{entry:'index.html',scenes:{},audioTracks:[{file:'public/assets/video-001/audio/full.wav',kind:'voice',gainDb:-3}]}};
 autoNarrationTrack(root,explicit);
 assert.equal(explicit.nmt.audioTracks.length,1);
 assert.equal(explicit.nmt.audioTracks[0].gainDb,-3);
});

test('无 Skill 的统一提示：只规定真实 NMT 协议，计划脚本可选且不禁止研究',async()=>{
 const project={id:'p',brief:'做一支素材视频',preset:'chaipian-remake'};
 const ctx={store:{messages:()=>[]}};
 const job={stage:'plan'};
 const task={intent:'plan',stage:'plan',renderTarget:'nmt',feedback:[]};
 const prepared={primarySkill:null,skillIds:[],soundDirs:[],styleContext:null,secondarySkills:[]};
 const prompt=await buildCreativePrompt({ctx,project,job,cwd:'/not-a-project',prepared,task,contextFile:'skills_producer/context/task.json'});
 assert.match(prompt,/没有参考材料/);assert.match(prompt,/public\/assets\//);
 assert.match(prompt,/window\.renderAt/);assert.match(prompt,/可选/);
 assert.doesNotMatch(prompt,/先落盘可运行的最小初稿|不要.*寻找参考|scaffold\//);
 const generic=await buildCreativePrompt({ctx,project,job,cwd:'/not-a-project',prepared,task:{...task,renderTarget:null},contextFile:'skills_producer/context/task.json'});
 assert.doesNotMatch(generic,/当前渲染目标为 NMT HTML/);
});

test('复制到项目的自检脚本可从任意项目目录独立运行',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-check-script-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeValidDraft(root);
 await mkdir(path.join(root,'skills_producer','context'),{recursive:true});
 const {materialCheckScript}=await import('../apps/server/src/material/check-script.ts');
 await writeFile(path.join(root,'skills_producer','context','check-material-draft.mjs'),materialCheckScript);
 const {execFileSync}=await import('node:child_process');
 const out=execFileSync(process.execPath,['skills_producer/context/check-material-draft.mjs'],{cwd:root,encoding:'utf8'});
 assert.match(out,/\[素材校验\] 通过/);
});

test('scaffold 示例工程能通过自检',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-scaffold-check-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const scaffold=path.resolve('apps/server/src/material/scaffold');
 const {cp}=await import('node:fs/promises');
 await cp(scaffold,root,{recursive:true});
 const {mkdir}=await import('node:fs/promises');
 await mkdir(path.join(root,'public/assets/your-folder/audio'),{recursive:true});
 await writeFile(path.join(root,'public/assets/your-folder/audio/voice.wav'),'wav');
 const report=await checkMaterialDraft(root);
 assert.equal(report.ok,true,JSON.stringify(report.errors));
 assert.equal(report.info.scenes,2);
});
