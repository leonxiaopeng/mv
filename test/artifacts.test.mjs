import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';import path from 'node:path';import os from 'node:os';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'artifacts-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(root,'native/talkcraft/remotion/src'),{recursive:true});const storyboard={schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:30,narration:'测试',design:'动画',assets:[]}]};await writeFile(path.join(root,'native/storyboard.json'),JSON.stringify(storyboard));await writeFile(path.join(root,'native/talkcraft/remotion/src/Main.tsx'),'original source');const index={storyboard:'native/storyboard.json',remotion:{root:'native/talkcraft/remotion',entry:'src/Main.tsx',compositionId:'NativeVideo'}};await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));return {root,index,collector:new IndexedArtifactAdapter()}}
test('收集不同原生目录，不重写或复制其动画',async t=>{const {root,collector}=await fixture(t);const result=await collector.collect(root,'storyboard');assert.equal(result.source.root,'native/talkcraft/remotion');assert.equal(result.storyboard.entry,'src/Main.tsx');assert.ok(result.artifacts.find(a=>a.path==='native/talkcraft/remotion/src/Main.tsx'));await collector.verify(result);await writeFile(path.join(root,'native/talkcraft/remotion/src/Main.tsx'),'edited');await assert.rejects(collector.verify(result),/发生变化/)});
test('已有 MP4 可索引，无需创建新的 Remotion 工程',async t=>{const {root,index,collector}=await fixture(t);delete index.remotion;index.preview='native/preview.mp4';await writeFile(path.join(root,index.preview),'fixture - not valid media');await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));const result=await collector.collect(root,'storyboard');assert.equal(result.source,null);assert.equal(result.preview,index.preview)});
test('可渲染原生工程声明了尚不存在的可选 preview 时忽略该索引，不阻断收集',async t=>{
 const {root,index,collector}=await fixture(t);
 index.preview='native/missing-preview.mp4';
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 const result=await collector.collect(root,'storyboard');
 assert.equal(result.preview,null);
 assert.equal(result.source.root,'native/talkcraft/remotion');
});
test('索引路径越界必须拒绝',async t=>{const {root,index,collector}=await fixture(t);index.storyboard='../outside.json';await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));await assert.rejects(collector.collect(root,'storyboard'),/越界/)});
test('未知分镜格式不猜测成功，符号链接不能绕过工作区',async t=>{const {root,collector}=await fixture(t);await symlink('/etc/hosts',path.join(root,'outside.txt'));await assert.rejects(collector.collect(root,'storyboard'),/符号链接/)});
test('仅有 storyboard 的时间轴制作无需逐镜 Remotion 组件',async t=>{const {root,collector}=await fixture(t);await rm(path.join(root,'studio-artifacts.json'));await writeFile(path.join(root,'storyboard.json'),JSON.stringify({schemaVersion:1,fps:30,width:1080,height:1920,scenes:[{id:'s01',startFrame:0,durationFrames:30,narration:'测试',design:'动画',assets:[]}]}));const result=await collector.collect(root,'production');assert.equal(result.engine,'timeline');assert.equal(result.storyboard.scenes[0].implementation,undefined)});
test('原生制作接受未填写逐镜组件标签的工程',async t=>{const {root,collector}=await fixture(t);const result=await collector.collect(root,'production');assert.equal(result.engine,'native');assert.equal(result.storyboard.scenes[0].implementation,undefined)});

test('工作目录内的符号链接镜像视为 Skill 工程内部结构，不拒绝也不重复入库；越界链接仍拒绝',async t=>{
 const {root,collector}=await fixture(t);
 await mkdir(path.join(root,'native/talkcraft/remotion/public'),{recursive:true});
 await mkdir(path.join(root,'public/assets'),{recursive:true});
 await writeFile(path.join(root,'public/assets/a.txt'),'asset');
 await symlink('../../../../public/assets',path.join(root,'native/talkcraft/remotion/public/assets'));
 const result=await collector.collect(root,'storyboard');
 assert.ok(result.artifacts.some(item=>item.path==='public/assets/a.txt'));
 assert.ok(!result.artifacts.some(item=>item.path.includes('public/assets/assets')));
 await symlink('../../../../outside',path.join(root,'public/outside'));
 await symlink('/etc/hosts',path.join(root,'public/assets/outside.txt'));
 await assert.rejects(collector.collect(root,'storyboard'),/符号链接/);
});

