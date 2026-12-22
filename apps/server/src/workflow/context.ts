import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Visible, classified workspace directories (governed, not hidden):
//  skills_producer/ — Skill-required outputs and the read-only context consumed by Skills
//  public/assets/   — the user's own uploaded material
//  review/          — platform review/version output
// Runtime state (agent CLI sessions, sandbox profiles, render caches, logs)
// lives outside the project workspace under data/runtime/<project>.
export const SKILLS_PRODUCER_DIR = 'skills_producer';
export const CONTEXT_DIR = SKILLS_PRODUCER_DIR + '/context';

export const contextPath = (cwd: string, file: string) => path.join(cwd, ...CONTEXT_DIR.split('/'), file);
export const contextRel = (file: string) => `${CONTEXT_DIR}/${file}`;

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));

/** Platform runtime root for a task workspace. Projects under the repo's
 *  projects/ directory map to data/runtime/<project folder>; standalone temp
 *  workspaces get a sibling .studio-runtime directory so tests stay isolated. */
export function runtimeRoot(cwd: string) {
 const resolved = path.resolve(cwd);
 const projectsRoot = path.join(REPO_ROOT, 'projects');
 const relative = path.relative(projectsRoot, resolved);
 if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
  return path.join(REPO_ROOT, 'data', 'runtime', relative);
 }
 return path.join(path.dirname(resolved), '.studio-runtime', path.basename(resolved));
}

export const runtimePath = (cwd: string, file: string) => path.join(runtimeRoot(cwd), file);

export async function ensureContextDir(cwd: string) {
 await mkdir(contextPath(cwd, ''), {recursive: true});
 return cwd;
}

export async function ensureRuntimeDir(cwd: string) {
 await mkdir(runtimeRoot(cwd), {recursive: true});
 return cwd;
}
