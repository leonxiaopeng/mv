import path from 'node:path';
import {assetPath} from '../../../../packages/shared/src/assets.ts';

const cleanFolder=(value:any)=>String(value||'').replace(/\\/g,'/').replace(/^\/+|\/+$/g,'');

/** The uploaded folder's own directory (the folder the user picked in the
 *  browser), e.g. data/uploads/video-001. Legacy projects without a source
 *  folder keep using data/uploads/<projectId>. */
export function projectUploadDir(project:any,uploadsRoot:string,projectDir?:string){
 const folder=cleanFolder(project?.sourceFolder);
 if(folder)return path.join(uploadsRoot,...folder.split('/'));
 return projectDir||path.join(uploadsRoot,String(project?.id||''));
}

/** Asset relative paths are rooted at uploadsRoot and keep the selected
 *  folder prefix (video-001/images/a.png). New material fetched for a project
 *  with a selected folder lives inside that same folder. An explicit path that
 *  already points into a sibling uploaded folder (reusing another project's
 *  material) is preserved instead of being rewritten under the new folder. */
export function normalizeProjectRelativePath(project:any,relativePath:string){
 const clean=assetPath(String(relativePath||'').replace(/\\/g,'/').replace(/^\.?\//,''));
 const folder=cleanFolder(project?.sourceFolder);
 if(!folder||clean.startsWith(folder+'/'))return clean;
 // Unprefixed relative outputs such as found/web/... still belong to this project.
 if(clean.startsWith('found/')||clean.startsWith('_manual/'))return `${folder}/${clean}`;
 return clean;
}

export function projectAssetLocation({project,uploadsRoot,projectId,relativePath}:{project?:any;uploadsRoot:string;projectId?:string;relativePath:string}){
 const value=project||{id:projectId};
 const normalized=normalizeProjectRelativePath(value,relativePath);
 const folder=cleanFolder(value?.sourceFolder);
 const base=folder?uploadsRoot:path.join(uploadsRoot,String(value?.id||''));
 return {relativePath:normalized,path:path.join(base,...normalized.split('/'))};
}
