import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink,lstat,realpath,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {NativeSkillAdapter} from '../apps/server/src/skills/native.ts';
import {TalkcraftAdapter} from '../apps/server/src/skills/talkcraft.ts';
import {ShotcraftAdapter} from '../apps/server/src/skills/shotcraft.ts';
import {TableVideoAdapter} from '../apps/server/src/skills/table-video.ts';
import {loadRegistry} from '../apps/server/src/config/registry.ts';
import {claudeSandboxProfile,assertClaudeResult,resolveClaudeModel} from '../apps/server/src/agents/claude-runner.ts';
import {codexSandboxProfile,prepareCodexHome,minimalCodexConfig} from '../apps/server/src/agents/codex-runner.ts';
import {sandboxProfile} from '../apps/server/src/agents/sandbox.ts';
const spec={id:'fixture-skill',env:'FIXTURE_SKILL_PATH',candidates:['/nonexistent/skill'],required:['SKILL.md','references/rules.md'],intro:'测试 Skill'};
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'skill-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(root,'references'),{recursive:true});await writeFile(path.join(root,'SKILL.md'),'# skill');await writeFile(path.join(root,'references/rules.md'),'# rules');return root}
test('原生 Skill 适配器定位真实目录并生成阶段任务',async t=>{const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});const check=await adapter.check();assert.equal(check.path,root);assert.deepEqual(check.stages,['plan','keyframes','storyboard','production']);assert.deepEqual(await adapter.readDirs(),[root]);const prompt=await adapter.prepareTask({id:'j1',stage:'production',brief:'说明',assets:['a.wav'],approvedStoryboard:{scenes:[]}});assert.match(prompt,/references\/rules\.md|SKILL\.md/);assert.match(prompt,/一次完成整片所有镜头/);assert.match(prompt,/approved-storyboard\.json|已批准分镜/);assert.match(prompt,/禁止安装或更新依赖/);assert.match(prompt,/creative-plan\.json/);assert.match(prompt,/统一交互协议/);const repairPrompt=await adapter.prepareTask({id:'j2',stage:'production',sceneId:'s1',brief:'说明',assets:['a.wav'],approvedStoryboard:{scenes:[]}});assert.match(repairPrompt,/单镜返修/);assert.match(repairPrompt,/其他镜头/);const artifact={schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s1',startFrame:0,durationFrames:30,narration:'',design:'',assets:[],implementation:{engine:'remotion',componentId:'S1'}}]};assert.equal(adapter.validateOutput(artifact,'production'),artifact)});
test('任务提示不内嵌完整素材清单，也不再用平台预算覆盖 Skill 流程',async t=>{
 const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});
 const prompt=await adapter.prepareTask({id:'j1',stage:'plan',brief:'说明',assets:['a.wav'],analysis:{marker:'SHOULD_NOT_EMBED'},assetManifest:{marker:'SHOULD_NOT_EMBED'},conversation:[{role:'user',text:'SHOULD_NOT_EMBED'}]});
 assert.ok(!prompt.includes('SHOULD_NOT_EMBED'));
 assert.match(prompt,/按 Skill 的 SKILL\.md/);
 assert.match(prompt,/不需要逐文件写识别声明/);
 assert.match(prompt,/assetNotes/);
 assert.match(prompt,/creative-plan\.json/);
 assert.match(prompt,/语义段落/);
 assert.match(prompt,/视频文件/);
 assert.doesNotMatch(prompt,/快速创作预演草稿/);
 assert.doesNotMatch(prompt,/工具预算/);
 assert.doesNotMatch(prompt,/素材多样性自检/);
});
test('关键帧阶段提示禁止触碰 Remotion，首镜阶段保留 Skill 流程与缩略图提示',async t=>{
 const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});
 const keyframes=await adapter.prepareTask({id:'j-key',stage:'keyframes',brief:'说明',assets:['a.wav']});
 assert.match(keyframes,/不要写任何 TSX\/JSX\/Remotion/);
 assert.match(keyframes,/design-keyframes\//);
 assert.match(keyframes,/storyboard\.json/);
 assert.match(keyframes,/asset-manifest\.json/);
 assert.match(keyframes,/不要把同一套背景/);
 assert.match(keyframes,/按所选 Skill 的 SKILL\.md 与规则/);
 const pilot=await adapter.prepareTask({id:'j-shot',stage:'storyboard',brief:'说明',assets:['a.wav']});
 assert.match(pilot,/首镜实现/);
 assert.match(pilot,/按所选 Skill 的流程/);
 assert.match(pilot,/approved-storyboard\.json/);
 assert.match(pilot,/\.thumb\.jpg/);
});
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
test('Claude 沙箱只允许任务目录、临时目录和任务隔离状态目录写入',()=>{
 const cwd='/tmp/work';const profile=claudeSandboxProfile({cwd,tmp:'/private/tmp',stateDirs:['/tmp/isolated-state'],controllerPort:5173});
 assert.match(profile,/\(deny file-write\*\)/);
 assert.match(profile,/subpath "\/tmp\/work"/);
 assert.match(profile,/subpath "\/private\/tmp"/);
 assert.match(profile,/subpath "\/tmp\/isolated-state"/);
 assert.doesNotMatch(profile,/\.claude/);
 assert.match(profile,/deny network-outbound \(remote ip "localhost:5173"\)/);
 const codex=codexSandboxProfile({cwd:'/tmp/work',codexHome:'/tmp/project/.runtime/codex',controllerPort:5173});
 assert.match(codex,/subpath "\/tmp\/project\/\.runtime\/codex"/);
 assert.doesNotMatch(codex,/\.codex"/);
});
test('Codex 隔离目录迁移旧 skills 链接并保留独立系统技能目录',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'codex-home-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const realHome=path.join(root,'real'),target=path.join(root,'runtime');
 await mkdir(path.join(realHome,'skills','.system'),{recursive:true});
 await mkdir(path.join(realHome,'skills','custom'),{recursive:true});
 await writeFile(path.join(realHome,'skills','.system','marker'),'real');
 await mkdir(target);await symlink(path.join(realHome,'skills'),path.join(target,'skills'));
 await prepareCodexHome(realHome,target);
 assert.equal((await lstat(path.join(target,'skills'))).isSymbolicLink(),false);
 assert.equal(await realpath(path.join(target,'skills','custom')),await realpath(path.join(realHome,'skills','custom')));
 await mkdir(path.join(target,'skills','.system'),{recursive:true});
 await writeFile(path.join(target,'skills','.system','marker'),'isolated');
 assert.equal(await readFile(path.join(realHome,'skills','.system','marker'),'utf8'),'real');
 await prepareCodexHome(realHome,target);
});
test('临时 Codex config 只保留模型配置，移除插件/MCP/推荐工具以减小上下文',()=>{
 const source=`notify = [\n  "hook",\n]\nmodel = "gpt-6-sol"\nmodel_reasoning_effort = "medium"\n\n[plugins."browser@openai-bundled"]\nenabled = true\n\n[mcp_servers.node_repl]\ncommand = "node"\n\n[profiles.fast]\nmodel = "gpt-fast"\n\n[model_providers.custom]\nbase_url = "https://example.com"\n`;
 const filtered=minimalCodexConfig(source);
 assert.match(filtered,/model = "gpt-6-sol"/);
 assert.match(filtered,/model_reasoning_effort = "medium"/);
 assert.match(filtered,/\[profiles\.fast\]/);
 assert.match(filtered,/\[model_providers\.custom\]/);
 assert.doesNotMatch(filtered,/plugins|mcp_servers|notify|browser/);
});

