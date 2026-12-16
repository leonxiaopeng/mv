import fs from 'node:fs';
import path from 'node:path';

/** Chromium flags shared by the platform renderer and the native fallback.
 *  In a task sandbox Chrome's Crashpad helper otherwise tries to write
 *  ~/Library/Application Support/Google/Chrome/Crashpad/settings.dat and gets
 *  EPERM. Disable the external crash reporter and keep any crash dumps inside
 *  the task's writable .studio-render directory. */
export function chromiumOptions(workDir:string){
 const crashDir=path.join(workDir,'.studio-render','crashpad');
 fs.mkdirSync(crashDir,{recursive:true});
 return {flags:{'disable-crash-reporter':true,'disable-breakpad':true,'crash-dumps-dir':crashDir}};
}
