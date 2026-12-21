import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertPreset,isMaterialPreset} from '../apps/server/src/skills/presets.ts';
import {flowFor} from '../apps/server/src/workflow/flow.ts';
import {planCapabilities} from '../apps/server/src/skills/capability-planner.ts';
import {materialCreatePrompt} from '../apps/server/src/material/prompt.ts';

test('素材创作预设：平台内置、不需要 Skill、NMT 唯一渲染、两步审批链',()=>{
 const preset=assertPreset('chaipian-remake');
 assert.equal(preset.title,'素材创作');
 assert.equal(preset.skillId,null);
 assert.equal(preset.builtin,true);
 assert.equal(preset.renderTarget,'nmt');
 assert.equal(preset.requiresReference,false);
 assert.equal(preset.nativeEditor,'generic');
 assert.equal(isMaterialPreset('chaipian-remake'),true);
 assert.equal(isMaterialPreset('talkcraft-complete'),false);
 assert.deepEqual(flowFor({preset:'chaipian-remake'}),['plan','production']);
});

test('素材创作不需要任何 Skill：能力检查只看平台工具，任务书不读取外部 Skill',async()=>{
 const report=await planCapabilities({presetId:'chaipian-remake',skills:{}});
 assert.equal(report.available,true,JSON.stringify(report.checks));
 assert.ok(report.checks.every(check=>!check.id.startsWith('capability:')&&check.id!=='skill-registered'));
 assert.ok(report.checks.some(check=>check.id==='builtin'));
 assert.equal(report.manifest,undefined);
 const planPrompt=materialCreatePrompt({id:'j1',stage:'plan',brief:'做一支素材视频',preset:'chaipian-remake',aspect:'16:9',renderTarget:'nmt'},false);
 assert.doesNotMatch(planPrompt,/SKILL\.md/);
 assert.doesNotMatch(planPrompt,/video-talkcraft/);
 assert.doesNotMatch(planPrompt,/material-create/);
 assert.match(planPrompt,/creative-plan\.json/);
 assert.match(planPrompt,/creative-script\.json/);
 assert.match(planPrompt,/studio-artifacts\.json/);
 assert.match(planPrompt,/renderAt/);
 assert.match(planPrompt,/不要.*暂停|不要使用交互协议/);
 assert.match(planPrompt,/不启用运动模糊多采样|只截图一次/);
 const updatePrompt=materialCreatePrompt({id:'j2',stage:'draft-update',brief:'改第二镜',preset:'chaipian-remake',renderTarget:'nmt',feedback:[{stage:'plan',sceneId:'s2',text:'第二镜换个颜色'}]},false);
 assert.match(updatePrompt,/局部|只修改/);
 assert.match(updatePrompt,/第二镜换个颜色/);
 const resumePrompt=materialCreatePrompt({id:'j3',stage:'draft-update',brief:'x'},true);
 assert.match(resumePrompt,/继续当前项目会话/);
});

test('素材创作预设不要求 Talkcraft 动效卡，说明里不再写复刻',()=>{
 const preset=assertPreset('chaipian-remake');
 assert.doesNotMatch(preset.description,/复刻/);
 assert.doesNotMatch(preset.guidance.join('；'),/Talkcraft 自带动效卡/);
 assert.match(preset.guidance.join('；'),/不要中途停下来逐步确认/);
});
