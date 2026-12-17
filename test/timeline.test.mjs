import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {validateTimeline,normalizeTimeline} from '../packages/timeline-engine/src/validate.ts';
import {sceneTimings,totalFrames,sceneAtFrame,audioTracks,subtitleCues} from '../packages/timeline-engine/src/timing.ts';
import {animationStyle} from '../packages/timeline-engine/src/animation.ts';
import {motionComponents,timelineWarnings,assertRenderable} from '../packages/timeline-engine/src/render-plan.ts';
import {compileTimeline,compileScene,normalizePublicSrc,sanitizeLayers} from '../packages/timeline-engine/src/compile.ts';
import {parseSubtitleCues} from '../packages/media-utils/src/index.ts';
import {resolveTheme,themes,themeIds} from '../packages/themes/src/index.ts';
import {motionComponentNames} from '../packages/motion-library/src/names.ts';
import {motionRegistry} from '../apps/server/src/artifacts/motion-registry.ts';
import {buildTimelineProject} from '../apps/server/src/artifacts/timeline.ts';

const timeline=(overrides={})=>({
 schemaVersion:1,fps:30,width:1920,height:1080,
 scenes:[
  {id:'s1',durationFrames:30,layers:[{kind:'text',text:'标题',animation:{kind:'slide-up',durationFrames:10}}]},
  {id:'s2',durationFrames:20,layers:[{kind:'image',src:'assets/a.png'}]},
 ],
 ...overrides,
});
const storyboard=(overrides={})=>({
 schemaVersion:1,fps:30,width:1920,height:1080,
 scenes:[
  {id:'one',startFrame:0,durationFrames:30,narration:'一',design:'画面',assets:['a.png']},
  {id:'two',startFrame:30,durationFrames:20,narration:'二',design:'画面',assets:[]},
 ],
 ...overrides,
});

test('时间轴校验：连续时长、图层边界与素材路径',()=>{
 const ok=validateTimeline(timeline());
 assert.equal(totalFrames(ok),50);
 assert.throws(()=>validateTimeline({...timeline(),fps:0}),/fps/);
 assert.throws(()=>validateTimeline({...timeline(),scenes:[]}),/缺少镜头/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:0,layers:[]}]})),/时长/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'text',text:'x',startFrame:5,durationFrames:10}]}]})),/超出镜头时长/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'a',durationFrames:10,layers:[]},{id:'a',durationFrames:10,layers:[]}]})),/重复/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'image',src:'../escape.png'}]}]})),/相对路径/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'image',src:'/abs.png'}]}]})),/相对路径/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'text',text:'x',animation:{kind:'explode'}}]}]})),/动画类型/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'chart',variant:'bar',data:[]}]}]})),/图表数据/);
 assert.throws(()=>validateTimeline(timeline({subtitles:{cues:[{startFrame:5,endFrame:5,text:'x'}]}})),/字幕时间/);
 assert.throws(()=>validateTimeline(timeline({scenes:[{id:'s1',durationFrames:30*601,layers:[]}]})),/十分钟/);
});

test('场景时间轴由各镜时长推导，不另存绝对帧',()=>{
 const parsed=validateTimeline(timeline());
 const timings=sceneTimings(parsed);
 assert.deepEqual(timings.map(t=>[t.startFrame,t.endFrame]),[[0,30],[30,50]]);
 assert.equal(sceneAtFrame(parsed,0)?.scene.id,'s1');
 assert.equal(sceneAtFrame(parsed,30)?.scene.id,'s2');
 assert.equal(sceneAtFrame(parsed,999)?.scene.id,'s2');
});

test('归一化填充默认主题与转场，不臆造画面内容',()=>{
 const normalized=normalizeTimeline(validateTimeline(timeline()));
 assert.equal(normalized.theme?.id,'studio');
 assert.deepEqual(normalized.transition,{kind:'cut',frames:0});
 assert.equal(normalized.scenes[0].layers[0].startFrame,0);
 assert.equal(normalized.scenes[0].placeholder,undefined);
});

test('动画是帧的纯函数',()=>{
 assert.deepEqual(animationStyle({kind:'none'},10),{opacity:1,transform:'none'});
 assert.equal(animationStyle({kind:'fade',durationFrames:10},0).opacity,0);
 assert.equal(animationStyle({kind:'fade',durationFrames:10},10).opacity,1);
 assert.match(animationStyle({kind:'slide-up',durationFrames:10,distance:40},0).transform,/translateY\(40px\)/);
 assert.equal(animationStyle({kind:'typewriter',durationFrames:10},5,20,10).visibleChars,5);
 assert.equal(animationStyle({kind:'count-up',durationFrames:10},5).progress,0.5);
 assert.match(animationStyle({kind:'ken-burns',durationFrames:30,scale:1.2},15).transform,/^scale\(1\.1\d*\)$/);
});

