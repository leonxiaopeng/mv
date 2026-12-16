import {mkdir,copyFile} from 'node:fs/promises';
import path from 'node:path';
import {assetPath} from '../../../../../packages/shared/src/assets.ts';
import {analyzeAsset} from '../analyzer.ts';
import {projectAssetLocation,projectUploadDir} from '../location.ts';
import type {AssetProvider,ProviderCandidate} from '../../../../../packages/shared/src/types.ts';
import {sanitizeName} from './shared.ts';

// The user's own upload, used when a need cannot be downloaded (a screenshot of
// a private page, a photo, a recorded clip). The platform records that the user
// supplied it; it never claims to have captured it.
export class UploadAssetProvider implements AssetProvider{
 id='upload';
 title='用户上传补充';
 description='用户直接上传文件，并填写来源与授权说明';
 capabilities=['acquire','validate','preview'];
 async available(){return {ok:true,detail:'接收用户上传的文件'}}
 async search(){return []}
 async preview(candidate:ProviderCandidate){return {kind:'text' as const,text:candidate.description||candidate.title}}
 async validate(candidate:ProviderCandidate){return {ok:Boolean(candidate.metadata?.relativePath),detail:candidate.metadata?.relativePath?'文件已上传到项目补充目录':'缺少已上传文件'}}
 async acquire(candidate:ProviderCandidate,{projectId,project:projectArg,needId,uploadsRoot}:{projectId:string;project?:any;needId?:string;uploadsRoot:string}){
  const sourceRelative=assetPath(String(candidate.metadata?.relativePath||''));
  const project={...(projectArg||{}),id:projectId};
  const source=path.join(projectUploadDir(project,uploadsRoot,path.join(uploadsRoot,projectId)),sourceRelative);
  const location=projectAssetLocation({project,uploadsRoot,relativePath:path.posix.join('found','upload',sanitizeName(candidate.title||path.basename(sourceRelative)))});
  const relativePath=location.relativePath,target=location.path;
  await mkdir(path.dirname(target),{recursive:true});
  if(path.resolve(source)!==path.resolve(target))await copyFile(source,target);
  return analyzeAsset({name:path.basename(target),relativePath,path:target,needId,source:{kind:'user_upload',pageUrl:candidate.pageUrl,url:candidate.url},license:candidate.license||{status:'user_owned',note:'用户提供的素材；商业使用权由用户负责'}});
 }
}
