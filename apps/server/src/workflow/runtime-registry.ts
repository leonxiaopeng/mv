import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Runtime state (agent CLI sessions, sandbox profiles, render caches) belongs to
// the platform, never to the user's material folder. Legacy projects under
// projects/<name> map to data/runtime/<name>; a project whose workspace is a
// user-chosen folder outside the repo registers its own runtime directory here
// so every runtimePath() caller (agent runners, renderers, cleanup) resolves the
// same place without threading a parameter through each call.

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const registered = new Map<string, string>();

export function defaultRuntimeRoot(cwd: string) {
 const resolved = path.resolve(cwd);
 const projectsRoot = path.join(REPO_ROOT, 'projects');
 const relative = path.relative(projectsRoot, resolved);
 if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
  return path.join(REPO_ROOT, 'data', 'runtime', relative);
 }
 return path.join(path.dirname(resolved), '.studio-runtime', path.basename(resolved));
}

/** Bind a workspace directory to its platform runtime directory. */
export function registerRuntimeRoot(cwd: string, runtimeDir: string) {
 registered.set(path.resolve(cwd), path.resolve(runtimeDir));
}

export function unregisterRuntimeRoot(cwd: string) {
 registered.delete(path.resolve(cwd));
}

export function runtimeRootFor(cwd: string) {
 const resolved = path.resolve(cwd);
 return registered.get(resolved) || defaultRuntimeRoot(resolved);
}

export const repoRoot = REPO_ROOT;

/** The platform-owned runtime directory for an external-workspace project.
 *  Derived from the projects root so tests keep their own data/runtime. */
export function platformRuntimeDir(projectId: string, projectsRoot?: string) {
 const base = projectsRoot ? path.join(path.resolve(projectsRoot), '..', 'data', 'runtime') : path.join(REPO_ROOT, 'data', 'runtime');
 return path.join(base, String(projectId));
}
