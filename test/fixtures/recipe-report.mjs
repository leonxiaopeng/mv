import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {studioSourceDigest} from '../../packages/shared/src/studio-check.ts';

/** Fake agents in recipe tests write the same check report a real agent must leave. */
export async function writeRecipeCheckReport(cwd){
 const sourceDigest=await studioSourceDigest(cwd);
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]},null,2));
}
