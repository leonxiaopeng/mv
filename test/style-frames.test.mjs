import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {preparePlanStyleFrames} from '../apps/server/src/artifacts/style-frames.ts';
import {validateCreativePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'一支讲解多 Agent 协作的口播视频'},style:{direction:'深色科技感，蓝绿强调色'},assets:{existing:[],needs:[]},scenes:[{id:'s01',purpose:'开场标题',narration:'欢迎来到频道',visual:'标题进入'},{id:'s02',purpose:'核心观点',narration:'三个要点',visual:'图表'}]});

test('Skill 未声明静态预览产物时平台才生成兜底静态预览帧',async t=>{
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
  assert.equal(frame.fallback,true);
  assert.match(frame.note,/平台兜底/);
  assert.match(frame.note,/Skill 未声明静态预览设计产物/);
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
 assert.equal(frames[0].source,'skill');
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
 assert.ok(frames.every(frame=>frame.generatedBy==='platform'&&frame.fallback===true));
 assert.ok(frames.every(frame=>/平台兜底/.test(frame.note)&&/不可用|缺失/.test(frame.note)));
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

test('creative-plan 接受 Skill 整理的口播字幕 script 字段，且不强制句子字段完整',()=>{
 const base=plan();
 const valid={...base,skillSources:['SKILL.md'],script:{source:'audio/full.wav',format:'narration',text:'欢迎来到频道。三个要点。',sentences:[{text:'欢迎来到频道。',startSeconds:0,endSeconds:2.4,sceneId:'s01'},{text:'三个要点。',startSeconds:2.4,endSeconds:5,sceneId:'s02'}],notes:'时间来自字幕'}};
 assert.equal(validateCreativePlan(valid).script.sentences.length,2);
 assert.equal(validateCreativePlan({...base,skillSources:['SKILL.md'],script:{sentences:[{text:''}]}}).script.sentences.length,1);
 assert.equal(validateCreativePlan({...base,skillSources:['SKILL.md'],script:{text:123}}).script.text,123);
});

test('Skill 声明的静态预览帧即使未内嵌上传素材也优先采用，不被平台兜底覆盖',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'public/assets/images'),{recursive:true});
 await mkdir(path.join(cwd,'style-frames'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/images/cat.png'),'REAL-CAT-PNG-BYTES');
 await writeFile(path.join(cwd,'public/assets/images/bg.png'),'REAL-BG-PNG-BYTES');
 await writeFile(path.join(cwd,'style-frames/01-drawn.svg'),'<svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="8"/></svg>');
 const withAssets={...plan(),scenes:[{...plan().scenes[0],assets:['images/bg.png','images/cat.png']}],assets:{existing:['a1','a2'],needs:[]}};
 const manifest={assets:[{id:'a1',relativePath:'images/bg.png',type:'image'},{id:'a2',relativePath:'images/cat.png',type:'image'}]};
 const frames=await preparePlanStyleFrames({cwd,plan:withAssets,project:{title:'橘猫视频'},jobId:'job-skill-first',previewsDir:previews,assetManifest:manifest});
 assert.equal(frames.length,1);
 assert.equal(frames[0].generatedBy,'agent');
 assert.equal(frames[0].source,'skill');
 assert.equal(frames[0].fallback,undefined);
 const svg=await readFile(path.join(previews,'job-skill-first-plan-style-1.svg'),'utf8');
 assert.match(svg,/<circle/);
 assert.doesNotMatch(svg,/data:image\/png;base64,/);
});

test('creative-plan 的 style.frames 显式声明优先于目录扫描并被采用',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'custom-design'),{recursive:true});
 await writeFile(path.join(cwd,'custom-design/hero.png'),'skill-declared-png');
 const declared={...plan(),style:{...plan().style,frames:[{file:'custom-design/hero.png',title:'Skill 主视觉',note:'Skill 声明的设计产物'}]}};
 const frames=await preparePlanStyleFrames({cwd,plan:declared,project:{title:'显式声明'},jobId:'job-declared',previewsDir:previews});
 assert.equal(frames.length,1);
 assert.equal(frames[0].generatedBy,'agent');
 assert.equal(frames[0].source,'skill');
 assert.equal(frames[0].title,'Skill 主视觉');
 assert.equal(frames[0].ext,'png');
 assert.equal(frames[0].note,'Skill 声明的设计产物');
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

test('Skill 将静态预览帧放在自定义设计目录时平台自动发现并优先采用',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'visual-design','moodboard'),{recursive:true});
 await writeFile(path.join(cwd,'visual-design','moodboard','01-cover.png'),'skill-native-preview');
 const frames=await preparePlanStyleFrames({cwd,plan:plan(),project:{title:'自定义目录'},jobId:'job-scan',previewsDir:previews});
 assert.equal(frames.length,1);
 assert.equal(frames[0].generatedBy,'agent');
 assert.equal(frames[0].source,'skill');
 assert.equal(frames[0].ext,'png');
});

test('Skill 输出超过六张静态预览帧时平台全部适配保留',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'style-frames-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'cwd'),previews=path.join(dir,'previews');
 await mkdir(path.join(cwd,'style-frames'),{recursive:true});
 for(let index=0;index<8;index++)await writeFile(path.join(cwd,'style-frames',`0${index+1}.png`),`frame-${index}`);
 const frames=await preparePlanStyleFrames({cwd,plan:plan(),project:{title:'多帧'},jobId:'job-many',previewsDir:previews});
 assert.equal(frames.length,8);
 assert.ok(frames.every(frame=>frame.generatedBy==='agent'&&frame.source==='skill'));
});
