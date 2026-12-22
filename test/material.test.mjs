import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertPreset} from '../apps/server/src/skills/presets.ts';
import {flowFor} from '../apps/server/src/workflow/flow.ts';
import {planCapabilities} from '../apps/server/src/skills/capability-planner.ts';
import {buildCreativePrompt} from '../apps/server/src/workflow/creative-context.ts';

test('素材创作预设：平台内置、不需要 Skill、NMT 唯一渲染、两步审批链',()=>{
 const preset=assertPreset('chaipian-remake');
 assert.equal(preset.title,'素材创作');
 assert.equal(preset.skillId,null);
 assert.equal(preset.builtin,true);
 assert.equal(preset.renderTarget,'nmt');
 assert.equal(preset.requiresReference,false);
 assert.equal(preset.nativeEditor,'generic');
 assert.deepEqual(flowFor({preset:'chaipian-remake'}),['plan','production']);
});

test('素材创作不需要任何 Skill：能力检查只看平台工具，任务书不读取外部 Skill',async()=>{
 const report=await planCapabilities({presetId:'chaipian-remake',skills:{}});
 assert.equal(report.available,true,JSON.stringify(report.checks));
 assert.ok(report.checks.every(check=>!check.id.startsWith('capability:')&&check.id!=='skill-registered'));
 assert.ok(report.checks.some(check=>check.id==='builtin'));
 assert.equal(report.manifest,undefined);
 const ctx={store:{messages:()=>[]}},project={id:'p',brief:'做一支素材视频',preset:'chaipian-remake'},prepared={primarySkill:null,skillIds:[],soundDirs:[],styleContext:null,secondarySkills:[]};
 const build=(task,resumable=false)=>buildCreativePrompt({ctx,project,job:{stage:task.stage},cwd:'/not-a-project',prepared,task,contextFile:'skills_producer/context/task.json',resumable});
 const planPrompt=await build({stage:'plan',intent:'plan',renderTarget:'nmt'});
 assert.doesNotMatch(planPrompt,/SKILL\.md|video-talkcraft|material-create/);
 assert.match(planPrompt,/可审核的创作方案/);assert.match(planPrompt,/window\.renderAt/);
 const generic=await build({stage:'production',intent:'production',renderTarget:null});
 assert.doesNotMatch(generic,/渲染目标为 NMT HTML/);
 const update=await build({stage:'conversation',intent:'revision',sceneId:'s2',feedback:[{sceneId:'s2',text:'第二镜换个颜色'}]});
 assert.match(update,/本次重点镜头：s2/);
 assert.doesNotMatch(update,/第二镜换个颜色/);
 assert.match(await build({stage:'conversation',intent:'revision'},true),/继续当前项目会话/);
});

test('素材创作预设不要求 Talkcraft 动效卡，说明里不再写复刻',()=>{
 const preset=assertPreset('chaipian-remake');
 assert.doesNotMatch(preset.description,/复刻/);
 assert.doesNotMatch(preset.guidance.join('；'),/Talkcraft 自带动效卡/);
 assert.match(preset.guidance.join('；'),/平台产物契约/);
});
