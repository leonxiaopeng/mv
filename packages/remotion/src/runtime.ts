import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
const repoModules=path.resolve(import.meta.dirname,'../../../node_modules');
const candidates=[
  process.env.REMOTION_RUNTIME_PATH,
  path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules'),
  repoModules,
].filter(Boolean) as string[];
// Runtime dependencies are independent of the selected creative Skill: any
// Remotion/React installation that satisfies packages/remotion can be reused.
export const runtimeModules=candidates.find(directory=>existsSync(path.join(directory,'remotion/package.json')))||candidates[0];
export const runtimeRequire=createRequire(path.join(runtimeModules,'../package.json'));
