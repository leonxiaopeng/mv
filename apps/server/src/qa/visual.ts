import {mkdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {run} from '../agents/process.ts';

export interface VisualQaResult {
 ok:boolean;warnings:string[];frames:string[];blackFrameCount:number;frozenSceneCount:number;duplicateSceneCount:number;durationSeconds?:number;hasAudio?:boolean;meanVolumeDb?:number|null;aspectRatio?:number;
}
const sceneStart=(scene:any,fps:number)=>Number(scene.startFrame||0)/fps;
const expectedDuration=(scenes:any[],fps:number)=>scenes.reduce((sum,scene)=>sum+Number(scene.durationFrames||0),0)/fps;

/** Renderer-independent media QA. It runs after rendering and never consults
 * Remotion internals, so a renderer bug cannot make its own output pass. */
export async function runVisualQa(file:string,artifact:any,outputDir:string):Promise<VisualQaResult>{
 const scenes=artifact?.scenes||[],fps=Number(artifact?.fps||30);await mkdir(outputDir,{recursive:true});
 const warnings:string[]=[];const frames:string[]=[];let blackFrameCount=0,frozenSceneCount=0,duplicateSceneCount=0;
 let durationSeconds:number|undefined,hasAudio:boolean|undefined,meanVolumeDb:number|null|undefined,aspectRatio:number|undefined;
 try{
  const probe=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,channels,avg_frame_rate','-of','json',file]));
  const video=probe.streams?.find((stream:any)=>stream.codec_type==='video'),audio=probe.streams?.find((stream:any)=>stream.codec_type==='audio');
  durationSeconds=Number(probe.format?.duration);hasAudio=Boolean(audio);if(video?.width&&video?.height)aspectRatio=video.width/video.height;
  const expected=expectedDuration(scenes,fps);if(Number.isFinite(durationSeconds)&&Math.abs(durationSeconds-expected)>.15)warnings.push(`视频实际时长 ${durationSeconds.toFixed(2)} 秒，与分镜期望 ${expected.toFixed(2)} 秒不一致`);
  if(artifact?.requireAudio&&!hasAudio)warnings.push('分镜要求音频，但成片没有音轨');
  if(video?.width&&video?.height&&artifact?.width&&artifact?.height&&Math.abs(aspectRatio!-artifact.width/artifact.height)>.01)warnings.push(`视频画幅比例 ${video.width}x${video.height} 与标准 ${artifact.width}x${artifact.height} 不一致`);
  if(audio){const volume=await run('ffmpeg',['-v','info','-i',file,'-af','volumedetect','-f','null','-'],{timeout:30000}).catch(()=> '');const match=volume.match(/mean_volume:\s*(-?[\d.]+) dB/);meanVolumeDb=match?Number(match[1]):null;if(meanVolumeDb!==null&&meanVolumeDb< -45)warnings.push(`音轨平均音量过低：${meanVolumeDb.toFixed(1)} dB`)}
 }catch(error:any){warnings.push(`无法读取成片媒体信息：${error.message}`)}
 const totalFrames=scenes.reduce((sum:number,scene:any)=>sum+Number(scene.durationFrames||0),0);const cues=artifact?.timeline?.subtitles?.cues||artifact?.subtitles?.cues||[];
 for(const cue of cues)if(Number(cue.startFrame)<0||Number(cue.endFrame)>totalFrames||Number(cue.endFrame)<=Number(cue.startFrame))warnings.push(`字幕时间越界或无效：${String(cue.text||'').slice(0,24)}`);
 const hashes:string[]=[];
 for(const scene of scenes){const frame=path.join(outputDir,`${scene.id}.jpg`),start=sceneStart(scene,fps),length=Math.max(.1,Number(scene.durationFrames||1)/fps);try{
  await run('ffmpeg',['-y','-v','error','-ss',String(start+Math.min(.25,length/2)),'-i',file,'-frames:v','1',frame],{timeout:30000});frames.push(frame);
  const imageHash=await run('shasum',['-a','256',frame],{timeout:10000}).catch(()=> '');hashes.push(imageHash.split(/\s+/)[0]||'');
  const black=await run('ffmpeg',['-v','info','-ss',String(start),'-t',String(Math.min(length,1)),'-i',file,'-vf','blackdetect=d=0.2:pix_th=0.02','-f','null','-'],{timeout:30000}).catch(()=> '');if(/black_duration:\s*([\d.]+)/.test(black)){blackFrameCount++;warnings.push(`镜头 ${scene.id} 存在接近全黑画面`)}
  const frozen=await run('ffmpeg',['-v','info','-ss',String(start),'-t',String(length),'-i',file,'-vf','freezedetect=n=-60dB:d=0.8','-f','null','-'],{timeout:30000}).catch(()=> '');const freeze=[...frozen.matchAll(/freeze_duration:\s*([\d.]+)/g)].map(match=>Number(match[1])).some(value=>value>=Math.min(.8,length*.75));if(freeze){frozenSceneCount++;warnings.push(`镜头 ${scene.id} 可能存在长时间冻结画面`)}
 }catch(error:any){warnings.push(`镜头 ${scene.id} 无法生成视觉 QA 抽样帧：${error.message}`)}}
 for(let index=1;index<hashes.length;index++)if(hashes[index]&&hashes[index]===hashes[index-1]){duplicateSceneCount++;warnings.push(`镜头 ${scenes[index-1]?.id} 与 ${scenes[index]?.id} 抽样画面完全相同`)}
 return {ok:warnings.length===0,warnings:[...new Set(warnings)],frames,blackFrameCount,frozenSceneCount,duplicateSceneCount,durationSeconds,hasAudio,meanVolumeDb,aspectRatio};
}
export async function cleanupVisualQa(outputDir:string){await rm(outputDir,{recursive:true,force:true})}