test('平台注入文件和任务日志不进入产物清单与审批哈希',async t=>{
 const {root,collector}=await fixture(t);
 for(const name of ['approved-storyboard.json','approved-plan.json','creative-plan.json','creative-script.json','agent-transcript.log','asset-finder.mjs','.asset-finder.json','found-assets.json'])await writeFile(path.join(root,name),'{}');
 const result=await collector.collect(root,'storyboard');
 const paths=result.artifacts.map(item=>item.path);
 for(const name of ['approved-storyboard.json','approved-plan.json','creative-plan.json','creative-script.json','agent-transcript.log','asset-finder.mjs','.asset-finder.json','found-assets.json'])assert.ok(!paths.includes(name),name);
 await writeFile(path.join(root,'approved-storyboard.json'),'{"changed":true}');
 await collector.verify(result);
});

test('运行临时目录与 QA 草稿不进入产物清单与审批哈希，清理后审批校验仍通过',async t=>{
 const {root,collector}=await fixture(t);
 for(const file of ['.studio-tmp/s01-bundle/app.js','.studio-home/Library/Crashpad/settings.dat','.studio-cache/x','out/qa/check.jpg']){
  const target=path.join(root,file);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,'scratch');
 }
 const result=await collector.collect(root,'production');
 const paths=result.artifacts.map(item=>item.path);
 for(const prefix of ['.studio-tmp/','.studio-home/','.studio-cache/','out/'])assert.ok(!paths.some(item=>item.startsWith(prefix)),prefix);
 await rm(path.join(root,'.studio-tmp'),{recursive:true,force:true});
 await rm(path.join(root,'.studio-home'),{recursive:true,force:true});
 await rm(path.join(root,'.studio-cache'),{recursive:true,force:true});
 await rm(path.join(root,'out'),{recursive:true,force:true});
 await collector.verify(result);
});

test('studio-artifacts 支持 SHOTBOOK 与卡片源码索引并校验真实文件',async t=>{
 const {root,index,collector}=await fixture(t);
 await writeFile(path.join(root,'native/shotbook.md'),'# SHOTBOOK');
 await mkdir(path.join(root,'native/talkcraft/remotion/src/cards'),{recursive:true});
 await writeFile(path.join(root,'native/talkcraft/remotion/src/cards/chart-grow.tsx'),'// card');
 index.shotbook='native/shotbook.md';
 index.motionSources={'chart-grow':'native/talkcraft/remotion/src/cards/chart-grow.tsx'};
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 const result=await collector.collect(root,'production');
 assert.equal(result.shotbook,'native/shotbook.md');
 assert.equal(result.motionSources['chart-grow'],'native/talkcraft/remotion/src/cards/chart-grow.tsx');
 assert.ok(result.artifacts.find(item=>item.path==='native/shotbook.md'));
 index.motionSources={'chart-grow':'native/talkcraft/remotion/src/cards/missing.tsx'};
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 const partial=await collector.collect(root,'production');
 assert.match(partial.warnings.join('\n'),/motionSources 未找到/);
 index.motionSources={};
 index.shotbook='native/missing.md';
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 const missingShotbook=await collector.collect(root,'production');
 assert.equal(missingShotbook.shotbook,null);
 assert.match(missingShotbook.warnings.join('\n'),/SHOTBOOK 文件不存在/);
});

test('平台不截断 Skill 分镜画面设计，也不忽略 scenes 下的 Skill 源码',async t=>{
 const {root,collector}=await fixture(t);
 const longDesign='开场先让真实产品图从左下方推入，同时标题沿弧线抬升，逐条强调三个卖点并保留安全区；'.repeat(8);
 await mkdir(path.join(root,'native/talkcraft/remotion/src/scenes'),{recursive:true});
 await writeFile(path.join(root,'native/talkcraft/remotion/src/scenes/Scene01.tsx'),'// skill scene source');
 await writeFile(path.join(root,'native/storyboard.json'),JSON.stringify({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:30,narration:'测试',design:longDesign,assets:[]}]}));
 const result=await collector.collect(root,'production');
 assert.equal(result.storyboard.scenes[0].design,longDesign);
 assert.ok(result.artifacts.some(item=>item.path==='native/talkcraft/remotion/src/scenes/Scene01.tsx'));
});
