import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
// Runtime dependencies are independent of the selected creative Skill.
export const runtimeModules=process.env.REMOTION_RUNTIME_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules');
export const runtimeRequire=createRequire(path.join(runtimeModules,'../package.json'));
