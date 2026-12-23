import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {runtimeRootFor} from './runtime-registry.ts';

// Visible, classified workspace directories (governed, not hidden):
//  skills_producer/ — Skill-required outputs and the read-only context consumed by Skills
//  public/assets/   — the user's own material (linked, not copied, for external folders)
//  review/          — platform review/version output
// Runtime state (agent CLI sessions, sandbox profiles, render caches, logs)
// lives outside the project workspace under data/runtime/<project>.
export const SKILLS_PRODUCER_DIR = 'skills_producer';
export const CONTEXT_DIR = SKILLS_PRODUCER_DIR + '/context';

export const contextPath = (cwd: string, file: string) => path.join(cwd, ...CONTEXT_DIR.split('/'), file);
export const contextRel = (file: string) => `${CONTEXT_DIR}/${file}`;

/** Runtime root for a task workspace. Legacy projects under the repo's
 *  projects/ directory map to data/runtime/<project folder>; a user-chosen
 *  workspace is registered explicitly and maps to data/runtime/<projectId>. */
export const runtimeRoot = runtimeRootFor;

export const runtimePath = (cwd: string, file: string) => path.join(runtimeRoot(cwd), file);

export async function ensureContextDir(cwd: string) {
 await mkdir(contextPath(cwd, ''), {recursive: true});
 return cwd;
}

export async function ensureRuntimeDir(cwd: string) {
 await mkdir(runtimeRoot(cwd), {recursive: true});
 return cwd;
}
