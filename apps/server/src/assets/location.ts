import path from 'node:path';
import {assetPath} from '../../../../packages/shared/src/assets.ts';

const cleanFolder=(value:any)=>String(value||'').replace(/\\/g,'/').replace(/^\/+|\/+$/g,'');

/** A project whose workspace is the folder the user picked on their own disk.
 *  Material and every produced file live there; nothing is copied. */
export const isExternalWorkspace=(project:any)=>Boolean(project?.workspace?.external&&project?.workspace?.path);

/** The directory that holds the project's user material.
 *  - external workspace: the user's folder itself (relative paths stay
 *    workspace-relative, e.g. audio/voice.wav).
 *  - legacy: data/uploads/<sourceFolder>. */
export function projectUploadDir(project:any,uploadsRoot:string,projectDir?:string){
 if(isExternalWorkspace(project))return String(project.workspace.path);
 const folder=cleanFolder(project?.sourceFolder);
 if(folder)return path.join(uploadsRoot,...folder.split('/'));
 return projectDir||path.join(uploadsRoot,String(project?.id||''));
}

/** Asset relative paths are rooted at the material folder. Legacy projects keep
 *  the selected folder prefix (video-001/images/a.png); an external workspace
 *  uses paths relative to the user's folder. New material fetched for a project
 *  with a selected folder lives inside that same folder. An explicit path that
 *  already points into a sibling uploaded folder (reusing another project's
 *  material) is preserved instead of being rewritten under the new folder. */
export function normalizeProjectRelativePath(project:any,relativePath:string){
 const clean=assetPath(String(relativePath||'').replace(/\\/g,'/').replace(/^\.?\//,''));
 if(isExternalWorkspace(project)){
  // Paths in an external workspace are relative to the user's folder. Tolerate
  // a leading folder name (e.g. written as <folder>/found/x) by stripping it.
  const folder=cleanFolder(project?.sourceFolder);
  return folder&&clean.startsWith(folder+'/')?clean.slice(folder.length+1):clean;
 }
 const folder=cleanFolder(project?.sourceFolder);
 if(!folder||clean.startsWith(folder+'/'))return clean;
 // Unprefixed relative outputs such as found/web/... still belong to this project.
 if(clean.startsWith('found/')||clean.startsWith('_manual/'))return `${folder}/${clean}`;
 return clean;
}

export function projectAssetLocation({project,uploadsRoot,projectId,relativePath}:{project?:any;uploadsRoot:string;projectId?:string;relativePath:string}){
 const value=project||{id:projectId};
 const normalized=normalizeProjectRelativePath(value,relativePath);
 if(isExternalWorkspace(value))return {relativePath:normalized,path:path.join(String(value.workspace.path),...normalized.split('/'))};
 const folder=cleanFolder(value?.sourceFolder);
 const base=folder?uploadsRoot:path.join(uploadsRoot,String(value?.id||''));
 return {relativePath:normalized,path:path.join(base,...normalized.split('/'))};
}

/** The roots a project's material may legitimately come from. Used by HTTP
 *  media routes and material validation instead of the fixed uploads root. */
export function projectMaterialRoots(project:any,uploadsRoot:string){
 const roots=[path.resolve(uploadsRoot)];
 if(isExternalWorkspace(project))roots.push(path.resolve(String(project.workspace.path)));
 return [...new Set(roots)];
}
