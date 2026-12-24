import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {writeRecipeCheckReport} from './fixtures/recipe-report.mjs';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {hash} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'我的素材开场'},style:{direction:'亮色现代'},assets:{existing:[],needs:[]},scenes:[
 {id:'s1',purpose:'开场',narration:'第一句文案',visual:'大标题推入',durationSeconds:1},
 {id:'s2',purpose:'展开',narration:'第二句文案',visual:'图片放大',durationSeconds:1},
],skillSources:[]});
const script=()=>({source:'用户文字需求',format:'script',paragraphs:[
 {id:'p1',narration:'第一句文案',startSeconds:0,endSeconds:1,sceneId:'s1',visualIntent:'大标题推入'},
 {id:'p2',narration:'第二句文案',startSeconds:1,endSeconds:2,sceneId:'s2',visualIntent:'图片放大'},
]});
const storyboard=()=>({schemaVersion:1,fps:12,width:320,height:180,scenes:[
 {id:'s1',startFrame:0,durationFrames:12,narration:'第一句文案',design:'大标题推入',assets:[]},
 {id:'s2',startFrame:12,durationFrames:12,narration:'第二句文案',design:'图片放大',assets:[]},
]});
const html=(color='#3388ff')=>`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:320px;height:180px;background:#111}#box{position:absolute;width:40px;height:40px;background:${color}}</style><div id="box"></div><script>window.ready=Promise.resolve(true);window.CUES=[];window.renderAt=t=>{document.querySelector('#box').style.left=(20+Math.round(t*12)*8)+'px'};window.renderAt(0)</script>`;
const nmt=()=>({entry:'s1.html',scenes:{s1:{entry:'s1.html'},s2:{entry:'s2.html'}},audioTracks:[]});

async function setup(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-material-update-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const calls=[];const renderCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  calls.push({task,cwd,prompt});
  if(task.stage==='plan'&&task.intent!=='revision'){
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(script()));
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
   await writeFile(path.join(cwd,'s1.html'),html());await writeFile(path.join(cwd,'s2.html'),html('#ff8833'));
   await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:nmt()}));
   await writeFile(path.join(cwd,'draft-issues.json'),JSON.stringify({issues:[]}));
   await writeRecipeCheckReport(cwd);
  }else if(task.stage==='production'){
   await writeRecipeCheckReport(cwd);
  }else if(task.intent==='revision'||task.intent==='conversation'){
   const target=(task.scriptParagraph?.sceneId||task.feedback?.[0]?.sceneId||(task.conversation?.at(-1)?.text?.includes('第二镜')?'s2':'s1'));
   if(target==='s1')await writeFile(path.join(cwd,'s1.html'),html('#22aa55'));
   else await writeFile(path.join(cwd,'s2.html'),html('#aa2255'));
   const instruction=task.feedback?.[0]?.text||task.scriptParagraph?.instruction||task.conversation?.at(-1)?.text||'';
   if(instruction.includes('冷色调')){const doc=JSON.parse(await readFile(path.join(cwd,'creative-plan.json'),'utf8'));doc.style.direction='冷色调';await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(doc))}
   if(instruction)await writeFile(path.join(cwd,'draft-issues.json'),JSON.stringify({issues:[{kind:'script',sceneId:target,message:'已按反馈修改 '+target,source:'agent'}]}));
   await writeRecipeCheckReport(cwd);
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality,options={})=>{
   renderCalls.push({quality,partial:options.partial,forceSingleSample:options.forceSingleSample,scenes:a.scenes.map(s=>s.id)});
   await writePreviewVideo(cwd,a,output,quality);
   return {captures:0,reusedScenes:a.scenes.map(s=>s.id),renderedScenes:[]};
  }};
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,defaults:{storyboard:{agent:'replacement',artifact:'indexed'}}});
 const p=w.create({aspect:'16:9',title:'素材创作',brief:'用我的图片做一支视频',preset:'chaipian-remake'});
 return {w,store,p,calls,renderCalls,dir};
}
async function toPlanReview(w,p){w.start(p.id);await w.tick();await w.tick();const x=storeGet(w,p);assert.equal(x.status,'PLAN_REVIEW',x.error);return x}
function storeGet(w,p){return w.store.get(p.id)}
const sceneChanges=(before,after)=>[...new Set([...Object.keys(before.revisions.plan.draft.sceneSnapshots),...Object.keys(after.revisions.plan.draft.sceneSnapshots)])].filter(id=>before.revisions.plan.draft.sceneSnapshots[id]!==after.revisions.plan.draft.sceneSnapshots[id]);