test('动效组件注册表与动效库一致，未知组件在渲染前被拒绝',()=>{
 assert.deepEqual(motionComponentNames.slice().sort(),Object.keys(motionComponents).sort());
 assert.throws(()=>assertRenderable(validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'motion',component:'not-a-component'}]}]}))),/未知动效组件/);
 assert.doesNotThrow(()=>assertRenderable(validateTimeline(timeline({scenes:[{id:'s1',durationFrames:10,layers:[{kind:'motion',component:'count-up'}]}]}))));
 const warnings=timelineWarnings(validateTimeline(timeline({scenes:[{id:'s1',durationFrames:30,layers:[],placeholder:true}]})));
 assert.match(warnings.join('\n'),/结构占位/);
 assert.match(warnings.join('\n'),/没有图层/);
});

test('音轨与字幕被裁剪到片长，并报告越界而不静默修改',()=>{
 const parsed=validateTimeline(timeline({audio:[{src:'assets/a.wav',startFrame:40,endFrame:90},{src:'assets/b.wav',startFrame:100}],subtitles:{cues:[{startFrame:45,endFrame:60,text:'尾'},{startFrame:70,endFrame:90,text:'越界'}]}}));
 const tracks=audioTracks(parsed);
 assert.equal(tracks.length,1);
 assert.deepEqual([tracks[0].startFrame,tracks[0].endFrame],[40,50]);
 assert.match(tracks[0].warnings.join(),/裁剪/);
 const {cues}=subtitleCues(parsed);
 assert.equal(cues.length,1);
 assert.equal(cues[0].endFrame,50);
});

test('SRT 解析为帧，坏条目被跳过并计数',()=>{
 const {cues,skipped}=parseSubtitleCues('1\n00:00:00,000 --> 00:00:02,000\n第一句\n\n2\n坏时间\n第二句\n\n3\n00:00:02,000 --> 00:00:04,500\n第三句\n',30);
 assert.equal(cues.length,2);
 assert.equal(skipped,0);
 assert.deepEqual(cues.map(c=>[c.startFrame,c.endFrame]),[[0,60],[60,135]]);
 const bad=parseSubtitleCues('1\n00:00:05,000 --> 00:00:02,000\n倒序\n',30);
 assert.equal(bad.cues.length,0);
 assert.equal(bad.skipped,1);
});

test('从分镜编译时间轴：有 sidecar 时采用真实图层，无 sidecar 时明确标注占位',()=>{
 const withLayers=compileScene(storyboard().scenes[0],{id:'one',layers:[{kind:'text',text:'真实设计'}]});
 assert.equal(withLayers.placeholder,undefined);
 assert.equal(withLayers.layers[0].kind,'text');
 const placeholder=compileScene(storyboard().scenes[0]);
 assert.equal(placeholder.placeholder,true);
 assert.equal(placeholder.layers.length,1);
 assert.equal(placeholder.layers[0].src,'assets/a.png');
 const empty=compileScene(storyboard().scenes[1]);
 assert.equal(empty.placeholder,true);
 assert.deepEqual(empty.layers,[]);
 const compiled=compileTimeline({storyboard:storyboard(),sidecar:{version:1,theme:{id:'paper'},scenes:[{id:'one',layers:[{kind:'callout',text:'提示'}]}]}});
 assert.equal(compiled.theme?.id,'paper');
 assert.equal(compiled.scenes[0].layers[0].kind,'callout');
 assert.equal(compiled.scenes[1].placeholder,true);
 assert.equal(totalFrames(compiled),50);
});

test('素材路径写法归一化到 public 下，超长图层被裁剪',()=>{
 assert.equal(normalizePublicSrc('public/assets/x.png'),'assets/x.png');
 assert.equal(normalizePublicSrc('assets/x.png'),'assets/x.png');
 assert.equal(normalizePublicSrc('/assets/x.png'),'assets/x.png');
 assert.equal(normalizePublicSrc('x.png'),'assets/x.png');
 assert.equal(normalizePublicSrc('D01/图.png'),'assets/D01/图.png');
 const trimmed=sanitizeLayers([{kind:'text',text:'长',startFrame:20,durationFrames:100}],30);
 assert.deepEqual([trimmed[0].startFrame,trimmed[0].durationFrames],[20,10]);
 const late=sanitizeLayers([{kind:'text',text:'越界',startFrame:90,durationFrames:5}],30);
 assert.deepEqual([late[0].startFrame,late[0].durationFrames],[29,1]);
});

