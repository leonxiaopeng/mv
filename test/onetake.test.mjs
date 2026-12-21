import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {OnetakeAdapter} from '../apps/server/src/skills/onetake.ts';
import {loadRegistry} from '../apps/server/src/config/registry.ts';

const onetakeFiles=['SKILL.md','lib/motion.js','lib/ui_kit.js','looks/looks.json','templates/comp.html','scripts/render.py','scripts/probe.py','scripts/stills.py','scripts/verify_promo.py','scripts/analyze_ref.py','scripts/music_map.py','scripts/sfx_palette.py','references/rhythm.md','references/reference-deconstruction.md','references/motion-library.md','references/composition.md'];
async function onetakeFixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'onetake-skill-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const file of onetakeFiles){await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),`# ${file}`)}
 return root;
}
test('onetake 适配器定位真实文件、声明能力与独立检查点，并提供 compRenderer',async t=>{
 const root=await onetakeFixture(t);
 const adapter=new OnetakeAdapter({root});
 assert.equal(adapter.id,'onetake');
 const manifest=await adapter.describe();
 assert.equal(manifest.capabilities.workflow.available,true);
 assert.equal(manifest.capabilities.motion_recipes.available,true);
 assert.equal(manifest.capabilities.sound_design.available,true);
 assert.deepEqual(manifest.capabilities.motion_recipes.sources.sort(),['lib/motion.js','references/motion-library.md'].sort());
 const checkpoints=manifest.checkpoints.map(item=>item.title).join('、');
 assert.doesNotMatch(checkpoints,/首镜/);
 assert.equal(typeof manifest.phases[0].platform,'string');
 assert.deepEqual(await adapter.readDirs(),[root]);
 const comp=await adapter.compRenderer();
 assert.equal(comp.python,'python3');
 assert.equal(comp.script,path.join(root,'scripts/render.py'));
});
test('onetake 任务书按阶段要求 comp 产物且不套用 Remotion 规则',async t=>{
 const root=await onetakeFixture(t);
 const adapter=new OnetakeAdapter({root});
 const plan=await adapter.prepareTask({id:'j1',stage:'plan',brief:'做一个发布短片',assets:['a.mp4']});
 assert.match(plan,/SKILL\.md/);
 assert.match(plan,/creative-plan\.json/);
 assert.match(plan,/ontake|概念|节拍|onetake/i);
 assert.doesNotMatch(plan,/Remotion/);
 assert.doesNotMatch(plan,/motionRefs/);
 const prod=await adapter.prepareTask({id:'j2',stage:'production',brief:'做一个发布短片',assets:['a.mp4'],approvedPlan:{scenes:[{id:'b1',purpose:'开场',narration:'',visual:'点变成字',durationSeconds:3}]}});
 assert.match(prod,/comp\.html/);
 assert.match(prod,/studio-artifacts\.json/);
 assert.match(prod,/render\.py/);
 assert.match(prod,/render\.py 生成草稿并完成其原生验收.*高清 --final 由审批后的交付执行/);
 assert.match(prod,/一镜到底|整片/);
 assert.doesNotMatch(prod,/window\.__motion/);
 assert.doesNotMatch(prod,/Remotion/);
 const repair=await adapter.prepareTask({id:'j3',stage:'production',brief:'x',feedback:[{stage:'plan',text:'把第三拍提前',at:'2026-12-19T00:00:00Z'}],approvedPlan:{scenes:[]}});
 assert.match(repair,/返修|修改意见/);
 assert.match(repair,/comp\.html/);
 const conv=await adapter.prepareTask({id:'j4',stage:'conversation',brief:'x',assets:[]});
 assert.match(conv,/creative-script\.json/);
});
test('onetake 注册到适配器配置',async()=>{
 const registry=await loadRegistry('config/adapters.json');
 assert.ok(registry.skills['onetake']);
 assert.equal(registry.skills['onetake'].id,'onetake');
});

import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
async function compFixture(t,extra={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const storyboard={schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:90,narration:'',design:'点变成标题',assets:[]}]};
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(storyboard));
 await writeFile(path.join(root,'comp.html'),'<html></html>');
 const index={engine:'comp',storyboard:'storyboard.json',comp:'comp.html',...extra};
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 return {root,storyboard,index};
}
test('收集器识别 comp 引擎并校验 comp 与 audio 路径',async t=>{
 const collector=new IndexedArtifactAdapter();
 const {root}=await compFixture(t);
 const result=await collector.collect(root,'production');
 assert.equal(result.engine,'comp');
 assert.equal(result.comp,'comp.html');
 assert.equal(result.audio,null);
 assert.equal(result.source,null);
 assert.equal(result.storyboard.scenes[0].id,'b1');
 const {root:withAudio}=await compFixture(t,{audio:'mix.wav'});
 await writeFile(path.join(withAudio,'mix.wav'),'wav');
 const audioResult=await collector.collect(withAudio,'production');
 assert.equal(audioResult.audio,'mix.wav');
 const {root:bad}=await compFixture(t,{comp:'../outside.html'});
 await assert.rejects(collector.collect(bad,'production'),/越界/);
 const {root:missing}=await compFixture(t,{comp:'missing.html'});
 await assert.rejects(collector.collect(missing,'production'));
});

import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {readFile} from 'node:fs/promises';
test('comp 渲染调用 Skill 的 render.py 并传递 --final/--sfx',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-render-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'.studio-render'),{recursive:true});
 await writeFile(path.join(root,'comp.html'),'<html></html>');
 const calls=[];
 const fakeRun=async(cmd,args,options)=>{calls.push({cmd,args,options});const out=args[args.indexOf('--out')+1];await writeFile(out,'mp4');return ''};
 const renderer=new RemotionRenderer({run:fakeRun});
 renderer.validateVideo=async()=>({info:{},warnings:[]});
 const artifact={renderEngine:'comp',compPath:'comp.html',compAudio:'mix.wav',fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:90,narration:'',design:'',assets:[]}],compRenderer:{python:'python3',script:'/skill/scripts/render.py'}};
 await renderer.render(root,artifact,path.join(root,'out.mp4'),'preview');
 assert.equal(calls.length,1);
 assert.equal(calls[0].cmd,'python3');
 assert.deepEqual(calls[0].args.slice(0,2),['/skill/scripts/render.py',path.join(root,'comp.html')]);
 assert.ok(calls[0].args.includes('--workers'));
 assert.ok(calls[0].args.includes('--sfx'));
 assert.ok(calls[0].args.includes('--final')===false);
 assert.equal(await readFile(path.join(root,'out.mp4'),'utf8'),'mp4');
 await renderer.render(root,artifact,path.join(root,'final.mp4'),'final');
 assert.ok(calls[1].args.includes('--final'));
 await assert.rejects(renderer.renderScene(root,artifact,path.join(root,'clip.mp4'),{sceneId:'b1'}),/不支持按镜头单独重渲/);
 assert.equal((await renderer.describeRevision(root,artifact)).engine,'comp');
});
test('comp 渲染失败时抛出 render.py 错误摘要',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-fail-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const renderer=new RemotionRenderer({run:async()=>{throw new Error('python3 退出 1: read window not still')}});
 const artifact={renderEngine:'comp',compPath:'comp.html',compAudio:null,fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:30,narration:'',design:'',assets:[]}],compRenderer:{python:'python3',script:'/skill/scripts/render.py'}};
 await assert.rejects(renderer.render(root,artifact,path.join(root,'out.mp4'),'preview'),error=>{assert.match(error.message,/comp 渲染失败.*read window not still/);assert.equal(error.renderRetryable,false);return true});
});
