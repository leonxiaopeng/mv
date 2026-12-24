// 参考 OpenTake 的成片机检：渲染后对真实视频做确定性检查（画幅/时长/音轨/音量/黑场/冻结/重复），
// 并生成接触表作为证据。检查问题交给平台做一轮自动修复，而不是直接丢给用户。
import {mkdir,copyFile,access} from 'node:fs/promises';
import path from 'node:path';
import {run} from '../agents/process.ts';
import {runVisualQa} from './visual.ts';

export interface RecipeMediaCheck {ok:boolean;text:string}
export interface RecipeMediaQa {
 ok:boolean;warnings:string[];checks:RecipeMediaCheck[];frames:string[];sheetPath:string|null;video:string;
 checkedAt:string;durationSeconds?:number;hasAudio?:boolean;meanVolumeDb?:number|null;aspectRatio?:number;
}

const probeDuration=async(file:string):Promise<number>=>{
 try{
  const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration','-of','json',file],{timeout:15000}));
  return Number(info?.format?.duration)||0;
 }catch{return 0}
};

export async function runRecipeMediaQa({video,artifact,manifest,outputDir}:{video:string;artifact:any;manifest:any;outputDir:string}):Promise<RecipeMediaQa>{
 await mkdir(outputDir,{recursive:true});
 const board=manifest?.storyboard||artifact?.storyboard||{};
 const fps=Number(artifact?.fps||board?.fps)||30;
 let scenes=Array.isArray(artifact?.scenes)&&artifact.scenes.length?artifact.scenes:Array.isArray(board?.scenes)?board.scenes:[];
 if(!scenes.length){
  const seconds=await probeDuration(video);
  if(seconds>0)scenes=[{id:'full',startFrame:0,durationFrames:Math.max(1,Math.round(seconds*fps)),narration:'',design:'',assets:[]}];
 }
 const width=Number(artifact?.width||board?.width)||undefined,height=Number(artifact?.height||board?.height)||undefined;
 const qaArtifact={...artifact,scenes,fps,width,height,requireAudio:Boolean(artifact?.requireAudio||artifact?.narrationAsset)};
 const visual=await runVisualQa(video,qaArtifact,outputDir);
 const warnings=[...visual.warnings];
 const checks:RecipeMediaCheck[]=[];
 try{
  const output=await run('ffmpeg',['-hide_banner','-nostats','-i',video,'-vf','blackdetect=d=0.4:pix_th=0.08','-f','null','-'],{});
  const blacks=[...String(output).matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map(match=>`${Number(match[1]).toFixed(1)}–${Number(match[2]).toFixed(1)} 秒`);
  checks.push({ok:!blacks.length,text:blacks.length?`整片黑场 ${blacks.join('、')}`:'没有整片黑场'});
  if(blacks.length)warnings.push(...blacks.map(range=>`整片黑场：${range}`));
 }catch(error:any){checks.push({ok:false,text:`整片黑场检查未完成：${error.message}`})}
 let sheetPath:string|null=null;
 try{
  const frameDir=path.join(outputDir,'sheet');
  await mkdir(frameDir,{recursive:true});
  let count=0;
  for(const frame of visual.frames){
   count++;
   try{await access(frame);await copyFile(frame,path.join(frameDir,`f${String(count).padStart(2,'0')}.jpg`))}catch{}
  }
  if(count){
   const sheet=path.join(outputDir,'sheet.jpg');
   await run('ffmpeg',['-hide_banner','-loglevel','error','-y','-framerate','1','-i',path.join(frameDir,'f%02d.jpg'),'-vf',`scale=480:-2,tile=4x${Math.ceil(count/4)}:padding=6:margin=6:color=0x1b1b1b`,'-frames:v','1','-q:v','3',sheet],{});
   await access(sheet);sheetPath=sheet;
  }
 }catch{}
 const unique=[...new Set(warnings)];
 return {ok:!unique.length,warnings:unique,checks,frames:visual.frames,sheetPath,video,checkedAt:new Date().toISOString(),durationSeconds:visual.durationSeconds,hasAudio:visual.hasAudio,meanVolumeDb:visual.meanVolumeDb,aspectRatio:visual.aspectRatio};
}
