// Video preview frames for the asset analyzer: real captures, never a
// generated placeholder. Failures are reported instead of hidden.
import {mkdir} from 'node:fs/promises';

export const keyframePoints=[0.12,0.5,0.88];
export function frameTimes(duration:number,count=keyframePoints.length){return keyframePoints.slice(0,count).map(point=>Number((duration*point).toFixed(2)))}
export async function ensureKeyframeDir(dir:string){await mkdir(dir,{recursive:true});return dir}
