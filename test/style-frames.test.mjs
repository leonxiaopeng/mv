import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {preparePlanStyleFrames} from '../apps/server/src/artifacts/style-frames.ts';
import {validateCreativePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'一支讲解多 Agent 协作的口播视频'},style:{direction:'深色科技感，蓝绿强调色'},assets:{existing:[],needs:[]},scenes:[{id:'s01',purpose:'开场标题',narration:'欢迎来到频道',visual:'标题进入'},{id:'s02',purpose:'核心观点',narration:'三个要点',visual:'图表'}]});

test('规划阶段没有 AI 静态预览帧时按分镜草案生成平台静态预览帧',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');await mkdir(cwd,{recursive:true});
 const frames=await preparePlanStyleFrames({cwd,plan:plan(),project:{title:'测试视频'},jobId:'job1',previewsDir:previews});
 assert.equal(frames.length,2);
 assert.ok(frames.every(frame=>frame.generatedBy==='platform'&&frame.ext==='svg'));
 for(const [index,frame] of frames.entries()){
  assert.equal(frame.index,index);
  assert.ok(frame.sceneId);
  const svg=await readFile(path.join(previews,`job1-plan-style-${index+1}.svg`),'utf8');
  assert.match(svg,/^<svg/);
  assert.match(svg,/测试视频|开场标题|核心观点|欢迎来到频道/);
  assert.match(frame.note,/静态预览帧/);
 }
});

test('优先采用 Skill 在 style-frames/ 输出的风格帧',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');await mkdir(path.join(cwd,'style-frames'),{recursive:true});
 await writeFile(path.join(cwd,'style-frames','01-cover.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');
 await writeFile(path.join(cwd,'style-frames','notes.txt'),'ignored');
 const frames=await preparePlanStyleFrames({cwd,plan:plan(),project:{title:'测试视频'},jobId:'job2',previewsDir:previews});
 assert.equal(frames.length,1);
 assert.equal(frames[0].generatedBy,'agent');
 assert.equal(frames[0].ext,'svg');
 assert.equal(frames[0].title,'01-cover');
 const copied=await readFile(path.join(previews,'job2-plan-style-1.svg'),'utf8');
 assert.match(copied,/xmlns="http:\/\/www.w3.org\/2000\/svg"/);
});

test('风格帧声明路径越界时忽略并回退到平台生成',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');await mkdir(cwd,{recursive:true});
 const withFrames={...plan(),style:{...plan().style,frames:[{file:'../outside.svg'}]}};
 const frames=await preparePlanStyleFrames({cwd,plan:withFrames,project:{title:'测试视频'},jobId:'job3',previewsDir:previews});
 assert.equal(frames.length,2);
 assert.ok(frames.every(frame=>frame.generatedBy==='platform'));
});

test('静态预览帧可以内嵌分镜引用的真实图片素材',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');await mkdir(path.join(cwd,'public/assets/images'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/images/cover.png'),'fake-png-bytes');
 const withImage={...plan(),scenes:[{...plan().scenes[0],assets:['images/cover.png']}],assets:{existing:['a1'],needs:[]}};
 const assetManifest={assets:[{id:'a1',relativePath:'images/cover.png',type:'image'}]};
 const frames=await preparePlanStyleFrames({cwd,plan:withImage,project:{title:'测试视频'},jobId:'job4',previewsDir:previews,assetManifest});
 assert.equal(frames.length,1);
 const svg=await readFile(path.join(previews,'job4-plan-style-1.svg'),'utf8');
 assert.match(svg,/data:image\/png;base64,/);
});

test('creative-plan 接受 Skill 整理的口播字幕 script 字段',()=>{
 const base=plan();
 const valid={...base,skillSources:['SKILL.md'],script:{source:'audio/full.wav',format:'narration',text:'欢迎来到频道。三个要点。',sentences:[{text:'欢迎来到频道。',startSeconds:0,endSeconds:2.4,sceneId:'s01'},{text:'三个要点。',startSeconds:2.4,endSeconds:5,sceneId:'s02'}],notes:'时间来自字幕'}};
 assert.equal(validateCreativePlan(valid).script.sentences.length,2);
 assert.throws(()=>validateCreativePlan({...base,skillSources:['SKILL.md'],script:{sentences:[{text:''}]}}),/缺少文本/);
 assert.throws(()=>validateCreativePlan({...base,skillSources:['SKILL.md'],script:{text:123}}),/script.text/);
});

