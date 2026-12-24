import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {RECIPE_ID,recipeApplies,recipeMarkerFor,recipeStepsForStage,initRecipeJob,advanceRecipeStep,finishRecipeJob,failRecipeJob,planOutputFresh,planBaselineDigest,buildRecipeBrief,hasUserProvidedScript} from '../apps/server/src/workflow/recipe.ts';
const ids=job=>job.recipe.steps.map(s=>`${s.id}:${s.state}`);

test('适用判定与冻结标记',()=>{
 assert.equal(recipeApplies({preset:'custom',recipe:RECIPE_ID,config:{creation:{skillIds:[]}}}),false,'自由创作已并入素材创作，custom 不再走内置 recipe');
 assert.equal(recipeApplies({preset:'chaipian-remake',recipe:RECIPE_ID}),true);
 assert.equal(recipeApplies({preset:'custom',config:{creation:{skillIds:[]}}}),false,'未冻结的项目不生效');
 assert.equal(recipeApplies({preset:'custom',recipe:RECIPE_ID,config:{creation:{skillIds:['video-talkcraft']}}}),false);
 assert.equal(recipeApplies({preset:'chaipian-remake',recipe:RECIPE_ID,config:{creation:{skillIds:['video-talkcraft']}}}),false);
 assert.equal(recipeApplies({preset:'talkcraft-complete',recipe:RECIPE_ID}),false);
 assert.equal(recipeMarkerFor({presetId:'custom',hasCreationConfig:true,skillIds:[]}),null);
 assert.equal(recipeMarkerFor({presetId:'custom',hasCreationConfig:true,skillIds:['video-talkcraft']}),null);
 assert.equal(recipeMarkerFor({presetId:'custom',hasCreationConfig:false,skillIds:[]}),null);
 assert.equal(recipeMarkerFor({presetId:'chaipian-remake',hasCreationConfig:false,skillIds:[]}),RECIPE_ID);
 assert.equal(recipeMarkerFor({presetId:'chaipian-remake',hasCreationConfig:false,skillIds:['onetake']}),null);
});

test('各阶段节点集',()=>{
 assert.deepEqual(recipeStepsForStage('plan').map(s=>s.id),['read-style','read-input','plan']);
 assert.deepEqual(recipeStepsForStage('keyframes').map(s=>s.id),['read-input','keyframes']);
 assert.deepEqual(recipeStepsForStage('production').map(s=>s.id),['read-style','read-input','code','self-check','render','review','deliver']);
 assert.deepEqual(recipeStepsForStage('review-repair').map(s=>s.id),['code','self-check','render','review','deliver']);
 assert.deepEqual(recipeStepsForStage('conversation').map(s=>s.id),[]);
 assert.equal(recipeStepsForStage('production').find(s=>s.id==='read-style').strength,'soft');
 assert.equal(recipeStepsForStage('production').find(s=>s.id==='self-check').strength,'hard');
});

test('节点只向前推进，不倒退，不编造完成时间',()=>{
 const job={};initRecipeJob(job,'plan');
 advanceRecipeStep(job,'read-input','done','t1','看过素材');
 assert.deepEqual(ids(job),['read-style:skipped','read-input:done','plan:waiting']);
 advanceRecipeStep(job,'plan','running','t2','写方案');
 advanceRecipeStep(job,'plan','done','t3','完成','creative-plan.json');
 assert.equal(job.recipe.steps[0].endedAt,undefined,'skipped 不写完成时间');
 advanceRecipeStep(job,'read-input','running','t4','回头补看');
 assert.deepEqual(ids(job),['read-style:skipped','read-input:done','plan:done'],'已完成不回退');
 assert.equal(job.recipe.steps[1].detail,'回头补看');
 finishRecipeJob(job,'t5');
 assert.equal(job.recipe.steps[1].state,'done');
 initRecipeJob(job,'production');advanceRecipeStep(job,'code','running','t6','写工程');
 failRecipeJob(job,'模型超时','t7');
 assert.equal(job.recipe.steps.find(s=>s.id==='code').state,'failed');
 assert.equal(job.recipe.steps.find(s=>s.id==='deliver').state,'skipped');
});

