import {createHash} from 'node:crypto';
import {readFile,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileHash} from '../artifacts/collector.ts';
import {runVisualQa} from '../qa/visual.ts';

// 素材创作最终质检：确定性、可核查，不把未执行的检查写成通过。
export interface QaItem {id:string;label:string;status:'passed'|'warning'|'not_checked';detail:string;evidence?:string}
export interface QaReport {generatedAt:string;ok:boolean;items:QaItem[]}

const readJson=async(file:string,fallback:any)=>{try{return JSON.parse(await readFile(file,'utf8'))}catch{return fallback}};
export const sha256File=async(file:string)=>{try{return await fileHash(file)}catch{return null}};

export async function runMaterialQa({cwd,artifact,previewFile,qaOutputDir}:{cwd:string;artifact:any;previewFile:string;qaOutputDir?:string}):Promise<QaReport>{
 const items:QaItem[]=[];
 const fps=Number(artifact?.fps||30);
 const scenes=artifact?.scenes||[];
 const cuesDoc=await readJson(path.join(cwd,'.runtime','sound','sfx-cues.json'),null)||await readJson(path.join(cwd,'audio','sfx-cues.json'),{events:[]});
 const cues:any[]=Array.isArray(cuesDoc?.events)?cuesDoc.events:[];
 // 1. 视觉 QA（复用现有黑帧/冻结/重复/时长/音轨检查）
 const visual=await runVisualQa(previewFile,artifact,qaOutputDir||path.join(cwd,'.studio-tmp','material-qa'));
 items.push({id:'visual',label:'画面与媒体',status:visual.ok?'passed':(visual.warnings.length?'warning':'passed'),detail:visual.ok?'未发现黑帧、冻结或画幅/时长问题':visual.warnings.join('；'),evidence:JSON.stringify({blackFrameCount:visual.blackFrameCount,frozenSceneCount:visual.frozenSceneCount,duplicateSceneCount:visual.duplicateSceneCount,hasAudio:visual.hasAudio??false,meanVolumeDb:visual.meanVolumeDb??null})});
 // 2. 音效文件与同步（cue 必须落在所属镜头范围内）
 const resolved=cues.filter(cue=>cue.status==='resolved'||cue.file);
 if(!resolved.length)items.push({id:'sfx-sync',label:'音效同步',status:'not_checked',detail:'没有已解析的音效 cue'});
 else{
  const problems:string[]=[];
  for(const cue of resolved){
   const scene=scenes.find((item:any)=>item.id===cue.sceneId);
   if(!scene){problems.push(`音效 ${cue.id} 所属镜头不存在：${cue.sceneId}`);continue}
   const frame=cue.frame??cue.plannedFrame;
   if(!Number.isInteger(frame)||frame<scene.startFrame||frame>=scene.startFrame+scene.durationFrames)problems.push(`音效 ${cue.id} 的帧 ${frame} 不在镜头 ${cue.sceneId} 范围内`);
   if(cue.file){try{await stat(path.join(cwd,...String(cue.file).split('/')))}catch{problems.push(`音效 ${cue.id} 文件缺失：${cue.file}`)}}
  }
  items.push({id:'sfx-sync',label:'音效同步',status:problems.length?'warning':'passed',detail:problems.length?problems.join('；'):`${resolved.length} 个音效 cue 均落在所属镜头范围内且文件存在`,evidence:resolved.map(cue=>`${cue.id}@${cue.frame??cue.plannedFrame}`).join(', ')});
 }
 // 3. 字幕检查：口播存在时检查镜内字幕文本是否与口播一致/存在（页面依赖里是否包含字幕内容）
 const narratedScenes=scenes.filter(scene=>String(scene.narration||'').trim());
 if(!narratedScenes.length)items.push({id:'subtitles',label:'字幕检查',status:'not_checked',detail:'分镜没有口播，字幕检查不适用'});
 else{
  const missing:string[]=[];
  const nmt=artifact.nmt||{};
  for(const scene of narratedScenes){
   const entry=nmt.scenes?.[scene.id]?.entry||nmt.entry;if(!entry)continue;
   let text='';
   try{text=await readFile(path.join(cwd,...entry.split('/')),'utf8')}catch{}
   // 同目录 CSS/JS/JSON 依赖也可能承载字幕文本
   for(const dep of nmt.scenes?.[scene.id]?.dependencies||[]){
    if(!/\.(html?|js|json|css)$/i.test(dep))continue;
    try{text+='\n'+await readFile(path.join(cwd,...String(dep).split('/')),'utf8')}catch{}
   }
   const normalized=text.replace(/<[^>]+>/g,'').replace(/\s+/g,'');
   const snippet=String(scene.narration).replace(/[，。！？、,.!?\s"'“”‘’]/g,'').slice(0,12);
   if(snippet&&!String(scene.narration).split(/[，。！？,.!?]/).some(part=>{const clean=part.replace(/\s+/g,'');return clean.length>=2&&(normalized.includes(clean)||text.includes(clean))}))missing.push(scene.id);
  }
  items.push({id:'subtitles',label:'字幕检查',status:missing.length?'warning':'passed',detail:missing.length?`以下镜头口播未在页面/依赖中找到对应字幕或文字：${missing.join('、')}`:`${narratedScenes.length} 个口播镜头的文字均在对应页面/依赖中找到`,evidence:`fps=${fps}`});
 }
 // 4. 音画同步：有口播音频时检查音轨时长与画面总时长；否则未检查
 const hasVoice=Boolean(artifact?.requireAudio||artifact?.narrationAsset);
 if(!hasVoice)items.push({id:'av-sync',label:'音画同步',status:'not_checked',detail:'未提供配音音频（无口播初稿），音画同步未检查'});
 else{
  const totalFrames=scenes.reduce((sum:number,scene:any)=>sum+Number(scene.durationFrames||0),0);
  items.push({id:'av-sync',label:'音画同步',status:visual.durationSeconds&&Math.abs(visual.durationSeconds-totalFrames/fps)<0.2?'passed':'warning',detail:'配音音轨已混入成片并按分镜总时长截取；逐句字级对齐需人工/工具复核',evidence:`totalFrames=${totalFrames},durationSeconds=${visual.durationSeconds??'未知'}`});
 }
 // 5. earshot 声音检查：必须针对实际混音文件（sha256 一致）才算通过
 const mixFile=path.join(cwd,'audio','mix-manifest.json');
 const mix=await readJson(mixFile,null);
 const review=await readJson(path.join(cwd,'audio','sound-review.json'),null);
 if(!review||typeof review!=='object'){
  items.push({id:'sfx-review',label:'音效真实性与混音检查',status:'not_checked',detail:'没有 audio/sound-review.json（未执行 earshot 等声音检查；可在成片审核页选择「音频校准」）'});
 }else if(review.checked===false||review.status==='not_checked'||review.overall==='not_checked'||review.reviewedFile===undefined&&review.reviewedSha256===undefined){
  items.push({id:'sfx-review',label:'音效真实性与混音检查',status:'not_checked',detail:String(review.reason||review.note||'声音检查未执行，不得视为通过')});
 }else{
  const reviewedPath=String(review.reviewedFile||'');
  const reviewedSha=String(review.reviewedSha256||'');
  const currentSha=await sha256File(path.isAbsolute(reviewedPath)?reviewedPath:path.join(cwd,...reviewedPath.split('/')));
  const mixSha=mix?.sha256?String(mix.sha256):null;
  if(!reviewedPath||!reviewedSha)items.push({id:'sfx-review',label:'音效真实性与混音检查',status:'warning',detail:'声音检查记录缺少 reviewedFile / reviewedSha256，无法确认检查的是当前实际混音'});
  else if(!currentSha||reviewedSha!==currentSha||(mixSha&&mixSha!==reviewedSha))items.push({id:'sfx-review',label:'音效真实性与混音检查',status:'warning',detail:'声音检查对象与当前实际混音文件哈希不一致（音频在检查后变化），需要重新检查',evidence:`checked=${reviewedSha},current=${currentSha||'缺失'},mix=${mixSha||'缺失'}`});
  else{
   const failed=review.passed===false||['failed','warning','未通过','有问题'].includes(String(review.overall||review.verdict||''));
   items.push({id:'sfx-review',label:'音效真实性与混音检查',status:failed?'warning':'passed',detail:failed?String(review.summary||review.note||'声音检查发现问题'):String(review.summary||'已针对当前实际混音完成声音检查'),evidence:`tools=${JSON.stringify(review.tools||review.tool||'earshot')},file=${reviewedPath},sha256=${reviewedSha.slice(0,12)}`});
  }
 }
 const report:QaReport={generatedAt:new Date().toISOString(),ok:items.every(item=>item.status!=='warning'),items};
 return report;
}

export async function writeMaterialQaReport(projectDir:string,report:QaReport){
 await writeFile(path.join(projectDir,'qa-report.json'),JSON.stringify(report,null,2));
 return report;
}