test('两个 Agent 的沙箱都放行 zsh heredoc 与 /dev/null，只拦工作台端口',()=>{const quoteTest=profile=>{assert.match(profile,/\(literal "\/dev\/null"\)/);assert.match(profile,/\(literal "\/dev\/tty"\)/);assert.match(profile,/\(subpath "\/private\/tmp"\)/);assert.doesNotMatch(profile,/localhost:\*/);assert.doesNotMatch(profile,/deny file-write\*\)\s*\(allow file-write\*\)/)};quoteTest(claudeSandboxProfile({cwd:'/tmp/work',tmp:'/private/var/folders/x/T',stateDirs:['/tmp/isolated-state'],controllerPort:4000}));const codex=sandboxProfile({cwd:'/tmp/work',writable:['/private/var/folders/x/T','/Users/someone/.codex'],controllerPort:4000});quoteTest(codex);assert.match(codex,/\(deny network-outbound \(remote ip "localhost:4000"\)\)/)});
test('Claude 退出码为 0 但结果事件报错时必须失败',()=>{const ok=JSON.stringify({type:'result',subtype:'success',is_error:false,result:'done'});assert.equal(assertClaudeResult('{"type":"system"}\n'+ok).result,'done');const error=JSON.stringify({type:'result',subtype:'success',is_error:true,api_error_status:503,result:'API Error: 503'});assert.throws(()=>assertClaudeResult(error),/Claude 执行失败.*503/);assert.throws(()=>assertClaudeResult('{"type":"system"}'),/没有返回结果事件/)});
test('Claude 默认模型按 CLI 设置解析别名映射',()=>{
 const settings={model:'sonnet',env:{ANTHROPIC_DEFAULT_SONNET_MODEL:'deepseek-ai/DeepSeek-V4.1-Flash-1214[1M]'}};
 const resolved=resolveClaudeModel({settings,env:{}});
 assert.equal(resolved.model,'deepseek-ai/DeepSeek-V4.1-Flash-1214[1M]');
 assert.equal(resolved.alias,'sonnet');
 assert.equal(resolved.source,'settings.model');
 assert.equal(resolveClaudeModel({settings,env:{ANTHROPIC_MODEL:'custom-model'}}).model,'custom-model');
 assert.equal(resolveClaudeModel({settings:{model:'opus'},env:{}}).model,'opus');
 assert.equal(resolveClaudeModel({settings:{model:'sonnet'},env:{ANTHROPIC_DEFAULT_SONNET_MODEL:'deepseek-ai/env-mapped'}}).model,'deepseek-ai/env-mapped');
 assert.deepEqual(resolveClaudeModel({settings:{},env:{}}),{model:null,alias:null,configured:null,source:'cli-default'});
});
test('table-video 同时授权读取同级的 prepare / execute 入口',async t=>{const parent=await mkdtemp(path.join(os.tmpdir(),'skills-'));t.after(()=>rm(parent,{recursive:true,force:true}));for(const name of ['table-video','table-video-prepare','table-video-execute'])await mkdir(path.join(parent,name),{recursive:true});const root=path.join(parent,'table-video');await mkdir(path.join(root,'references'),{recursive:true});await mkdir(path.join(root,'assets/motion/production-core'),{recursive:true});await writeFile(path.join(root,'SKILL.md'),'# skill');for(const f of ['references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx'])await writeFile(path.join(root,f),'# file');await writeFile(path.join(parent,'table-video-prepare/SKILL.md'),'# prepare');await writeFile(path.join(parent,'table-video-execute/SKILL.md'),'# execute');const adapter=new TableVideoAdapter({root});assert.deepEqual(await adapter.readDirs(),[root,path.join(parent,'table-video-prepare'),path.join(parent,'table-video-execute')])});
test('适配器配置注册两个 Agent 与四个 Skill',async()=>{const registry=await loadRegistry('config/adapters.json');assert.deepEqual(Object.keys(registry.agents),['codex','claude']);assert.deepEqual(Object.keys(registry.skills),['video-talkcraft','video-shotcraft','table-video','onetake']);assert.deepEqual(Object.keys(registry.artifacts),['talkcraft-artifacts']);assert.equal(registry.renderer.id,'remotion')});

