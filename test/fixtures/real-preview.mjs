import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

// Deterministic, local synthetic media for integration tests. This proves
// actual renderer/delivery probing, never AI creativity or visual quality.
const cache=new Map();
export async function writePreviewVideo(cwd,artifact,output,qualityOrOptions={},extra={}){
 const options=typeof qualityOrOptions==='string'?{...extra,quality:qualityOrOptions}:qualityOrOptions;
 const fps=Number(artifact?.fps)||12;
 const width=Math.max(2,Math.round((Number(artifact?.width)||320)/2)*2),height=Math.max(2,Math.round((Number(artifact?.height)||180)/2)*2);
 const scenes=artifact?.scenes||[];
 const frames=Number(options.frames)||((options.quality==='pilot'&&scenes.length)?Number(scenes[0].durationFrames):Math.max(1,...scenes.map(scene=>Number(scene.startFrame||0)+Number(scene.durationFrames||0))));
 const duration=Math.max(0.34,frames/fps);
 const audio=options.audio??Boolean(artifact?.requireAudio||artifact?.narrationAsset||artifact?.nmt?.audioTracks?.length||artifact?.compAudio);
 const key=JSON.stringify([width,height,fps,duration,audio]);
 if(!cache.has(key))cache.set(key,(async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'mv-synthetic-review-'));
  try{
   const file=path.join(temp,'fixture.mp4');
   const args=['-v','error','-y','-f','lavfi','-i',`color=c=blue:s=${width}x${height}:r=${fps}:d=${duration}`];
   if(audio)args.push('-f','lavfi','-i',`sine=frequency=440:duration=${duration}`,'-shortest');
   args.push('-c:v','libx264','-threads','1','-preset','ultrafast','-pix_fmt','yuv420p');
   if(audio)args.push('-c:a','aac');
   args.push(file);execFileSync('ffmpeg',args);return await readFile(file);
  }finally{await rm(temp,{recursive:true,force:true})}
 })());
 const bytes=await cache.get(key);
 await mkdir(path.dirname(output),{recursive:true});await writeFile(output,bytes);
}
