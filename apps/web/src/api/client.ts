import {relativeAssetPath,includeAsset} from '../../../../packages/shared/src/assets';
export async function api(url:string,data?:unknown){const response=await fetch(url,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw Error(result.error);return result}
export function folderFiles(files:File[]){return files.filter(file=>includeAsset(file.webkitRelativePath||file.name))}
class AssetContentConflict extends Error {}
export async function uploadFolder(files:File[],onProgress?:(done:number,total:number,path:string)=>void){
 const selected=folderFiles(files);
 const originalFolder=selected[0]?.webkitRelativePath.split('/')[0]||'assets';
 const upload=async(folder:string)=>{
  const result:any[]=[];
  for(const file of selected){
   const originalPath=relativeAssetPath({relativePath:file.webkitRelativePath||file.name});
   const relativePath=folder===originalFolder?originalPath:[folder,...originalPath.split('/').slice(1)].join('/');
   onProgress?.(result.length,selected.length,relativePath);
   const response=await fetch('/api/assets',{method:'POST',headers:{'X-Filename':encodeURIComponent(file.name),'X-Relative-Path':encodeURIComponent(relativePath)},body:file});
   const asset=await response.json();
   if(!response.ok){
    if(asset.code==='ASSET_CONTENT_CONFLICT')throw new AssetContentConflict(asset.error);
    throw Error(asset.error);
   }
   result.push(asset);
  }
  onProgress?.(result.length,selected.length,'');
  return result;
 };
 try{return await upload(originalFolder)}
 catch(error){
  if(!(error instanceof AssetContentConflict))throw error;
  // Keep the old upload immutable for any previous project, but allow a
  // new project to import the changed folder as an independent version.
  const versionedFolder=`${originalFolder}-${crypto.randomUUID().slice(0,8)}`;
  return upload(versionedFolder);
 }
}
// Manual supplement files go to data/uploads/<project>/_manual and only join the
// project after the user links them to a need through an asset provider.
export async function uploadManual(projectId:string,files:File[]){const result=[];for(const file of files){const response=await fetch('/api/assets/manual',{method:'POST',headers:{'X-Project':projectId,'X-Filename':encodeURIComponent(file.name),'X-Relative-Path':encodeURIComponent(file.name)},body:file});const asset=await response.json();if(!response.ok)throw Error(asset.error);result.push(asset)}return result}

// 素材创作：直接上传参考视频（后台是一条只做确定性预处理的拆片上传记录，
// 不要求先完成拆片/镜头表），可选同时上传 SRT 字幕。
export async function uploadReferenceVideo(video:File,subtitle?:File|null,title?:string){
 const created=await api('/api/breakdowns',{title:title?.trim()||video.name.replace(/\.[^.]+$/,'')||'参考视频'});
 const upload=async(kind:'video'|'subtitle',file:File)=>{
  const response=await fetch(`/api/breakdowns/${encodeURIComponent(created.id)}/${kind}`,{method:'POST',headers:{'X-Filename':encodeURIComponent(file.name)},body:file});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'上传失败');
  return result;
 };
 const withVideo=await upload('video',video);
 const record=subtitle?await upload('subtitle',subtitle):withVideo;
 return record;
}