test('Shotcraft 官方模板配色主题从 Skill 真实文件读取',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'shot-theme-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'template/src/themes'),{recursive:true});
 await mkdir(path.join(root,'references/shots'),{recursive:true});
 for(const file of ['SKILL.md','references/pipeline.md','references/guided-free-creation.md','template/TEMPLATE.md']){await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),'# '+file)}
 await writeFile(path.join(root,'template/src/themes/palettes.json'),JSON.stringify({midnight:{page:'#090f1a',surface:'#111c2c',field:'#162438',text:'#f0f5ff',muted:'#9babbe',accent:'#61d9ef',border:'#293b52'}}));
 await writeFile(path.join(root,'template/src/themes/manifest.tsx'),"const presets = [{id: 'ink-press', label: '纸质 · Ink Press'}, {id: 'midnight', label: '暗黑 · Midnight'}];");
 await writeFile(path.join(root,'template/src/themes/visual-theme.tsx'),"export const THEME = {id:'modern-light', page:'#f4f7fb', surface:'#ffffff', field:'#edf2f8', text:'#142238', muted:'#5c6b82', accent:'#2563eb', border:'#d8e2ef'};\nexport const VISUAL_THEMES = {'ink-press': {...THEME, id:'ink-press', page:'#f2eee6'}};");
 const adapter=new ShotcraftAdapter({root});
 const themes=await adapter.styleThemes();
 assert.deepEqual(themes.map(theme=>theme.id),['ink-press','midnight']);
 assert.equal(themes[1].name,'暗黑 · Midnight');
 assert.equal(themes[1].colors.accent,'#61d9ef');
 assert.equal(themes[0].colors.page,'#f2eee6');
 assert.equal(themes[0].colors.accent,'#2563eb');
});

