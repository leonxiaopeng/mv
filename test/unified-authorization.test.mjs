import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {flowFor,flowForNewProject} from '../apps/server/src/workflow/flow.ts';
import {effectiveCreationConfig} from '../apps/server/src/workflow/creative-context.ts';
async function setup(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-auth-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const workflow=new Workflow({store,root,agents:{a:{id:'a'}},skills:{},artifacts:{a:{}}});
 const project=workflow.create({title:'auth',brief:'auth',config:{creation:{agent:'a',artifact:'a',skillIds:[]}}});
 return {store,workflow,project};
}
test('新项目不能借旧 preset 及任意 flow 绕开方案或交付审批',()=>{
 assert.throws(()=>flowForNewProject({explicitFlow:['production']}),/审批/);
 assert.deepEqual(flowForNewProject({config:{creation:{skillIds:['video-talkcraft']}}}),['plan','storyboard','production']);
 assert.deepEqual(flowFor({preset:'table-sop-complete',checkpoints:{plan:{},keyframes:{},storyboard:{}}}),['plan','keyframes','storyboard','production']);
});
test('历史阶段设置优先且不误用正式制作模型',()=>{
 assert.equal(effectiveCreationConfig({config:{plan:{agent:'p',model:'p'},production:{agent:'v',model:'v'}}},'plan').agent,'p');
});
test('明确同一 revision 的原生确认只经单次平台审批，答案回传下一授权',async t=>{
 const {store,workflow,project}=await setup(t);
 const p=store.get(project.id);p.revisions.plan={hash:'plan-hash',jobId:'job',plan:{assets:{needs:[]}}};p.checkpoints.plan={id:'plan',status:'pending'};p.status='PLAN_REVIEW';store.save(p);
 const j=store.job({id:'job',project:p.id,stage:'plan',status:'running'});
 workflow.pauseForInteraction(p,j,{type:'approval',question:'确认完整方案',approvalScope:'plan',artifactRefs:['creative-plan.json']},'session',{checkpointId:'plan',expectedHash:'plan-hash'});
 const waiting=store.get(p.id);const interaction=store.interactions(p.id)[0];
 assert.equal(waiting.checkpoints.plan.interactionId,interaction.interactionId);
 assert.equal(waiting.checkpoints.plan.expectedHash,'plan-hash');
 assert.throws(()=>workflow.answerInteraction(p.id,interaction.interactionId,interaction.version,'approve'),/平台审批/);
 workflow.approve(p.id,'plan','plan-hash');
 assert.equal(store.getInteraction(interaction.interactionId).answer,'approve');
 assert.equal(store.next().interactionAnswer.answer,'approve');
 assert.equal(store.next().sessionId,'session');
});
test('明确取消不得在启动时复活已取消任务',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-recover-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let store=new Store(root);
 store.save({id:'p',status:'FAILED',revisions:{},checkpoints:{}});
 store.job({id:'j',project:'p',stage:'plan',status:'running',cancelRequested:true});
 store.db.close();store=new Store(root);t.after(()=>store.db.close());
 assert.equal(store.jobs('p')[0].status,'cancelled');assert.equal(store.next(),undefined);
});
test('新项目校验真正配置的 Agent 而非默认 Agent',async t=>{
 const {workflow}=await setup(t);
 assert.throws(()=>workflow.create({title:'x',brief:'x',config:{creation:{agent:'does-not-exist',artifact:'a',skillIds:[]}}}),/未知执行器/);
});

test('同 job 已验证的网页若冻结源与待审核 manifest 不一致，显式仅预览交付也不得通过',async t=>{
 const {store,workflow,project}=await setup(t);
 const {sourceDigestOf,previewDigestOf,revisionHashV2}=await import('../apps/server/src/workflow/revision-hash.ts');
 const p=store.get(project.id),jobId='html-job';
 const manifest={engine:'html',htmlEntry:'index.html',artifacts:[{path:'index.html',type:'source',sha256:'current-source'}]};
 const preview={kind:'html',source:'index.html',verified:true,snapshotJobId:jobId,contentHash:'old-player',snapshotDigest:'frozen-snapshot',inputFiles:[{path:'index.html',sha256:'previous-source'}]};
 p.revisions.plan={hash:'approved-plan'};p.checkpoints.plan={status:'approved',approvedHash:'approved-plan'};
 p.revisions.keyframes={hash:'approved-frames'};p.checkpoints.keyframes={status:'approved',approvedHash:'approved-frames'};
 const register=(live)=>{const hashInput={sourceDigest:sourceDigestOf(manifest),previewDigest:previewDigestOf(live)};const revision={jobId,hashVersion:2,hashInput,hash:revisionHashV2(hashInput),sourceDigest:hashInput.sourceDigest,previewDigest:hashInput.previewDigest,artifactManifest:manifest,exportable:false,previewOnly:true,reviewVerified:true,livePreview:live};p.revisions.production=revision;p.checkpoints.delivery={id:'delivery',status:'pending'};p.status='DELIVERY_REVIEW';store.save(p);store.job({id:jobId,project:p.id,stage:'production',status:'completed',livePreview:live});return revision.hash};
 const mismatch=register(preview);
 assert.throws(()=>workflow.approve(p.id,'production',mismatch,{confirmPreviewOnly:true}),/指纹|核验|同源/);
 assert.equal(store.get(p.id).checkpoints.delivery.status,'pending');
 assert.equal(store.next(),undefined);
 const valid=register({...preview,inputFiles:[{path:'index.html',sha256:'current-source'}],contentHash:'current-player'});
 workflow.approve(p.id,'production',valid,{confirmPreviewOnly:true});
 assert.equal(store.get(p.id).status,'COMPLETED');
 assert.equal(store.next(),undefined);
});
