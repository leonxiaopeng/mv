import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {NativeSkillAdapter} from '../apps/server/src/skills/native.ts';
import {TalkcraftAdapter} from '../apps/server/src/skills/talkcraft.ts';
import {TableVideoAdapter} from '../apps/server/src/skills/table-video.ts';
import {planCapabilities} from '../apps/server/src/skills/capability-planner.ts';
import {presets} from '../apps/server/src/skills/presets.ts';
import {SkillRegistry} from '../apps/server/src/skills/registry.ts';

// A fixture Skill with real files on disk. Every capability must be backed by
// what is actually there, so the fixture controls what exists.
async function fixtureSkill(t,{withCards=true,withEditor=false}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'cap-skill-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const files=['SKILL.md','references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx','assets/motion/process-index.json','assets/motion/production-core/motion-kit.cjs'];
 if(withCards)files.push('references/cards/card-a.md','references/cards/card-b.md');
 if(withEditor)files.push('workbench/scripts/link-project.sh','scripts/workbench_contract_lint.py','workbench/src/App.tsx');
 for(const file of files){await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),file==='assets/motion/process-index.json'?JSON.stringify({processes:[{id:'relay-a',relations:['a','b'],implementation:[{path:'assets/motion/relay-a/process.cjs'}]}]}):`# ${file}`)}
 return root;
}
const tableSpec={id:'table-video',env:'FIXTURE_TABLE',candidates:[],required:['SKILL.md','references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx'],intro:'fixture',
 capabilities:{workflow:[['SKILL.md'],['references/production.md']],visual_design:[['references/style-and-motion.md']],storyboard:[['references/planning.md']],asset_guidance:[['references/planning.md']],motion_recipes:[['assets/motion/process-index.json'],['assets/motion/production-core/motion-kit.cjs']]}
};
const talkSpec={id:'video-talkcraft',env:'FIXTURE_TALK',candidates:[],required:['SKILL.md','references/planning.md'],intro:'fixture',
 capabilities:{workflow:[['SKILL.md']],visual_design:[['references/style-and-motion.md']],storyboard:[['references/planning.md']],asset_guidance:[['references/planning.md']],motion_recipes:[['references/cards']],native_editor:[['workbench/scripts/link-project.sh'],['scripts/workbench_contract_lint.py'],['workbench/src/App.tsx']]}
};

