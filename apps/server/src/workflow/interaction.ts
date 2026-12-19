import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {safeFile} from '../artifacts/collector.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {analyzeAssets} from '../assets/analyzer.ts';
import {contextPath,ensureContextDir,contextRel} from './context.ts';
import {compactAgentAsset,normalizeInteractionQuestions} from './agent-view.ts';

// Agent interaction protocol, checkpoint helpers, asset manifest sync and
// artifact index readers.

export function normalizeAgentInteraction(_ctx:any, input:any){
  if(typeof input==='string')return {type:'question',question:input.trim()};
  if(input&&typeof input==='object'&&!Array.isArray(input))return input;
  return null;
}

export function pauseForInteraction(ctx:any, project:any,job:any,input:any,sessionId?:string){
  const raw=ctx.normalizeAgentInteraction(input);
  if(!raw)return false;
  const type=['question','choice','approval','revision_request','clarification'].includes(raw.type)?raw.type:(Array.isArray(raw.questions)&&raw.questions.length?'clarification':'question');
  const providedId=typeof raw.interactionId==='string'?raw.interactionId.trim():'';
  // Multi-round dialogue: a model may reuse an ID or omit it entirely; keep the question visible instead of failing the task.
  const interactionId=providedId&&!ctx.store.getInteraction(providedId)?providedId:randomUUID();
  const batch=normalizeInteractionQuestions({...raw,type});
  const question=String(raw.question||'').trim()||batch.map((q:any)=>q.question).filter(Boolean).join('；');
  if(!question&&!batch.length&&type!=='approval'&&type!=='revision_request')return false;
  const options=(type==='choice'||type==='clarification')?batch.flatMap((q:any)=>q.options||[]):[];
  const now=new Date().toISOString();
  const item={projectId:project.id,taskId:job.id,interactionId,stage:job.stage,type,question:question||'请审核关联产物',options,multiple:Boolean(raw.multiple),...(batch.length?{questions:batch}:{}),...(Array.isArray(raw.artifactRefs)?{artifactRefs:raw.artifactRefs.slice(0,12).map((ref:any)=>String(ref))}:{}),...(raw.source==='platform'?{source:'platform'}:{}),...(raw.platform?{platform:raw.platform}:{}),status:'pending',version:randomUUID(),createdAt:now,updatedAt:now};
  ctx.store.interaction(item);ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,interactionId:item.interactionId,role:'agent',text:item.question,createdAt:now});
  job.status='waiting';job.sessionId=sessionId;job.previousStatus=project.status;ctx.store.job(job);project.status='WAITING_INPUT';ctx.store.save(project);
  return true;
}

export function pauseForPlatformInteraction(ctx:any, project:any,job:any,input:any){
  const now=new Date().toISOString(),interactionId=randomUUID();
  const question=String(input.question||'').trim();assert(question,'平台确认缺少问题');
  const options=input.type==='choice'?(input.options||[]):[];
  if(input.type==='choice')assert(Array.isArray(options)&&options.length>0&&options.every((option:any)=>typeof option?.label==='string'&&typeof option?.value==='string'),'平台交互选项无效');
  const item={projectId:project.id,taskId:job.id,interactionId,stage:job.stage,type:input.type||'question',question,options,artifactRefs:[],multiple:Boolean(input.multiple),source:'platform',...(input.platform?{platform:input.platform}:{}),status:'pending',version:randomUUID(),createdAt:now,updatedAt:now};
  ctx.store.interaction(item);
  ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,interactionId,role:'agent',text:question,createdAt:now});
  job.status='waiting';job.previousStatus=project.status;ctx.store.job(job);
  project.status='WAITING_INPUT';ctx.store.save(project);
}

export async function storyboardFilePath(_ctx:any, cwd:string){
  let relative:any=null;
  try{const index=JSON.parse(await readFile(path.join(cwd,'studio-artifacts.json'),'utf8'));if(typeof index?.storyboard==='string')relative=index.storyboard}catch{}
  if(!relative&&existsSync(path.join(cwd,'storyboard.json')))relative='storyboard.json';
  if(!relative&&existsSync(path.join(cwd,'artifact.json')))relative='artifact.json';
  assert(relative,'未找到 storyboard.json 或产物索引中的 storyboard');
  return safeFile(cwd,relative);
}

export async function readPlanFile(_ctx:any, cwd:string){
  try{return JSON.parse(await readFile(path.join(cwd,'creative-plan.json'),'utf8'))}
  catch{return JSON.parse(await readFile(path.join(cwd,'plan.json'),'utf8'))}
}

export async function refreshAssetManifest(ctx:any, project:any,projectDir:string){
  const manifest=await analyzeAssets(project.assets,{keyframeDir:contextPath(projectDir,'keyframes')});
  await ctx.refreshAssetManifestFile(project,projectDir,manifest);
  return project.assetManifest;
}

export async function refreshAssetManifestFile(_ctx:any, project:any,projectDir:string,manifest=project.assetManifest){
  project.assetManifest=manifest;project.analysis=manifest;
  await ensureContextDir(projectDir);
  await writeFile(contextPath(projectDir,'asset-manifest.json'),JSON.stringify(manifest,null,2));
  return manifest;
}

export async function writeAgentManifest(_ctx:any, cwd:string,manifest:any){
  await ensureContextDir(cwd);
  await mkdir(contextPath(cwd,'keyframes'),{recursive:true});
  const copy={...manifest,agentView:true,assets:[] as any[]};
  for(const asset of manifest.assets){
   const keyframes:string[]=[];
   for(const frame of asset.keyframes||[]){
    const name=path.basename(frame),source=path.resolve(frame),target=contextPath(cwd,path.join('keyframes',name));
    if(source!==target)await cp(source,target).catch(()=>{});keyframes.push(contextRel('keyframes/'+name));
   }
   copy.assets.push(compactAgentAsset(asset,keyframes));
  }
  await ensureContextDir(cwd);
  await writeFile(contextPath(cwd,'asset-manifest.json'),JSON.stringify(copy,null,2));
}

export function openCheckpoint(_ctx:any, project:any,stage:string){
  project.checkpoints||={};
  const report=project.capabilityReport;
  const manifests=[report?.manifest,report?.motionSkill].filter(Boolean) as any[];
  const declared=manifests.flatMap(manifest=>manifest.checkpoints||[]).find((checkpoint:any)=>checkpoint.stage===stage);
  const owner=declared?manifests.find(manifest=>(manifest.checkpoints||[]).includes(declared)):null;
  project.checkpoints[stage]={
   id:stage,
   title:declared?.title||(stage==='plan'?'创作方案审核':stage==='keyframes'?'关键帧与分镜确认':stage==='storyboard'?'分镜与首镜确认':'成片交付审核'),
   description:declared?.description||'由平台记录审批版本，批准前不得进入下一阶段',
   sourceSkill:owner?.id||project.config?.plan?.skill,
   stage,status:'pending',at:new Date().toISOString(),
  };
  return project.checkpoints[stage];
}

export function requireCheckpoint(_ctx:any, project:any,stage:string){
  const checkpoint=project.checkpoints?.[stage];
  assert(checkpoint&&checkpoint.status==='approved',(checkpoint?.title||stage)+' 尚未批准');
  const revision=stage==='delivery'?project.revisions.production:project.revisions[stage];
  assert(revision&&checkpoint.approvedHash===revision.hash,'批准后产物已变化，必须重新审核');
  return revision;
}
