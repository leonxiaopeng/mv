import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {writeRecipeCheckReport} from './fixtures/recipe-report.mjs';
import {writePreviewVideo} from './fixtures/real-preview.mjs';
const plan={schemaVersion:2,understanding:{summary:'素材开场'},style:{direction:'现代'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};

test('素材创作 recipe 全流程：方案→制作自查→成片审核→导出',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-flow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan))}
  else if(task.stage==='production'){
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
   await writeRecipeCheckReport(cwd);
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>{await writePreviewVideo(cwd,a,output,quality)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'素材片',brief:'用素材做片',preset:'chaipian-remake',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 await mkdir(path.join(w.projectDirFor(store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const planJob=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.deepEqual(planJob.recipe.steps.map(s=>s.state),['skipped','skipped','done']);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const prodJob=store.jobs(p.id).find(j=>j.stage==='production');
 for(const id of ['code','self-check','render','review','deliver'])assert.equal(prodJob.recipe.steps.find(s=>s.id===id).state,'done',id);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 w.approve(p.id,'production',x.revisions.production.hash);
 assert.equal(store.next()?.stage,'export');
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'COMPLETED',x.error);
});