test('Skill 静态帧未嵌入真实素材时被忽略，平台用上传的真实素材重新合成',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'public/assets/images'),{recursive:true});
 await mkdir(path.join(cwd,'style-frames'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/images/cat.png'),'REAL-CAT-PNG-BYTES');
 await writeFile(path.join(cwd,'public/assets/images/bg.png'),'REAL-BG-PNG-BYTES');
 await writeFile(path.join(cwd,'style-frames/01-drawn.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="8"/></svg>');
 const withAssets={...plan(),scenes:[{...plan().scenes[0],assets:['images/bg.png','images/cat.png']}],assets:{existing:['a1','a2'],needs:[]}};
 const manifest={assets:[{id:'a1',relativePath:'images/bg.png',type:'image'},{id:'a2',relativePath:'images/cat.png',type:'image'}]};
 const frames=await preparePlanStyleFrames({cwd,plan:withAssets,project:{title:'橘猫视频'},jobId:'job-reject',previewsDir:previews,assetManifest:manifest});
 assert.equal(frames[0].generatedBy,'platform');
 assert.match(frames[0].note,/没有使用上传的真实素材/);
 assert.ok(frames[0].assetsUsed.includes('images/cat.png'));
 const svg=await readFile(path.join(previews,'job-reject-plan-style-1.svg'),'utf8');
 assert.match(svg,/data:image\/png;base64,/);
 assert.match(svg,/cat\.png/);
});

test('Skill 静态帧真实嵌入了上传素材时保留 Agent 帧',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'public/assets/images'),{recursive:true});
 await mkdir(path.join(cwd,'style-frames'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/images/cat.png'),'REAL-CAT');
 await writeFile(path.join(cwd,'style-frames/01-cat.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,UkVBTC1DQVQ=" width="10" height="10"/></svg>');
 const withAssets={...plan(),scenes:[{...plan().scenes[0],assets:['images/cat.png']}],assets:{existing:['a1'],needs:[]}};
 const manifest={assets:[{id:'a1',relativePath:'images/cat.png',type:'image'}]};
 const frames=await preparePlanStyleFrames({cwd,plan:withAssets,project:{title:'橘猫视频'},jobId:'job-keep',previewsDir:previews,assetManifest:manifest});
 assert.equal(frames.length,1);
 assert.equal(frames[0].generatedBy,'agent');
});

test('忽略超大 SVG 预览帧，同名 PNG 与 SVG 同时存在时优先使用轻量 PNG',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'public/assets/images'),{recursive:true});
 await mkdir(path.join(cwd,'style-frames'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/images/cat.png'),'REAL-CAT');
 const huge='<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,UkVBTC1DQVQ="/>'+' '.repeat(2*1024*1024+100)+'</svg>';
 await writeFile(path.join(cwd,'style-frames/01-huge.svg'),huge);
 await writeFile(path.join(cwd,'style-frames/02-pair.png'),'small-png');
 await writeFile(path.join(cwd,'style-frames/02-pair.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,UkVBTC1DQVQ="/></svg>');
 const withAssets={...plan(),scenes:[{...plan().scenes[0],assets:['images/cat.png']}],assets:{existing:['a1'],needs:[]}};
 const manifest={assets:[{id:'a1',relativePath:'images/cat.png',type:'image'}]};
 const frames=await preparePlanStyleFrames({cwd,plan:withAssets,project:{title:'橘猫视频'},jobId:'job-limit',previewsDir:previews,assetManifest:manifest});
 assert.equal(frames.length,1);
 assert.equal(frames[0].generatedBy,'agent');
 assert.equal(frames[0].ext,'png');
 assert.equal(frames[0].title,'02-pair');
});
