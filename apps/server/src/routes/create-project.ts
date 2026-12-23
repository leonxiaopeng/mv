import path from 'node:path';
import {access,realpath,readFile} from 'node:fs/promises';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {buildReferenceSnapshot} from '../breakdown/reference.ts';
import {findStyle,styleSnapshot} from '../styles/library.ts';
import {skillModes} from '../skills/modes.ts';
import {normalizeAgentEffort} from '../../../../packages/shared/src/contracts.ts';
import {assertUsableWorkspace,scanFolder,assetKindOf} from '../assets/folder.ts';
import {isExternalWorkspace} from '../assets/location.ts';

// POST /api/projects: validates the create-form payload on the server. A project
// created from a folder picked on the user's own disk uses that folder as its
// workspace: the server scans it and records material in place (nothing is
// uploaded or copied). Legacy projects may still pass assets that arrived
// through the workbench upload route. Reference breakdowns are frozen from a
// server-side record (never trusted from the client), and external style
// libraries are snapshotted from the local library.

export async function createProjectInput({input,uploadsRoot,presets,skills,breakdown,store=null}:{input:any;uploadsRoot:string;presets:Record<string,any>;skills:Record<string,any>;breakdown:any;store?:any}){
 const {fileHash}=await import('../artifacts/collector.ts');
 const sourceDir=input.sourceDir?String(input.sourceDir).trim():'';
 if(sourceDir){
  if((input.assets||[]).length)throw new Error('使用本地工作目录时不需要上传素材');
  await access(assertUsableWorkspace(sourceDir));
  const scan=await scanFolder(sourceDir);
  const folder=scan.path;
  if(store)for(const project of store.list()){
   if(project.deleted)continue;
   if(!isExternalWorkspace(project))continue;
   const existing=await realpath(String(project.workspace.path)).catch(()=>path.resolve(String(project.workspace.path)));
   if(existing===folder)throw new Error('该文件夹已经是另一个项目的工作目录：'+folder);
  }
  // A folder that already carries another project's ownership marker is not
  // free, even if the controller database no longer knows that project.
  const marker=await readFile(path.join(folder,'.studio','workspace.json'),'utf8').catch(()=>null);
  if(marker){const owner=JSON.parse(marker);if(owner?.projectId&&owner.external)throw new Error('该文件夹已有工作台项目记录，请选择其他文件夹或先在工作台删除原项目：'+folder)}
  input.sourceFolder=scan.name;
  const list=Object.entries(scan.byKind).flatMap(([,files])=>files).sort() as string[];
  input.assets=await Promise.all(list.map(async relative=>{
   const name=path.basename(relative);
   const file=path.join(folder,...relative.split('/'));
   // Record the content digest so a later job can prove the material was not
   // rewritten through the workspace link.
   const sha256=await fileHash(file).catch(()=>null);
   return {name,relativePath:relative,path:file,kind:assetKindOf(relative),sourceFolder:scan.name,...(sha256?{sha256}:{})};
  }));
  input.workspace={folder:scan.name,path:folder,external:true};
 }
 const assertFile=(item:any,message:string)=>{
  if(typeof item?.name!=='string'||path.basename(item.name)!==item.name||typeof item?.path!=='string'||!item.path.startsWith(uploadsRoot+path.sep))throw new Error(message);
 };
 const seen=new Set();
 for(const asset of input.assets||[]){
  const relativePath=relativeAssetPath(asset);
  if(seen.has(relativePath))throw new Error('重复素材路径：'+relativePath);
  seen.add(relativePath);
  if(!sourceDir)assertFile(asset,'素材必须通过工作台上传');
  await access(asset.path);
 }
 for(const reference of input.references||[]){
  relativeAssetPath(reference);
  if(!sourceDir)assertFile(reference,'参考图片必须通过工作台上传');
  else if(typeof reference?.path!=='string'||!(reference.path.startsWith(path.resolve(String(input.workspace?.path||''))+path.sep)||reference.path.startsWith(uploadsRoot+path.sep)))throw new Error('参考图片必须来自项目工作目录或工作台上传');
  await access(reference.path);
  const sha256=await fileHash(reference.path).catch(()=>null);
  if(sha256)reference.sha256=sha256;
 }
 if(input.referenceBreakdownId&&input.referenceVideoId)throw new Error('参考视频与已有拆片只能选择一个');
 if(input.referenceBreakdownId){
  const record=await breakdown.read(String(input.referenceBreakdownId));
  const snapshot=buildReferenceSnapshot(record);
  input.referenceBreakdown={...snapshot,snapshotHash:hash(snapshot)};
 }else if(input.referenceBreakdown){
  throw new Error('拆片参考必须通过拆片记录 ID 选择');
 }
 // 素材创作：参考视频可在创建页直接上传（后台是一条拆片上传记录，只做确定性预处理，
 // 不要求先完成拆片/镜头表）。来源在创建时冻结进项目。
 if(input.referenceVideoId){
  const record=await breakdown.read(String(input.referenceVideoId));
  if(!record?.videoFile)throw new Error('参考视频尚未上传完成');
  input.referenceSource={id:String(record.id||input.referenceVideoId),title:String(record.title||'参考视频'),videoFile:record.videoFile,subtitleFile:record.subtitleFile||null,videoInfo:record.videoInfo||null};
 }else if(input.referenceSource){
  throw new Error('参考视频必须通过上传记录选择');
 }
 if(input.template?.styleLibrary&&input.template?.style){
  const entry=await findStyle(String(input.template.styleLibrary),String(input.template.style.id||''));
  if(!entry)throw new Error('所选风格不存在于本机风格库：'+input.template.styleLibrary+'/'+String(input.template.style.id||''));
  input.template={...input.template,style:styleSnapshot(entry)};
 }
 if(input.config?.creation&&'effort' in input.config.creation)input.config.creation.effort=normalizeAgentEffort(input.config.creation.effort);
 const selectedSkills=input.config?.creation?.skillIds??input.skillIds;
 if(selectedSkills!==undefined&&(!Array.isArray(selectedSkills)||selectedSkills.some((id:any)=>typeof id!=='string'||!id.trim())))throw new Error('Skill ID 无效');
 const renderTarget=input.config?.creation?.renderTarget??input.template?.renderTarget;
 if(renderTarget&&!['native','nmt','comp','timeline'].includes(renderTarget))throw new Error('未知渲染目标');
 const refs=input.creativeReferences;
 if(refs!==undefined){
  if(!refs||typeof refs!=='object'||Array.isArray(refs))throw new Error('创作案例配置无效');
  const list=(value:any,limit:number)=>{if(value===undefined)return [];if(!Array.isArray(value)||value.some(item=>typeof item!=='string'))throw new Error('创作案例与偏好必须为字符串列表');return [...new Set<string>(value.map(item=>item.trim().slice(0,limit)).filter(Boolean))].slice(0,30)};
  input.creativeReferences={caseIds:list(refs.caseIds,100),preferences:list(refs.preferences,300)};
  if(input.creativeReferences.caseIds.some((id:string)=>!/^[\w-]+$/.test(id)))throw new Error('案例 ID 无效');
 }
 if(input.creationMode){
  const presetId=input.preset||input.config?.preset;
  const preset=presetId&&presetId!=='custom'?presets[presetId]:null;
  const primary=Array.isArray(selectedSkills)?selectedSkills[0]||'':preset?.skillId||'';
  const modes=await skillModes(skills,primary);
  if(modes.length){
   const chosen=modes.find((mode:any)=>mode.id===input.creationMode);
   if(!chosen)throw new Error('未知创作模式：'+input.creationMode);
   // A mode the Skill declares but the platform can't model yet still runs:
   // the user picked it and the Skill owns the workflow; record a notice.
   if(!chosen.supported)input.creationModeNotice=`所选创作模式「${chosen.label}」的平台节点映射暂不完整，由 Skill 自己处理流程：${chosen.note||''}`;
  }
 }
 return input;
}