test('Talkcraft 完整预设通过真实能力检查并声明来源版本',async t=>{
 const root=await fixtureSkill(t,{withCards:true,withEditor:true});
 const adapter=new NativeSkillAdapter(talkSpec,{root});
 const report=await planCapabilities({presetId:'talkcraft-complete',skills:{'video-talkcraft':adapter},editors:{'talkcraft-workbench':{id:'talkcraft-workbench',forSkills:['video-talkcraft']}}});
 assert.equal(report.available,true,JSON.stringify(report.checks));
 const ids=report.checks.map(check=>check.id);
 assert.ok(ids.includes('capability:workflow'));
 assert.ok(ids.includes('capability:motion_recipes'));
 assert.ok(ids.includes('capability:visual_design'));
 assert.ok(ids.includes('native-editor'));
 assert.match(report.manifest.version,/^[0-9a-f]{16}$/);
 assert.equal(report.manifest.id,'video-talkcraft');
});
test('所需能力缺失时预设不可用，并指出缺哪个真实文件',async t=>{
 const root=await fixtureSkill(t,{withCards:false});
 const adapter=new NativeSkillAdapter(talkSpec,{root});
 const report=await planCapabilities({presetId:'talkcraft-complete',skills:{'video-talkcraft':adapter}});
 assert.equal(report.available,false);
 const failure=report.checks.find(check=>check.id==='capability:motion_recipes');
 assert.equal(failure.ok,false);
 assert.match(failure.detail,/references\/cards/);
});
test('Table-VideoSOP 预设不依赖 Talkcraft Workbench',async t=>{
 const root=await fixtureSkill(t,{withCards:false});
 const adapter=new NativeSkillAdapter(tableSpec,{root});
 const report=await planCapabilities({presetId:'table-sop-complete',skills:{'table-video':adapter}});
 assert.equal(report.available,true,JSON.stringify(report.checks));
 assert.equal(report.checks.some(check=>check.id==='native-editor'),false);
 assert.equal(presets['table-sop-complete'].nativeEditor,'generic');
});
test('实验预设必须真实检查动效来源与兼容性，不能只靠同时加载两个 Skill',async t=>{
 const root=await fixtureSkill(t,{withCards:false});
 const primary=new NativeSkillAdapter(tableSpec,{root});
 const secondary=new NativeSkillAdapter(talkSpec,{root});
 const missing=await planCapabilities({presetId:'table-sop-talkcraft-motion',skills:{'table-video':primary}});
 assert.equal(missing.available,false);
 assert.ok(missing.checks.some(check=>check.id==='motion-skill-registered'&&!check.ok));
 const report=await planCapabilities({presetId:'table-sop-talkcraft-motion',skills:{'table-video':primary,'video-talkcraft':secondary}});
 assert.equal(report.available,false);
 assert.ok(report.checks.some(check=>check.id==='motion:index'&&!check.ok));
 assert.ok(report.motionSkill);
});
test('Table-VideoSOP 场景检查点使用自己的名称，不写死 Talkcraft 步骤',async t=>{
 const root=await fixtureSkill(t,{withCards:false});
 const table=new TableVideoAdapter({root});
 const manifest=await table.describe();
 const titles=manifest.checkpoints.map(checkpoint=>checkpoint.title).join('、');
 assert.match(titles,/文字镜头剧本|DESIGN|样片|交付/);
 assert.doesNotMatch(titles,/SHOTBOOK|首镜确认/);
});
test('Skill 注册表在内容变化后标记需要重新验证',async t=>{
 const root=await fixtureSkill(t,{withCards:true});
 const adapter=new NativeSkillAdapter(talkSpec,{root});
 const registryRoot=await mkdtemp(path.join(os.tmpdir(),'skill-registry-'));t.after(()=>rm(registryRoot,{recursive:true,force:true}));
 const registry=new SkillRegistry({storeRoot:registryRoot,skills:{'video-talkcraft':adapter}});
 const first=await registry.refresh();
 assert.equal(first['video-talkcraft'].ok,true);
 assert.equal(first['video-talkcraft'].requiresRevalidation,false);
 await writeFile(path.join(root,'references/planning.md'),'# changed');
 const second=await registry.refresh();
 assert.equal(second['video-talkcraft'].changed,true);
 assert.equal(second['video-talkcraft'].requiresRevalidation,true);
 const revalidated=await registry.revalidate('video-talkcraft');
 assert.equal(revalidated.requiresRevalidation,false);
 assert.ok(revalidated.verifiedAt);
});
test('内置预设区分正式与实验，并各自声明所需能力',()=>{
 assert.equal(presets['talkcraft-complete'].experimental,false);
 assert.equal(presets['shotcraft-complete'].skillId,'video-shotcraft');
 assert.equal(presets['shotcraft-complete'].nativeEditor,'preferred');
 assert.equal(presets['table-sop-complete'].experimental,false);
 assert.equal(presets['table-sop-talkcraft-motion'].experimental,true);
 assert.equal(presets['table-sop-talkcraft-motion'].motionSkillId,'video-talkcraft');
 assert.deepEqual(presets['talkcraft-complete'].requires,['workflow','storyboard','motion_recipes','visual_design']);
});

test('Table-VideoSOP 审片与导出阶段不再伪装成 AI 制作阶段',async t=>{
 const root=await fixtureSkill(t,{withCards:false});
 const manifest=await new TableVideoAdapter({root}).describe();
 const production=manifest.phases.filter(phase=>phase.platform==='production');
 assert.ok(production.length>0);
 assert.ok(production.every(phase=>!/审片|交付/.test(phase.title)),'制作阶段标题不应写成审片、返修与交付');
 const review=manifest.phases.filter(phase=>phase.platform==='export');
 assert.equal(review.length,1);
 assert.match(review[0].title,/审片|交付/);
 assert.ok(manifest.phases.some(phase=>/正式动画|总装/.test(phase.title)));
});

test('创建项目接受 Skill 声明的受支持创作模式并拒绝不支持的模式',async t=>{
 const {createProjectInput}=await import('../apps/server/src/routes/create-project.ts');
 const preset={id:'demo',skillId:'demo-skill'};
 const skill={id:'demo-skill',runtime:async()=>({modes:[{id:'template',label:'模板',supported:true},{id:'guided',label:'共同创作',supported:false,note:'尚不支持'}]})};
 const run=(creationMode)=>createProjectInput({input:{preset:'demo',creationMode},uploadsRoot:'/tmp/uploads',presets:{demo:preset},skills:{'demo-skill':skill},breakdown:{}});
 assert.equal((await run('template')).creationMode,'template');
 const guided=await run('guided');
 assert.equal(guided.creationMode,'guided');
 assert.match(guided.creationModeNotice,/共同创作/);
 await assert.rejects(()=>run('unknown'),/未知创作模式/);
});
