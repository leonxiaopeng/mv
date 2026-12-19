import path from 'node:path';
import {access} from 'node:fs/promises';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {buildReferenceSnapshot} from '../breakdown/reference.ts';
import {findStyle,styleSnapshot} from '../styles/library.ts';
import {skillModes} from '../skills/modes.ts';

// POST /api/projects: validates the create-form payload on the server. Material
// must have arrived through the workbench upload route, reference breakdowns
// are frozen from a server-side record (never trusted from the client), and
// external style libraries are snapshotted from the local library.

export async function createProjectInput({input,uploadsRoot,presets,skills,breakdown}:{input:any;uploadsRoot:string;presets:Record<string,any>;skills:Record<string,any>;breakdown:any}){
 const assertFile=(item:any,message:string)=>{
  if(typeof item?.name!=='string'||path.basename(item.name)!==item.name||typeof item?.path!=='string'||!item.path.startsWith(uploadsRoot+path.sep))throw new Error(message);
 };
 const seen=new Set();
 for(const asset of input.assets||[]){
  const relativePath=relativeAssetPath(asset);
  if(seen.has(relativePath))throw new Error('重复素材路径：'+relativePath);
  seen.add(relativePath);
  assertFile(asset,'素材必须通过工作台上传');
  await access(asset.path);
 }
 for(const reference of input.references||[]){
  relativeAssetPath(reference);
  assertFile(reference,'参考图片必须通过工作台上传');
  await access(reference.path);
 }
 if(input.referenceBreakdownId){
  const record=await breakdown.read(String(input.referenceBreakdownId));
  const snapshot=buildReferenceSnapshot(record);
  input.referenceBreakdown={...snapshot,snapshotHash:hash(snapshot)};
 }else if(input.referenceBreakdown){
  throw new Error('拆片参考必须通过拆片记录 ID 选择');
 }
 if(input.template?.styleLibrary&&input.template?.style){
  const entry=await findStyle(String(input.template.styleLibrary),String(input.template.style.id||''));
  if(!entry)throw new Error('所选风格不存在于本机风格库：'+input.template.styleLibrary+'/'+String(input.template.style.id||''));
  input.template={...input.template,style:styleSnapshot(entry)};
 }
 if(input.creationMode){
  const presetId=input.preset||input.config?.preset;
  const preset=presetId&&presetId!=='custom'?presets[presetId]:null;
  const modes=await skillModes(skills,preset?.skillId||'');
  if(modes.length){
   const chosen=modes.find((mode:any)=>mode.id===input.creationMode);
   if(!chosen)throw new Error('未知创作模式：'+input.creationMode);
   if(!chosen.supported)throw new Error(`当前平台暂不支持创作模式「${chosen.label}」：${chosen.note||'请改用其他模式'}`);
  }
 }
 return input;
}
