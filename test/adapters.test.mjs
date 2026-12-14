import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {NativeSkillAdapter} from '../apps/server/src/skills/native.ts';
import {ShotcraftAdapter} from '../apps/server/src/skills/shotcraft.ts';
import {TableVideoAdapter} from '../apps/server/src/skills/table-video.ts';
import {loadRegistry} from '../apps/server/src/config/registry.ts';
import {claudeSandboxProfile,assertClaudeResult} from '../apps/server/src/agents/claude-runner.ts';
const spec={id:'fixture-skill',env:'FIXTURE_SKILL_PATH',candidates:['/nonexistent/skill'],required:['SKILL.md','references/rules.md'],intro:'测试 Skill'};
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'skill-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(root,'references'),{recursive:true});await writeFile(path.join(root,'SKILL.md'),'# skill');await writeFile(path.join(root,'references/rules.md'),'# rules');return root}
test('原生 Skill 适配器定位真实目录并生成阶段任务',async t=>{const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});const check=await adapter.check();assert.equal(check.path,root);assert.deepEqual(check.stages,['plan','storyboard','production']);assert.deepEqual(await adapter.readDirs(),[root]);const prompt=await adapter.prepareTask({id:'j1',stage:'production',brief:'说明',assets:['a.wav'],approvedStoryboard:{scenes:[]}});assert.match(prompt,/references\/rules\.md|SKILL\.md/);assert.match(prompt,/只执行制作阶段的当前镜头/);assert.match(prompt,/approved-storyboard\.json|已批准分镜/);assert.match(prompt,/禁止：安装或更新依赖/);assert.match(prompt,/creative-plan\.json/);const artifact={schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s1',startFrame:0,durationFrames:30,narration:'',design:'',assets:[],implementation:{engine:'remotion',componentId:'S1'}}]};assert.equal(adapter.validateOutput(artifact,'production'),artifact)});
test('原生 Skill 能力清单只报告本地真实存在的文件',async t=>{
 const root=await fixture(t);
 await writeFile(path.join(root,'SKILL.md'),'---\nname: fixture\n---\n# skill');
 const adapter=new NativeSkillAdapter({...spec,capabilities:{workflow:[['SKILL.md'],['references/rules.md']],motion_recipes:[['missing/cards-index.json']]}},{root});
 const manifest=await adapter.describe();
 assert.equal(manifest.capabilities.workflow.available,true);
 assert.deepEqual(manifest.capabilities.workflow.sources,['SKILL.md','references/rules.md']);
 assert.equal(manifest.capabilities.motion_recipes.available,false);
 assert.match(manifest.capabilities.motion_recipes.detail,/missing\/cards-index\.json/);
 assert.match(manifest.version,/^[0-9a-f]{16}$|^[^+]+-/);
});
test('Skill 内容变化后版本指纹变化，可识别升级',async t=>{
 const root=await fixture(t);
 const adapter=new NativeSkillAdapter(spec,{root});
 const before=await adapter.describe();
 await writeFile(path.join(root,'references/rules.md'),'# rules changed');
 const after=await adapter.describe();
 assert.notEqual(before.fingerprint,after.fingerprint);
 assert.notEqual(before.version,after.version);
});
test('找不到 Skill 时明确失败并指出配置项',async t=>{const adapter=new NativeSkillAdapter(spec,{});await assert.rejects(adapter.check(),/FIXTURE_SKILL_PATH/)});
test('video-shotcraft 与 table-video 适配器使用各自的 Skill ID',()=>{assert.equal(new ShotcraftAdapter().id,'video-shotcraft');assert.equal(new TableVideoAdapter().id,'table-video')});
test('Claude 沙箱只允许任务目录、临时目录和 CLI 状态目录写入',()=>{const cwd='/tmp/work';const profile=claudeSandboxProfile({cwd,tmp:'/private/tmp',home:'/Users/someone',stateDirs:['/tmp/state']});assert.match(profile,/\(deny file-write\*\)/);assert.match(profile,/subpath "\/tmp\/work"/);assert.match(profile,/subpath "\/private\/tmp"/);assert.match(profile,/subpath "\/tmp\/state"/);assert.match(profile,/subpath "\/Users\/someone\/\.claude"/);assert.match(profile,/\(literal "\/Users\/someone\/\.claude\.json"\)/);assert.match(profile,/deny network-outbound/);assert.doesNotMatch(profile,/subpath "\/Users\/someone"\)/)});
test('Claude 退出码为 0 但结果事件报错时必须失败',()=>{const ok=JSON.stringify({type:'result',subtype:'success',is_error:false,result:'done'});assert.equal(assertClaudeResult('{"type":"system"}\n'+ok).result,'done');const error=JSON.stringify({type:'result',subtype:'success',is_error:true,api_error_status:503,result:'API Error: 503'});assert.throws(()=>assertClaudeResult(error),/Claude 执行失败.*503/);assert.throws(()=>assertClaudeResult('{"type":"system"}'),/没有返回结果事件/)});
test('table-video 同时授权读取同级的 prepare / execute 入口',async t=>{const parent=await mkdtemp(path.join(os.tmpdir(),'skills-'));t.after(()=>rm(parent,{recursive:true,force:true}));for(const name of ['table-video','table-video-prepare','table-video-execute'])await mkdir(path.join(parent,name),{recursive:true});const root=path.join(parent,'table-video');await mkdir(path.join(root,'references'),{recursive:true});await mkdir(path.join(root,'assets/motion/production-core'),{recursive:true});await writeFile(path.join(root,'SKILL.md'),'# skill');for(const f of ['references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx'])await writeFile(path.join(root,f),'# file');await writeFile(path.join(parent,'table-video-prepare/SKILL.md'),'# prepare');await writeFile(path.join(parent,'table-video-execute/SKILL.md'),'# execute');const adapter=new TableVideoAdapter({root});assert.deepEqual(await adapter.readDirs(),[root,path.join(parent,'table-video-prepare'),path.join(parent,'table-video-execute')])});
test('适配器配置注册两个 Agent 与三个 Skill',async()=>{const registry=await loadRegistry('config/adapters.json');assert.deepEqual(Object.keys(registry.agents),['codex','claude']);assert.deepEqual(Object.keys(registry.skills),['video-talkcraft','video-shotcraft','table-video']);assert.deepEqual(Object.keys(registry.artifacts),['talkcraft-artifacts']);assert.equal(registry.renderer.id,'remotion')});
