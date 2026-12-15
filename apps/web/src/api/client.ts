import {relativeAssetPath,includeAsset} from '../../../../packages/shared/src/assets';
export async function api(url:string,data?:unknown){const response=await fetch(url,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw Error(result.error);return result}
export function folderFiles(files:File[]){return files.filter(file=>includeAsset(file.webkitRelativePath||file.name))}
export async function uploadFolder(files:File[],onProgress?:(done:number,total:number,path:string)=>void){const result=[];const selected=folderFiles(files);for(const file of selected){const relativePath=relativeAssetPath({relativePath:file.webkitRelativePath||file.name});onProgress?.(result.length,selected.length,relativePath);const response=await fetch('/api/assets',{method:'POST',headers:{'X-Filename':encodeURIComponent(file.name),'X-Relative-Path':encodeURIComponent(relativePath)},body:file});const asset=await response.json();if(!response.ok)throw Error(asset.error);result.push(asset)}onProgress?.(result.length,selected.length,'');return result}
// Manual supplement files go to data/uploads/<project>/_manual and only join the
// project after the user links them to a need through an asset provider.
export async function uploadManual(projectId:string,files:File[]){const result=[];for(const file of files){const response=await fetch('/api/assets/manual',{method:'POST',headers:{'X-Project':projectId,'X-Filename':encodeURIComponent(file.name),'X-Relative-Path':encodeURIComponent(file.name)},body:file});const asset=await response.json();if(!response.ok)throw Error(asset.error);result.push(asset)}return result}

export async function uploadReferenceImages(files:File[]){
 const result=[];
 for(const file of files){
  const id=globalThis.crypto?.randomUUID?.()||`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const relativePath=relativeAssetPath({relativePath:`style-references/${id}/${file.name}`});
  const response=await fetch('/api/assets',{method:'POST',headers:{'X-Filename':encodeURIComponent(file.name),'X-Relative-Path':encodeURIComponent(relativePath)},body:file});
  const asset=await response.json();
  if(!response.ok)throw Error(asset.error);
  result.push(asset);
 }
 return result;
}
