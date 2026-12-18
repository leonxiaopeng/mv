// Project output directories live under projects/<user material folder>, not a
// random UUID address. The project id stays in SQLite for API/records; the
// directory name mirrors the folder the user picked when creating the project.
export function sanitizeFolderName(value:any){
 return String(value||'').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+/,'').trim();
}
export function projectDirectoryName(project:any){
 // Projects sharing one material folder get their own suffixed workspace
 // folder, stored at creation so later restarts keep the same path.
 const explicit=sanitizeFolderName(project?.workspaceFolder);
 if(explicit)return explicit;
 const source=sanitizeFolderName(project?.sourceFolder);
 if(source)return source;
 // Projects without a selected material folder (legacy/custom) keep their
 // project id as a stable fallback directory name.
 return String(project?.id||'unknown');
}
// Backwards-compatible alias for older imports.
export const workspaceFolderName=projectDirectoryName;