test('方案阶段脚本段落修改：统一执行只改受影响镜头，实时候选回到方案审核',async t=>{
 const {w,store,p,calls,renderCalls}=await setup(t);
 const before=await toPlanReview(w,p);
 assert.ok(before.revisions.plan.artifact);
 assert.equal(calls.length,1);
 w.postScriptParagraph(p.id,{index:0,paragraphId:'p1',sceneId:'s1',instruction:'第一镜换个绿色'});
 const queued=store.next();
 assert.ok(['conversation','plan-update','draft-update'].includes(queued.stage));
 assert.equal(queued.scriptParagraph.sceneId,'s1');
 await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const updateCall=calls.find(call=>['revision','conversation'].includes(call.task.intent));
 assert.ok(updateCall,'统一创作 Agent 未执行');
 assert.equal(updateCall.task.scriptParagraph.sceneId,'s1');
 assert.match(updateCall.task.targetInstruction,/第一镜换个绿色/);
 assert.match(updateCall.prompt,/单段修改任务/);
 assert.equal(renderCalls.length,0,'探索性网页候选不需要生成 MP4');
 assert.deepEqual(sceneChanges(before,x),['s1']);
 assert.ok(x.revisions.plan.artifact);
 // 问题清单刷新为 Agent 新写的内容
 assert.ok(x.revisions.plan.draft.issues.some(issue=>issue.message==='已按反馈修改 s1'));
 // 反馈被标记为已应用
 assert.ok(store.messages(p.id).some(message=>message.role==='user'&&message.status==='delivered'&&message.text==='第一镜换个绿色'));
});

test('审核意见与已批准后的方案修改：统一执行保留未修改镜头并作废审批',async t=>{
 const {w,store,p,calls}=await setup(t);
 let x=await toPlanReview(w,p);
 const before=structuredClone(x);
 // 批准方案：模拟已有批准记录且下游未占用队列（真实流程批准后会立刻排队正式渲染）
 x.checkpoints.plan={...x.checkpoints.plan,status:'approved',approvedHash:x.revisions.plan.hash};
 x.approvals=[{stage:'plan',hash:x.revisions.plan.hash}];
 x.status='PRODUCTION';store.save(x);
 // 已批准后提交修改：局部更新并让方案批准失效
 const job=w.submitDraftFeedback(p.id,{text:'第二镜换成紫色，同时改变整体方向为冷色调',sceneId:'s2'});
 assert.equal(job.intent,'revision');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(x.checkpoints.plan.status,'pending');
 assert.equal(x.approvals.some(entry=>entry.stage==='plan'&&entry.hash===x.revisions.plan.hash),false);
 assert.deepEqual(sceneChanges(before,x),['s2']);
 const updateCall=calls.find(call=>['revision','conversation'].includes(call.task.intent));
 assert.match(updateCall.task.feedback[0].text,/第二镜换成紫色/);
 assert.equal(x.revisions.plan.plan.style.direction,'冷色调');
 assert.ok(x.feedback.find(item=>item.text.includes('冷色调'))?.appliedAt);
 // revise 在方案审稿阶段也路由到 draft-update，而不是整片重跑
 w.revise(p.id,'plan','整体语气更活泼');
 assert.equal(store.next().intent,'revision');
 await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW',store.get(p.id).error);
 // replan 仍是整片重新规划
 const replanJob=w.replan(p.id,'全部重做');
 assert.equal(replanJob.stage,'plan');
});

test('创作对话消息与脚本直接编辑：统一执行器尊重用户反馈和脚本改变',async t=>{
 const {w,store,p,calls}=await setup(t);
 await toPlanReview(w,p);
 w.postMessage(p.id,'第二镜换颜色');
 assert.ok(['conversation','draft-update'].includes(store.next().stage));
 await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW',store.get(p.id).error);
 const edited=script();edited.paragraphs[0].visualIntent='绿色大标题';
 await w.editScript(p.id,edited);
 const job=store.next();
 assert.equal(job?.intent,'revision');
 assert.equal(job?.feedbackItem?.scriptEdited,true);
 await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW',store.get(p.id).error);
 assert.equal(calls.filter(call=>['revision','conversation'].includes(call.task.intent)).length,2);
 assert.equal(store.get(p.id).script.paragraphs[0].visualIntent,'绿色大标题');
});

test('已批准方向内的局部视觉修改不作废未变更的方案决定',async t=>{
 const {w,store,p}=await setup(t);
 let x=await toPlanReview(w,p);const old=structuredClone(x);
 x.checkpoints.plan={...x.checkpoints.plan,status:'approved',approvedHash:x.revisions.plan.hash};
 x.approvals=[{stage:'plan',hash:x.revisions.plan.hash}];x.status='PRODUCTION';store.save(x);
 w.submitDraftFeedback(p.id,{text:'第二镜仅换成紫色',sceneId:'s2'});
 await w.tick();x=store.get(p.id);
 assert.equal(x.checkpoints.plan.status,'approved',x.error);
 assert.equal(x.revisions.plan.hash,old.revisions.plan.hash);
 assert.deepEqual(sceneChanges(old,x),['s2']);
 assert.ok(x.approvals.some(item=>item.stage==='plan'&&item.hash===old.revisions.plan.hash));
});
