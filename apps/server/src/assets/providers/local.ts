import {copyFile,mkdir,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {relativeAssetPath} from '../../../../../packages/shared/src/assets.ts';
import {analyzeAsset} from '../analyzer.ts';
import {projectAssetLocation,projectUploadDir} from '../location.ts';
import type {AssetProvider,ProviderCandidate} from '../../../../../packages/shared/src/types.ts';
import {sanitizeName} from './shared.ts';

// User-provided material: the provider only surfaces what is already attached
// to this project. It never invents a file.
export class LocalAssetProvider implements AssetProvider{
 id='local';
 title='项目内已有素材';
 description='在当前项目已上传、已分析的素材中按文件名与描述检索';
 capabilities=['search','preview'];
 constructor({getProject,uploadsRoot}:{getProject:(projectId:string)=>any;uploadsRoot:string}){this.getProject=getProject;this.uploadsRoot=uploadsRoot}
 getProject:(id:string)=>any;
 uploadsRoot:string;
 async available(){return {ok:true,detail:'读取当前项目的素材清单'}}
 async search({q,kind,limit=20,projectId}:{q:string;kind?:string;scene?:string;needId?:string;limit?:number;projectId?:string}){
  const project=this.getProject(projectId||'');
  const assets=project?.assetManifest?.assets||[];
  const query=(q||'').toLowerCase();
  const kindMap:Record<string,string[]>={image:['image'],video:['video'],audio:['audio'],document:['document','code','subtitle'],webpage:['image']};
  return assets.filter((asset:any)=>(!kind||(kindMap[kind]||[]).includes(asset.type))&&(!query||(asset.relativePath+' '+(asset.description||'')).toLowerCase().includes(query))).slice(0,limit).map((asset:any)=>({
   id:'local:'+asset.id,provider:this.id,kind:asset.type,title:asset.relativePath,description:asset.description||'',url:'local://'+asset.id,license:asset.license,metadata:{assetId:asset.id,duration:asset.duration},
  }));
 }
 async preview(candidate:ProviderCandidate){return {kind:'text' as const,text:`本地素材：${candidate.title}\n${candidate.description||'（尚未有描述）'}`}}
 async acquire(candidate:ProviderCandidate,{projectId,project:projectArg,needId,uploadsRoot}:{projectId:string;project?:any;needId?:string;uploadsRoot:string}){
  const project=projectArg||this.getProject(projectId);
  const asset=(project?.assetManifest?.assets||[]).find((item:any)=>'local:'+item.id===candidate.id);
  if(!asset)throw new Error('本地素材不存在或不属于当前项目');
  const location=projectAssetLocation({project:{...project,id:projectId},uploadsRoot,relativePath:relativeAssetPath(asset)});
  const relativePath=location.relativePath,target=location.path;
  await mkdir(path.dirname(target),{recursive:true});
  if(asset.path&&path.resolve(asset.path)!==path.resolve(target))await copyFile(asset.path,target);
  return analyzeAsset({...asset,relativePath,path:target,needId:needId||asset.needId,source:{...asset.source,kind:'user_upload'}});
 }
 async validate(candidate:ProviderCandidate){return {ok:Boolean(candidate.metadata?.assetId),detail:candidate.metadata?.assetId?'引用项目内已分析素材':'缺少素材 ID'}}
}

// Files a user uploads into the project's manual staging folder are indexed
// here; acquisition writes the confirmed copy into the selected upload folder's
// found/manual/ directory.
export class ManualAssetProvider implements AssetProvider{
 id='manual';
 title='用户手动补充';
 description='用户上传到项目手动补充目录的文件；确认后保存到上传目录 found/manual/';
 capabilities=['search','acquire','preview'];
 constructor({uploadsRoot,getProject=null}:{uploadsRoot:string;getProject?:((id:string)=>any)|null}){this.uploadsRoot=uploadsRoot;this.getProject=getProject}
 uploadsRoot:string;
 getProject:((id:string)=>any)|null;
 manualDir(projectId?:string,projectArg?:any){
  const project=projectArg||(this.getProject&&projectId?this.getProject(projectId):null)||{id:projectId||''};
  return path.join(projectUploadDir(project,this.uploadsRoot,path.join(this.uploadsRoot,projectId||'')),'_manual');
 }
 async available(){return {ok:true,detail:'项目上传目录的 _manual 子目录（确认后保存到 found/manual/）'}}
 async search({q,projectId,limit=20}:{q:string;kind?:string;scene?:string;needId?:string;limit?:number;projectId?:string}){
  const root=this.manualDir(projectId);
  let entries;try{entries=await readdir(root,{withFileTypes:true})}catch{return []}
  const query=(q||'').toLowerCase();
  const candidates:ProviderCandidate[]=[];
  for(const entry of entries){
   if(!entry.isFile()||entry.name.startsWith('.'))continue;
   if(query&&!entry.name.toLowerCase().includes(query))continue;
   candidates.push({id:'manual:'+entry.name,provider:this.id,kind:'image',title:entry.name,url:'manual://'+projectId+'/'+entry.name});
   if(candidates.length>=limit)break;
  }
  return candidates;
 }
 async preview(candidate:ProviderCandidate){return {kind:'text' as const,text:`手动素材：${candidate.title}（文件已由用户放入项目目录）`}}
 async acquire(candidate:ProviderCandidate,{projectId,project:projectArg,needId,uploadsRoot}:{projectId:string;project?:any;needId?:string;uploadsRoot:string}){
  const project=projectArg||(this.getProject?this.getProject(projectId):null)||{id:projectId};
  const name=sanitizeName(candidate.title),source=path.join(this.manualDir(projectId,project),candidate.title);
  const info=await stat(source);if(!info.isFile())throw new Error('手动素材不存在');
  const location=projectAssetLocation({project:{...project,id:projectId},uploadsRoot,relativePath:path.posix.join('found','manual',name)});
  const relativePath=location.relativePath,target=location.path;
  await mkdir(path.dirname(target),{recursive:true});
  await copyFile(source,target);
  return analyzeAsset({name,relativePath,path:target,needId,source:{kind:'manual',provider:this.id,url:source},license:{status:'pending_review',note:'用户手动补充，来源与授权需用户确认'}});
 }
 async validate(candidate:ProviderCandidate){return {ok:Boolean(candidate.title),detail:'文件存在性在获取时校验'}}
}
