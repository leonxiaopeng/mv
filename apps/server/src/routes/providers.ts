import path from 'node:path';
import {assert} from '../../../../packages/shared/src/contracts.ts';

// Asset-provider API: search, validate, acquire. Every acquisition goes through
// the provider's own validation (license, URL policy) before the file lands in
// the project, and the analyzer runs before the asset is linked to a need.
export async function providerRoutes({req,res,url,parts,store,workflow,json,body,providers,uploadsRoot}:any){
 if(parts[0]!=='api'||parts[1]!=='providers')return false;
 if(req.method==='GET'){
  if(parts.length===2){json(res,200,await providers.describe());return true}
  if(parts.length===3){const provider=providers.get(parts[2]);assert(provider,'未知素材来源：'+parts[2]);json(res,200,{id:provider.id,title:provider.title,description:provider.description,capabilities:provider.capabilities,...await provider.available()});return true}
  return false;
 }
 if(req.method!=='POST')return false;
 const id=parts[2],operation=parts[3];
 const input=JSON.parse((await body(req,operation==='upload'?200*1024*1024:2*1024*1024)).toString()||'{}');
 if(!id)throw new Error('缺少素材来源');
 if(operation==='search'){
  const candidates=await providers.search({provider:id,q:input.q,kind:input.kind,scene:input.scene,needId:input.needId,limit:input.limit,projectId:input.projectId});
  json(res,200,candidates);return true;
 }
 if(operation==='validate'){
  const provider=providers.get(id);assert(provider,'未知素材来源：'+id);
  json(res,200,await provider.validate(input.candidate));return true;
 }
 if(operation==='preview'){
  const provider=providers.get(id);assert(provider,'未知素材来源：'+id);
  json(res,200,await provider.preview(input.candidate,{projectId:input.projectId}));return true;
 }
 if(operation==='acquire'){
  const projectId=input.projectId;assert(projectId,'缺少项目 ID');
  const project=store.get(projectId);
  assert(!store.jobs(projectId).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再补充素材');
  assert(['PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','FAILED','REVISION_REQUIRED','CREATED'].includes(project.status),'当前状态不能添加素材；请先完成审核或进入返修');
  if(project.status!=='CREATED'&&project.status!=='FAILED')assert(project.assetManifest,'素材清单尚未生成，请先执行分析');
  const candidate=input.candidate;
  assert(candidate&&candidate.provider===id,'候选素材来源不一致');
  const needId=input.needId||candidate.metadata?.needId;
  const record=await providers.acquire({provider:id,candidate,projectId,project,needId,uploadsRoot});
  // Link the analyzed record into the project; the manifest is the single
  // source of truth for "what material this project actually has".
  if(project.assetManifest){
   if(project.assetManifest.assets.some((asset:any)=>asset.relativePath===record.relativePath))throw new Error('该素材已在项目素材清单中：'+record.relativePath);
   project.assetManifest={...project.assetManifest,assets:[...project.assetManifest.assets,record]};
  }
  project.assets.push({name:record.relativePath.split('/').at(-1),relativePath:record.relativePath,path:record.path,origin:'provider',needId,addedAt:new Date().toISOString()});
  if(needId){
   project.assetNeeds=(project.assetNeeds||[]).map((need:any)=>need.id===needId?{...need,status:record.analysisStatus==='unreadable'?'unavailable':'existing',matchedAssetId:record.id,acquiredAssetId:record.id,gap:record.analysisError||undefined}:need);
   if(project.revisions.plan)project.revisions.plan={...project.revisions.plan,plan:{...project.revisions.plan.plan,assets:{...project.revisions.plan.plan.assets,needs:project.assetNeeds}}};
  }
  project.assetsDirty=false;
  const projectDir=typeof workflow.projectDirFor==='function'?workflow.projectDirFor(project):path.join(workflow.root,projectId);
  await workflow.refreshAssetManifestFile(project,projectDir);
  store.save(project);
  if(typeof workflow.syncWorkspace==='function')await workflow.syncWorkspace(projectDir,project,()=>{});
  if(project.revisions.plan)workflow.replan(projectId,`新增素材 ${record.relativePath}，请重新核对素材分析、镜头需求与制作方案`);
  json(res,200,{asset:record,project:{assetNeeds:project.assetNeeds,checkpoint:project.checkpoints?.plan||null}});return true;
 }
 throw new Error('未知素材来源操作：'+String(operation));
}
