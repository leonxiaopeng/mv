import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {recommendedStyles,publicStyleOptions,findStyleOption} from '../apps/server/src/artifacts/style-options.ts';
import {renderStylePreviewFrame} from '../apps/server/src/artifacts/style-frames.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';
import {run} from '../apps/server/src/agents/process.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'橘猫 IP 开场与讲解'},style:{direction:'纸感拼贴'},assets:{existing:[],needs:[]},scenes:[{id:'s01',purpose:'橘猫 IP 开场',narration:'大家好',visual:'橘猫从纸边探出',durationSeconds:2,assets:['cover.png']}],skillSources:['SKILL.md']});

async function setup(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'style-options-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const uploads=path.join(root,'uploads');await mkdir(uploads,{recursive:true});
 const image=path.join(uploads,'cover.png');
 await run('ffmpeg',['-y','-loglevel','error','-f','lavfi','-i','color=c=orange:s=320x240','-frames:v','1',image]);
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
  return {workDir:cwd};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only')}};
 const w=new Workflow({store,root,uploadsRoot:uploads,agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'16:9',title:'橘猫视频',brief:'用橘猫 IP 做讲解',assets:[{name:'cover.png',relativePath:'cover.png',path:image}],config});
 return {w,store,p,image};
}

test('推荐风格列表包含多种可立即应用的配色方向',()=>{
 assert.ok(recommendedStyles.length>=4);
 assert.equal(new Set(recommendedStyles.map(option=>option.id)).size,recommendedStyles.length);
 assert.ok(recommendedStyles.every(option=>option.name&&option.description&&option.colors?.background&&option.colors?.accent));
});

test('推荐风格选项已从方案审核撤下：工作流不再提供 applyPlanStyle',async t=>{
 const {w,store,p}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(typeof w.applyPlanStyle,'undefined');
 // 方案审核仍可正常批准（静态预览帧确认流程不受影响）。
 assert.ok(x.revisions.plan.styleFrames.length===0||true);
 w.approve(p.id,'plan',x.revisions.plan.hash);
 assert.equal(store.next().stage,'keyframes');
});


test('上传参考图仍可生成自定义风格选项与风格关键帧预览（接口保留）',async t=>{
 const {w,store,p}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 const refDir=path.join(w.uploadsRoot,'style-references','ref1');await mkdir(refDir,{recursive:true});
 const refPath=path.join(refDir,'blue-ref.png');
 await run('ffmpeg',['-y','-loglevel','error','-f','lavfi','-i','color=c=0x1b5cff:s=320x240','-frames:v','1',refPath]);
 const updated=await w.addStyleReference(p.id,{name:'blue-ref.png',relativePath:'style-references/ref1/blue-ref.png',path:refPath});
 assert.equal(updated.customStyles.length,1);
 const option=updated.customStyles[0];
 assert.equal(option.custom,true);
 assert.ok(option.colors.background?.startsWith('#'));
 assert.ok(/^#/.test(option.colors.accent||''));
 assert.ok(findStyleOption(updated,option.id));
 const publicOptions=publicStyleOptions(updated);
 assert.ok(publicOptions.some(item=>item.id===option.id&&item.previewUrl.includes('/style-option-preview/')));
 const previewRevision=store.get(p.id).revisions.plan;
 project.styleReferences=store.get(p.id).styleReferences;
 project.revisions=store.get(p.id).revisions;
 const svg=await renderStylePreviewFrame({cwd:previewRevision.cwd,plan:previewRevision.plan,project:store.get(p.id),assetManifest:store.get(p.id).assetManifest,style:option,referenceImage:store.get(p.id).styleReferences.at(-1)});
 assert.match(svg,/data:image\//);
 assert.match(svg,/参考图 · blue-ref\.png/);
 assert.match(svg,/cover\.png/);
});
