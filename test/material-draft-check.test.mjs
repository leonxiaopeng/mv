import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {autoNarrationTrack} from '../apps/server/src/workflow/material-ops.ts';
import {buildCreativePrompt} from '../apps/server/src/workflow/creative-context.ts';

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
