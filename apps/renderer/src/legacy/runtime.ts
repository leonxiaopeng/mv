// Runtime dependencies for Skill-native Remotion projects. Kept separate from
// the shared engine runtime so the legacy fallback can point at the Skill's own
// runtime if that is what the native project was built against.
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
const repoRoot=path.resolve(import.meta.dirname,'../../../..');
const repoModules=path.join(repoRoot,'node_modules');
const candidates=[
  process.env.REMOTION_RUNTIME_PATH,
  path.join(repoRoot,'node_modules'),
  path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules'),
].filter(Boolean) as string[];
export const runtimeModules=candidates.find(directory=>existsSync(path.join(directory,'remotion/package.json')))||candidates[0];
export const runtimeRequire=createRequire(path.join(runtimeModules,'../package.json'));
