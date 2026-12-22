import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink,lstat,realpath,readFile,readdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {NativeSkillAdapter} from '../apps/server/src/skills/native.ts';
import {buildCreativePrompt} from '../apps/server/src/workflow/creative-context.ts';
import {TalkcraftAdapter} from '../apps/server/src/skills/talkcraft.ts';
import {ShotcraftAdapter} from '../apps/server/src/skills/shotcraft.ts';
import {TableVideoAdapter} from '../apps/server/src/skills/table-video.ts';
import {loadRegistry} from '../apps/server/src/config/registry.ts';
import {claudeSandboxProfile,assertClaudeResult,resolveClaudeModel} from '../apps/server/src/agents/claude-runner.ts';
import {codexSandboxProfile,prepareCodexHome,minimalCodexConfig} from '../apps/server/src/agents/codex-runner.ts';
import {sandboxProfile} from '../apps/server/src/agents/sandbox.ts';
import {toolCacheEnvironment} from '../apps/server/src/agents/sandbox.ts';
const spec={id:'fixture-skill',env:'FIXTURE_SKILL_PATH',candidates:['/nonexistent/skill'],required:['SKILL.md','references/rules.md'],intro:'测试 Skill'};
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'skill-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(root,'references'),{recursive:true});await writeFile(path.join(root,'SKILL.md'),'# skill');await writeFile(path.join(root,'references/rules.md'),'# rules');return root}
const promptFor=async(adapter,task,resumable=false)=>{
 const root=await adapter.locate();
 return buildCreativePrompt({ctx:{store:{messages:()=>[]}},project:{id:'p',brief:task.brief||'制作视频',script:task.script||null},job:{stage:task.stage},cwd:root,prepared:{primarySkill:adapter,secondarySkills:[]},task:{...task,skillManifest:[{id:adapter.id,root}]},contextFile:'skills_producer/context/task.json',resumable});
};
test('原生 Skill 适配器定位真实目录并生成阶段任务',async t=>{const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});const check=await adapter.check();assert.equal(check.path,root);assert.deepEqual(check.stages,['plan','keyframes','storyboard','production']);assert.deepEqual(await adapter.readDirs(),[root]);const prompt=await promptFor(adapter,{id:'j1',stage:'production',brief:'说明',assets:['a.wav'],approvedStoryboard:{scenes:[]}});assert.match(prompt,/references\/rules\.md|SKILL\.md/);assert.match(prompt,/已批准范围|已批准方案/);assert.doesNotMatch(prompt,/storyboard\.json|不安装|禁止.*node_modules/);assert.match(prompt,/未获成片批准前不执行高清导出/);assert.match(prompt,/原生方法、工具、目录/);assert.equal((prompt.match(/Skill 入口：/g)||[]).length,1);assert.equal((prompt.match(/当前授权：/g)||[]).length,1);assert.match(prompt,/平台控制代码、数据库、审批记录[^。]*只读/);const repairPrompt=await promptFor(adapter,{id:'j2',stage:'production',sceneId:'s1',brief:'说明',assets:['a.wav'],approvedStoryboard:{scenes:[]}});assert.match(repairPrompt,/本次重点镜头：s1/);assert.match(repairPrompt,/保持其他镜头不变/);const artifact={schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s1',startFrame:0,durationFrames:30,narration:'',design:'',assets:[],implementation:{engine:'remotion',componentId:'S1'}}]};assert.equal(adapter.validateOutput(artifact,'production'),artifact)});
test('任务提示不内嵌完整素材清单，也不再用平台预算覆盖 Skill 流程',async t=>{
 const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});
 const prompt=await promptFor(adapter,{id:'j1',stage:'plan',brief:'说明',assets:['a.wav'],analysis:{marker:'SHOULD_NOT_EMBED'},assetManifest:{marker:'SHOULD_NOT_EMBED'},conversation:[{role:'user',text:'SHOULD_NOT_EMBED'}]});
 assert.ok(!prompt.includes('SHOULD_NOT_EMBED'));
 assert.match(prompt,/SKILL\.md/);
 assert.match(prompt,/creative-plan\.json/);
 assert.match(prompt,/可选 script/);
 assert.match(prompt,/Skill 原生字段/);
 assert.doesNotMatch(prompt,/快速创作预演草稿/);
 assert.doesNotMatch(prompt,/工具预算/);
 assert.doesNotMatch(prompt,/素材多样性自检/);
});
test('历史关键帧/首镜任务仍尊重已批准范围，不强制额外产物格式',async t=>{
 const root=await fixture(t);const adapter=new NativeSkillAdapter(spec,{root});
 const keyframes=await promptFor(adapter,{id:'j-key',stage:'keyframes',brief:'说明',assets:['a.wav']});
 assert.doesNotMatch(keyframes,/不写 TSX|不创建.*工程|不安装/);
 assert.match(keyframes,/已批准范围|已批准方案/);assert.doesNotMatch(keyframes,/storyboard\.json/);
 assert.match(keyframes,/作品登记方式（可选/);
 assert.match(keyframes,/SKILL\.md/);
 const pilot=await promptFor(adapter,{id:'j-shot',stage:'storyboard',brief:'说明',assets:['a.wav']});
 assert.match(pilot,/已批准范围|已批准方案/);
 assert.match(pilot,/作品登记方式（可选/);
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
test('隔离 Codex config 保留用户配置的模型、插件和 MCP 工具',()=>{
 const source=`notify = [\n  "hook",\n]\nmodel = "gpt-6-sol"\nmodel_reasoning_effort = "medium"\n\n[plugins."browser@openai-bundled"]\nenabled = true\n\n[mcp_servers.node_repl]\ncommand = "node"\n\n[profiles.fast]\nmodel = "gpt-fast"\n\n[model_providers.custom]\nbase_url = "https://example.com"\n`;
 const filtered=minimalCodexConfig(source);
 assert.match(filtered,/model = "gpt-6-sol"/);
 assert.match(filtered,/model_reasoning_effort = "medium"/);
 assert.match(filtered,/\[profiles\.fast\]/);
 assert.match(filtered,/\[model_providers\.custom\]/);
 assert.match(filtered,/plugins.*browser/);
 assert.match(filtered,/mcp_servers\.node_repl/);
 assert.doesNotMatch(filtered,/notify/);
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
test('table-video 自包含，只授权读取 Skill 根目录',async t=>{
 const parent=await mkdtemp(path.join(os.tmpdir(),'skills-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 const root=path.join(parent,'table-video');await mkdir(path.join(root,'references'),{recursive:true});await mkdir(path.join(root,'assets/motion/production-core'),{recursive:true});
 await writeFile(path.join(root,'SKILL.md'),'# skill');
 for(const f of ['references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx'])await writeFile(path.join(root,f),'# file');
 const adapter=new TableVideoAdapter({root});
 assert.deepEqual(await adapter.readDirs(),[root]);
 const check=await adapter.check();
 assert.equal(check.siblings,undefined);
 assert.equal((check.notes||[]).some(note=>/缺少两阶段入口/.test(note)),false);
});
test('适配器配置注册两个 Agent 与四个 Skill（素材创作不需要 Skill）',async()=>{const registry=await loadRegistry('config/adapters.json');assert.deepEqual(Object.keys(registry.agents),['codex','claude']);assert.deepEqual(Object.keys(registry.skills),['video-talkcraft','video-shotcraft','table-video','onetake']);assert.deepEqual(Object.keys(registry.artifacts),['talkcraft-artifacts']);assert.equal(registry.renderer.id,'remotion')});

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

test('Talkcraft 原生能力仍声明 Remotion 与 SHOTBOOK，任务书不重复 Skill 方法',async t=>{
 const root=await fixture(t);const adapter=new TalkcraftAdapter({root});
 assert.equal(adapter.nativeWorkflow.engine,'native');
 assert.equal(adapter.nativeWorkflow.requiresShotbook,true);
 const plan=await promptFor(adapter,{id:'p',stage:'plan',brief:'说明',assets:[]});
 assert.match(plan,/SKILL\.md/);
 assert.match(plan,/creative-plan\.json/);
 assert.doesNotMatch(plan,/工具预算/);
 assert.doesNotMatch(plan,/工作台.*由平台托管/);assert.match(plan,/作品登记方式（可选/);
 const key=await promptFor(adapter,{id:'k',stage:'keyframes',brief:'说明',assets:[]});
 assert.match(key,/SKILL\.md/);assert.match(key,/已批准范围|已批准方案/);
 assert.doesNotMatch(key,/SHOTBOOK|storyboard\.json/);
 const shot=await promptFor(adapter,{id:'s',stage:'storyboard',brief:'说明',assets:[]});
 assert.match(shot,/已批准范围|已批准方案/);
 assert.doesNotMatch(shot,/motionSources|首镜实现|SHOTBOOK/);
 const prod=await promptFor(adapter,{id:'r',stage:'production',brief:'说明',assets:[],renderTarget:'native'});
 assert.match(prod,/原生 Remotion 工程/);
 assert.match(prod,/真实 composition 入口/);
 assert.doesNotMatch(prod,/motionSources|SHOTBOOK/);assert.match(prod,/作品登记方式（可选/);
});

test('Codex 默认模型如实读取 ~/.codex/config.toml，无法读取时回退 CLI 默认',async t=>{
 const {readCodexDefaultModel}=await import('../apps/server/src/agents/codex-runner.ts');
 const root=await mkdtemp(path.join(os.tmpdir(),'codex-model-'));t.after(()=>rm(root,{recursive:true,force:true}));
 assert.deepEqual(await readCodexDefaultModel(root),{model:null,source:'cli-default'});
 await writeFile(path.join(root,'config.toml'),'model = "gpt-5.6-luna"\nmodel_reasoning_effort = "medium"\n[profiles.x]\nmodel = "ignored"\n');
 assert.deepEqual(await readCodexDefaultModel(root),{model:'gpt-5.6-luna',source:'~/.codex/config.toml'});
});

test('连续会话仍获得当前阶段契约，完整任务数据通过文件按需读取',async t=>{
 const root=await fixture(t);
 const adapter=new NativeSkillAdapter(spec,{root});
 const task={stage:'production',brief:'制作短片',contextFile:'skills_producer/context/task.json',script:{text:'VERY_LONG_CONTEXT'},approvedPlan:{description:'VERY_LONG_CONTEXT'}};
 const prompt=await promptFor(adapter,task,true);
 assert.match(prompt,/继续当前项目会话/);
 assert.match(prompt,/已批准范围|已批准方案/);
 assert.doesNotMatch(prompt,/studio-artifacts\.json/);
 assert.match(prompt,/skills_producer\/context\/task\.json/);
 assert.doesNotMatch(prompt,/VERY_LONG_CONTEXT|不安装|禁止.*node_modules/);
 assert.ok(prompt.length<1200);
});

test('Codex 任务使用 Git marketplace 的已安装本地副本，避免每轮联网更新',async t=>{
 const {cachedMarketplaceConfig}=await import('../apps/server/src/agents/codex-runner.ts');
 const root=await fixture(t);
 const local=path.join(root,'.tmp','marketplaces','video-sop');
 await mkdir(local,{recursive:true});
 const config='[marketplaces.video-sop]\nsource_type = "git"\nsource = "https://example.com/marketplace.git"\n\n[plugins."video-sop@video-sop"]\nenabled = true\n';
 const prepared=cachedMarketplaceConfig(config,root);
 assert.match(prepared,/source_type = "local"/);
 assert.ok(prepared.includes(JSON.stringify(local)));
 assert.doesNotMatch(prepared,/https:\/\/example\.com/);
 assert.match(prepared,/enabled = true/);
});

test('Agent 子进程继承 macOS 系统代理，保留用户环境配置与本机服务例外',async()=>{
 const {proxyEnvironment}=await import('../apps/server/src/agents/sandbox.ts');
 const settings=`<dictionary> {
  ExceptionsList : <array> {
   0 : 127.0.0.1
   1 : *.local
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
 }`;
 const env=proxyEnvironment(settings,{});
 assert.equal(env.HTTPS_PROXY,'http://127.0.0.1:7897');
 assert.equal(env.http_proxy,'http://127.0.0.1:7897');
 assert.match(env.NO_PROXY,/localhost/);
 assert.match(env.NO_PROXY,/\.local/);
 const custom=proxyEnvironment(settings,{HTTPS_PROXY:'http://custom:8000',NO_PROXY:'internal'});
 assert.equal(custom.HTTPS_PROXY,undefined);
 assert.equal(custom.NO_PROXY,undefined);
 assert.deepEqual(proxyEnvironment(settings,{ALL_PROXY:'socks5://custom:8080'}),{});
});

test('MCP 显式 CODEX_HOME 使用当前项目隔离目录',async()=>{
 const {isolatedMcpHome}=await import('../apps/server/src/agents/codex-runner.ts');
 const config='[mcp_servers.node_repl.env]\nCODEX_HOME = "/users/example/.codex"\nNODE_REPL_NODE_PATH = "/usr/bin/node"\n';
 const prepared=isolatedMcpHome(config,'/tmp/task/codex-state');
 assert.match(prepared,/CODEX_HOME = "\/tmp\/task\/codex-state"/);
 assert.match(prepared,/NODE_REPL_NODE_PATH = "\/usr\/bin\/node"/);
});

test('外层已隔离时 Node REPL 使用其支持的原生选项，避免嵌套 sandbox',async()=>{
 const {isolatedMcpHome}=await import('../apps/server/src/agents/codex-runner.ts');
 const source='[mcp_servers.node_repl]\ncommand = "/opt/bin/node_repl"\nargs = []\n\n[mcp_servers.another]\ncommand = "/opt/bin/tool"\nargs = ["existing"]\n';
 const config=isolatedMcpHome(source,'/tmp/task',command=>command.endsWith('/node_repl'));
 assert.match(config,/args = \["--disable-sandbox", \]/);
 assert.match(config,/args = \["existing"\]/);
 assert.equal(isolatedMcpHome(config,'/tmp/task',command=>command.endsWith('/node_repl')).match(/--disable-sandbox/g).length,1);
});

test('工具缓存指向项目工作区可写目录：EARSHOT_HOME 继承 XDG_CACHE_HOME 的沙箱边界',()=>{
 // earshot derives its cache from EARSHOT_HOME (not XDG_CACHE_HOME); under the
 // Seatbelt sandbox only the project workspace is writable, so both must point
 // inside .studio-cache.
 const env=toolCacheEnvironment('/tmp/work');
 assert.equal(env.XDG_CACHE_HOME,'/tmp/work/.studio-cache');
 assert.equal(env.EARSHOT_HOME,'/tmp/work/.studio-cache/earshot');
 assert.match(path.resolve(env.EARSHOT_HOME),/^\/tmp\/work\/\.studio-cache\//);
 // The sandbox allows the workspace tree, so the nested cache is writable.
 const profile=claudeSandboxProfile({cwd:'/tmp/work',tmp:'/private/tmp',stateDirs:['/tmp/state'],controllerPort:5173});
 assert.match(profile,/\(subpath "\/tmp\/work"\)/);
});

test('内建预设（素材创作）可精简挂载：Claude 不链接 skills/commands/plugins，Codex 不链接用户 skills 与插件',async t=>{
 const {prepareClaudeConfig}=await import('../apps/server/src/agents/claude-runner.ts');
 const {minimalCodexConfigFor}=await import('../apps/server/src/agents/codex-runner.ts');
 // Claude: built-in preset config dir keeps settings (model/env) but no skills/plugins.
 const root=await mkdtemp(path.join(os.tmpdir(),'claude-min-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const source=path.join(root,'real-claude');await mkdir(path.join(source,'skills','alpha'),{recursive:true});await mkdir(path.join(source,'plugins','cache','p'),{recursive:true});
 await writeFile(path.join(source,'settings.json'),JSON.stringify({model:'sonnet',env:{ANTHROPIC_MODEL:'m'},enabledPlugins:{'superpowers@claude-plugins-official':true}}));
 await writeFile(path.join(source,'skills','alpha','SKILL.md'),'# alpha');
 const full=path.join(root,'full');await prepareClaudeConfig({source,configDir:full,agentsSkills:null});
 assert.ok((await readdir(path.join(full,'skills'))).includes('alpha'));
 assert.ok((await lstat(path.join(full,'skills','alpha'))).isSymbolicLink());
 assert.ok((await lstat(path.join(full,'plugins','cache','p'))).isSymbolicLink());
 const minimal=path.join(root,'minimal');await prepareClaudeConfig({source,configDir:minimal,agentsSkills:null,includeResources:false});
 assert.equal(existsSync(path.join(minimal,'skills')),false);
 assert.equal(existsSync(path.join(minimal,'plugins')),false);
 const settings=JSON.parse(await readFile(path.join(minimal,'settings.json'),'utf8'));
 assert.equal(settings.model,'sonnet');
 assert.equal(settings.env.ANTHROPIC_MODEL,'m');
 assert.deepEqual(settings.enabledPlugins,{});
 // Codex: built-in preset keeps model/provider/MCP but drops plugins and user skills.
 const codexHome=await mkdtemp(path.join(os.tmpdir(),'codex-min-'));t.after(()=>rm(codexHome,{recursive:true,force:true}));
 const realCodex=path.join(codexHome,'real'),target=path.join(codexHome,'target');
 await mkdir(path.join(realCodex,'skills','video-talkcraft'),{recursive:true});await writeFile(path.join(realCodex,'skills','video-talkcraft','SKILL.md'),'# s');
 await mkdir(path.join(realCodex,'plugins','cache','x'),{recursive:true});
 await writeFile(path.join(realCodex,'config.toml'),'model = "gpt-5"\nmodel_reasoning_effort = "medium"\n\n[marketplaces.video-sop]\nsource_type = "git"\nsource = "https://example.com/m.git"\n\n[plugins."video-sop@video-sop"]\nenabled = true\n\n[mcp_servers.node_repl]\ncommand = "node"\n');
 await prepareCodexHome(realCodex,target,undefined,{minimal:true});
 assert.equal(existsSync(path.join(target,'skills','video-talkcraft')),false);
 assert.equal(existsSync(path.join(target,'plugins','cache','x')),false);
 const config=await readFile(path.join(target,'config.toml'),'utf8');
 assert.match(config,/model = "gpt-5"/);
 assert.match(config,/mcp_servers\.node_repl/);
 assert.doesNotMatch(config,/\[plugins\./);
 assert.doesNotMatch(config,/\[marketplaces\./);
 assert.match(minimalCodexConfigFor('model = "x"\n[plugins."a@b"]\nenabled = true\n','minimal'),/model = "x"/);
 assert.doesNotMatch(minimalCodexConfigFor('model = "x"\n[plugins."a@b"]\nenabled = true\n','minimal'),/plugins/);
});