test('主题来自共享包，可按项目覆盖 token',()=>{
 assert.deepEqual(themeIds().sort(),['ink-press','paper','studio']);
 const theme=resolveTheme('paper',{colors:{accent:'#123456'}});
 assert.equal(theme.colors.accent,'#123456');
 assert.equal(theme.colors.text,'#1d1a16');
 assert.equal(resolveTheme('missing').id,'studio');
 assert.equal(themes.studio.subtitle.fontSize>0,true);
});

test('时间轴与分镜镜头顺序不一致时由调用方发现（编译层按批准时长重建）',()=>{
 const compiled=compileTimeline({storyboard:storyboard()});
 assert.deepEqual(compiled.scenes.map(s=>[s.id,s.durationFrames]),[['one',30],['two',20]]);
});


test('特效注册表由真实组件与主题生成，组件名可直接作为 timeline 引用',()=>{
 const registry=motionRegistry();
 assert.deepEqual(registry.components.map(c=>c.id).sort(),motionComponentNames.slice().sort());
 assert.ok(registry.themes.some(theme=>theme.id==='studio'));
 assert.ok(registry.animations.includes('ken-burns'));
 assert.ok(registry.transitions.includes('fade'));
 for(const component of registry.components)assert.ok(component.props.length>0,component.id);
 const withSkill=motionRegistry({skillId:'video-talkcraft',root:'/skill',cards:[{id:'chart-grow',name:'图表生长',category:'数据信息图',description:'柱状增长',source:'template/cards/chart-grow.tsx'}]});
 assert.equal(withSkill.motionSkill.id,'video-talkcraft');
 assert.equal(withSkill.skillCards[0].id,'chart-grow');
 assert.equal(withSkill.skillCards[0].doc,'references/cards/chart-grow.md');
 assert.equal(withSkill.skillCards[0].sourcePath,'/skill/template/cards/chart-grow.tsx');
 assert.ok(withSkill.motionSkill.usage.includes('原生 Remotion'));
 assert.ok(withSkill.platformComponents.some(item=>item.engine==='timeline'));
});

test('缺失素材与未知组件降级为警告并跳过，不中断编译',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'timeline-project-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'public','assets'),{recursive:true});
 await writeFile(path.join(root,'public','assets','ok.png'),'x');
 const board={schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'one',startFrame:0,durationFrames:30,narration:'',design:'',assets:['ok.png','gone.png']}]};
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(board));
 await writeFile(path.join(root,'timeline.json'),JSON.stringify({version:1,scenes:[{id:'one',layers:[
  {kind:'image',src:'assets/ok.png'},
  {kind:'image',src:'assets/gone.png'},
  {kind:'motion',component:'brand-new-thing'},
 ]}]}));
 await writeFile(path.join(root,'motion-candidates.json'),JSON.stringify([{id:'brand-new-thing',file:'components/thing.tsx',purpose:'新动效'}]));
 const project=await buildTimelineProject({cwd:root,storyboard:board,assetManifest:{assets:[]}});
 assert.equal(project.timeline.scenes[0].layers.length,1);
 assert.equal(project.timeline.scenes[0].layers[0].src,'assets/ok.png');
 assert.deepEqual(project.missingAssets,['assets/gone.png']);
 const joined=project.warnings.join('\n');
 assert.match(joined,/素材不存在/);
 assert.match(joined,/未注册动效组件/);
 assert.match(joined,/候选新动效组件/);
});

test('镜头时长只来自批准分镜，sidecar 不能改变它',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'timeline-align-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'public','assets'),{recursive:true});
 const board={schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'one',startFrame:0,durationFrames:20,narration:'',design:'',assets:[]}]};
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(board));
 await writeFile(path.join(root,'timeline.json'),JSON.stringify({version:1,scenes:[{id:'one',layers:[{kind:'text',text:'字幕'}]}]}));
 const project=await buildTimelineProject({cwd:root,storyboard:board,assetManifest:{assets:[]}});
 assert.equal(project.timeline.scenes[0].durationFrames,20);
 // A layer longer than the approved scene is clipped, not allowed to stretch it.
 assert.ok(project.timeline.scenes[0].layers.every(layer=>layer.startFrame+(layer.durationFrames||0)<=20));
});
