import {mkdir} from 'node:fs/promises';
import path from 'node:path';

// Visible, classified workspace directories (governed, not hidden):
//  skills_producer/ — Skill-required outputs and the read-only context consumed by Skills
//  ai_runtime/      — files needed only while an Agent job runs (logs/sandbox/runtime)
//  public/assets/   — the user's own uploaded material
//  review/          — platform review/version output
export const SKILLS_PRODUCER_DIR = 'skills_producer';
export const CONTEXT_DIR = SKILLS_PRODUCER_DIR + '/context';
export const RUNTIME_DIR = 'ai_runtime';

export const contextPath = (cwd: string, file: string) => path.join(cwd, ...CONTEXT_DIR.split('/'), file);
export const runtimePath = (cwd: string, file: string) => path.join(cwd, ...RUNTIME_DIR.split('/'), file);
export const skillPath = (cwd: string, file: string) => path.join(cwd, ...SKILLS_PRODUCER_DIR.split('/'), file);
export const contextRel = (file: string) => `${CONTEXT_DIR}/${file}`;
export const runtimeRel = (file: string) => `${RUNTIME_DIR}/${file}`;

export async function ensureContextDir(cwd: string) {
 await mkdir(contextPath(cwd, ''), {recursive: true});
 return cwd;
}

export async function ensureRuntimeDir(cwd: string) {
 await mkdir(runtimePath(cwd, ''), {recursive: true});
 return cwd;
}
