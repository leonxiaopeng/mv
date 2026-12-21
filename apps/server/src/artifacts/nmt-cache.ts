import {hash} from '../../../../packages/shared/src/contracts.ts';
import {safeFile,fileHash} from './collector.ts';

/** 每个镜头的内容哈希：镜头数据 + 入口文件 + 显式依赖（及公共依赖）。
 *  任一变化都会让该镜头在 NMT 缓存里失配，其余镜头仍命中缓存。 */
export async function sceneContentHashes(cwd:string,artifact:any):Promise<Record<string,string>>{
 const nmt=artifact?.nmt||{};
 const common:string[]=Array.isArray(nmt.dependencies)?nmt.dependencies:[];
 const out:Record<string,string>={};
 for(const scene of artifact?.scenes||[]){
  const segment=nmt.scenes?.[scene.id];
  const entry:string|null=segment?.entry||nmt.entry||null;
  const files=[...new Set([entry,...common,...(Array.isArray(segment?.dependencies)?segment.dependencies:[])].filter(Boolean) as string[])].sort();
  const hashes:any[]=[];
  for(const file of files){
   try{hashes.push({file,sha256:await fileHash(await safeFile(cwd,file))})}
   catch{hashes.push({file,sha256:null})}
  }
  out[scene.id]=hash({scene,entry,files:hashes});
 }
 return out;
}

/** 比较两次快照，返回新增、删除或内容发生变化的镜头 ID。 */
export function changedMaterialScenes(previous:Record<string,string>|null|undefined,current:Record<string,string>|null|undefined):string[]{
 const before=previous||{},after=current||{};
 const ids=new Set([...Object.keys(before),...Object.keys(after)]);
 return [...ids].filter(id=>before[id]!==after[id]).sort();
}