test('方案新鲜度：本 job 改写或显式批准才算产出，plan/script 二选一',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-plan-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 assert.deepEqual(await planOutputFresh({cwd,baseline:undefined,explicitApproval:false,scriptFirst:false}),{ok:false,reason:'missing'});
 const plan={schemaVersion:2,understanding:{summary:'x'},style:{direction:''},assets:{existing:[],needs:[]},scenes:[],skillSources:[]};
 await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
 let r=await planOutputFresh({cwd,baseline:undefined,explicitApproval:false,scriptFirst:false});
 assert.equal(r.ok,true);assert.equal(r.file,'creative-plan.json');
 const baseline=await planBaselineDigest(cwd);
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:false})).ok,false,'未改写且无显式批准不算');
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:true,scriptFirst:false})).ok,true,'显式批准可复用既有文件');
 await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify({...plan,understanding:{summary:'y'}}));
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:false})).ok,true,'文件改写过算产出');
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:true})).ok,true,'脚本先行也接受通过校验的 creative-plan.json');
 const cwd2=await mkdtemp(path.join(os.tmpdir(),'recipe-script-'));t.after(()=>rm(cwd2,{recursive:true,force:true}));
 await writeFile(path.join(cwd2,'creative-script.json'),JSON.stringify({source:'用户要求',format:'script',paragraphs:[]}));
 assert.equal((await planOutputFresh({cwd:cwd2,baseline:undefined,explicitApproval:false,scriptFirst:true})).ok,false,'空脚本不算方案');
 await writeFile(path.join(cwd2,'creative-script.json'),JSON.stringify({source:'用户要求',format:'script',paragraphs:[{id:'p1',narration:'你好',startSeconds:0,endSeconds:1}]}));
 assert.equal((await planOutputFresh({cwd:cwd2,baseline:undefined,explicitApproval:false,scriptFirst:true})).ok,true);
 await writeFile(path.join(cwd2,'creative-script.json'),'[]');
 assert.equal((await planOutputFresh({cwd:cwd2,baseline:undefined,explicitApproval:false,scriptFirst:true})).ok,false,'未通过脚本校验不算');
});

test('BRIEF 列出任务、画幅、风格、素材、口播事实与工具',()=>{
 const text=buildRecipeBrief({title:'产品发布',brief:'做一个 30 秒开场，讲三件事',aspect:'9:16',preset:'chaipian-remake',assets:[{relativePath:'video-001/a.mp4'}],assetManifest:{assets:[{relativePath:'video-001/a.mp4',kind:'video',duration:3.2,width:1920,height:1080,fps:30,hasAudio:true}]},template:{style:{name:'Paper',nameCn:'纸质'}},script:{paragraphs:[{narration:'原话',startSeconds:0.5,endSeconds:2}]}},{skillManifest:[],motionLibrary:{cards:[{id:'kinetic-title'}]},styleContext:{dir:'skills_producer/context/style'}});
 for(const piece of ['产品发布','做一个 30 秒开场','9:16','1080×1920','video-001/a.mp4','3.2','1920×1080','纸质','skills_producer/context/style','不复制','已有口播','原话','studio.mjs','check-report.json','creative-plan.json','script.paragraphs','导演脚本','不要写临时 Puppeteer','check-report.json','kinetic-title'])assert.match(text,new RegExp(piece.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),`缺少：${piece}`);
 assert.match(text,/按内容定|时长/);
});

test('识别用户已上传脚本/字幕：BRIEF 要求沿用原文、先讨论是否修改',()=>{
 const project={title:'已有脚本',brief:'按脚本做片',aspect:'16:9',preset:'chaipian-remake',assets:[],assetManifest:{assets:[{relativePath:'video-001/导演脚本.md',kind:'document'},{relativePath:'video-001/口播.srt',kind:'subtitle'}]}};
 assert.equal(hasUserProvidedScript(project),true);
 assert.equal(hasUserProvidedScript({assetManifest:{assets:[{relativePath:'video-001/a.mp4',kind:'video'}]}}),false);
 const text=buildRecipeBrief(project,{skillManifest:[],motionLibrary:{cards:[]}});
 for(const piece of ['用户已提供的脚本','导演脚本.md','口播.srt','不要重写','问用户是否需要修改'])assert.match(text,new RegExp(piece));
});