test('Talkcraft 阶段任务要求原生 Remotion、SHOTBOOK 与真实卡片来源',async t=>{
 const root=await fixture(t);const adapter=new TalkcraftAdapter({root});
 assert.equal(adapter.nativeWorkflow.engine,'native');
 assert.equal(adapter.nativeWorkflow.requiresShotbook,true);
 const plan=await adapter.prepareTask({id:'p',stage:'plan',brief:'说明',assets:[]});
 assert.match(plan,/cards-index\.json/);
 assert.doesNotMatch(plan,/不要读取 cards-index/);
 assert.doesNotMatch(plan,/工具预算/);
 assert.match(plan,/Skill 原生工作台.*由平台托管/);
 const key=await adapter.prepareTask({id:'k',stage:'keyframes',brief:'说明',assets:[]});
 assert.match(key,/SHOTBOOK/);
 assert.match(key,/shotbook\.md/);
 assert.match(key,/cards-index\.json/);
 assert.doesNotMatch(key,/不要读取卡片源码/);
 assert.match(key,/可按 Skill 规范读取对应卡片源码/);
 assert.doesNotMatch(key,/不要一次读完整库/);
 const shot=await adapter.prepareTask({id:'s',stage:'storyboard',brief:'说明',assets:[]});
 assert.match(shot,/原生 Remotion 工程/);
 assert.match(shot,/平台.*自动接入并打开|自动接入并打开/);
 assert.doesNotMatch(shot,/不要启动 Skill 自身工作台/);
 assert.match(shot,/lock-project|link-project\.sh/);
 assert.match(shot,/motionSources/);
 assert.match(shot,/template\/cards\/<id>\.tsx/);
 assert.doesNotMatch(shot,/动效先走本地特效注册表 motion-registry\.json/);
 assert.match(shot,/motionSkill\.cards/);
 const prod=await adapter.prepareTask({id:'r',stage:'production',brief:'说明',assets:[]});
 assert.match(prod,/motionSources/);
 assert.match(prod,/平台时间轴组件名/);
});

test('Codex 默认模型如实读取 ~/.codex/config.toml，无法读取时回退 CLI 默认',async t=>{
 const {readCodexDefaultModel}=await import('../apps/server/src/agents/codex-runner.ts');
 const root=await mkdtemp(path.join(os.tmpdir(),'codex-model-'));t.after(()=>rm(root,{recursive:true,force:true}));
 assert.deepEqual(await readCodexDefaultModel(root),{model:null,source:'cli-default'});
 await writeFile(path.join(root,'config.toml'),'model = "gpt-5.6-luna"\nmodel_reasoning_effort = "medium"\n[profiles.x]\nmodel = "ignored"\n');
 assert.deepEqual(await readCodexDefaultModel(root),{model:'gpt-5.6-luna',source:'~/.codex/config.toml'});
});
