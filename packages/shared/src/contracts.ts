import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import path from 'node:path';
export const stages=['plan','keyframes','storyboard','production','export'];
export function assert(ok,message){if(!ok)throw new Error(message)}
export const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// "16:9" → 16/9. Invalid values return null so callers can reject them up front.
export function aspectRatio(aspect:string){
 const match=/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(aspect||'').trim());
 if(!match)return null;
 const width=Number(match[1]),height=Number(match[2]);
 return width>0&&height>0?width/height:null;
}
// An artifact's width/height must match the project's chosen screen ratio.
export function aspectWarning(aspect:string|undefined,artifact:any):string|null{
 const expected=aspectRatio(aspect||'');
 if(!expected||!artifact?.width||!artifact?.height)return null;
 const actual=artifact.width/artifact.height;
 if(Math.abs(actual-expected)<=.01)return null;
 return `产物画幅 ${artifact.width}×${artifact.height} 与项目画面比例 ${aspect} 不一致（按 Skill 实际产物继续，仅提示）`;
}
// Kept for callers that only want a non-blocking check.
export function assertAspect(aspect:string|undefined,artifact:any){
 return aspectWarning(aspect,artifact);
}
// CLI transcripts are incomplete, so missing read events cannot prove a Skill
// file was not opened. Keep the existence check and report read evidence without
// turning a best-effort observation into a workflow failure.
// Platform files injected into every task work directory. They are not Skill
// resources, but Agents sometimes list them in skillSources; accept them when
// the real file exists in the task workspace (roots last entry).
const workspaceFiles=new Set(['motion-registry.json','asset-manifest.json','creative-plan.json','creative-script.json','plan.json','approved-plan.json','approved-storyboard.json','found-assets.json','agent-transcript.log','asset-finder.mjs','asset-finder.json']);
export function verifySkillSources({claimed,observed,roots}:{claimed:string[];observed?:string[];roots:string[]}){
 const norm=(value:string)=>value.replace(/\\/g,'/');
 const seen=new Set((observed||[]).map(norm));
 const missing:string[]=[];
 const absent:string[]=[];
 const workspaceRoot=roots.at(-1);
 for(const source of claimed){
  const relative=norm(source).replace(/^\.?\//,'');
  const candidates=[...roots.map(root=>norm(path.join(root,relative))),norm(source)];
  const base=path.basename(norm(source));
  const workspaceFile=workspaceRoot&&workspaceFiles.has(base)?norm(path.join(workspaceRoot,base)):null;
  if(workspaceFile&&!candidates.includes(workspaceFile))candidates.push(workspaceFile);
  const existing=candidates.find(candidate=>existsSync(candidate));
  // Source existence is advisory: the Agent may cite a resource path that is
  // named differently or only available in its environment. Do not abort the
  // plan; record it so the user sees the gap at review.
  if(!existing){absent.push(source);continue}
  // Bare filenames (SKILL.md) must match the resolved file, otherwise another
  // Skill's SKILL.md could satisfy the evidence check.
  const matched=[...seen].some(entry=>entry===norm(source)||entry===norm(existing)||(relative.includes('/')&&entry.endsWith('/'+relative)));
  if(!matched)missing.push(source);
 }
 const absentNote=absent.length?`以下 Skill 资源未在本地找到（已保留记录，不阻断方案）：${absent.join('、')}`:'';
 if(!observed)return absent.length?{existence:'warning',readEvidence:absentNote,missing:absent}:{existence:'passed',readEvidence:'未记录（该执行器不提供读取记录）'};
 const parts=[absentNote,missing.length?`运行记录未能核实 ${missing.length} 项读取：${missing.join('、')}`:''].filter(Boolean);
 if(parts.length)return {existence:absent.length?'warning':'passed',readEvidence:parts.join('；'),...(absent.length?{missing:absent}:{})};
 return {existence:'passed',readEvidence:`${claimed.length} 项全部在运行记录中找到`};
}
// The plan is the platform-facing review record. Skills own their creative
// workflow and output shape, so this only enforces the invariants the platform
// actually consumes downstream (stable scene ids, a renderable plan object).
// Everything else is filled with display defaults instead of rejecting a
// Skill-native artifact for not matching one template.
export function validatePlan(plan){
 assert(plan&&typeof plan==='object'&&!Array.isArray(plan),'方案必须是对象');
 if(!Array.isArray(plan.scenes))plan.scenes=[];
 if(!plan.understanding||typeof plan.understanding!=='object'||Array.isArray(plan.understanding))plan.understanding={};
 if(typeof plan.understanding.summary!=='string')plan.understanding.summary=String(plan.understanding.summary??'');
 if(plan.understanding.narrationAsset!==undefined&&typeof plan.understanding.narrationAsset!=='string')plan.understanding.narrationAsset=String(plan.understanding.narrationAsset);
 if(!plan.style||typeof plan.style!=='object'||Array.isArray(plan.style))plan.style={};
 if(typeof plan.style.direction!=='string')plan.style.direction=String(plan.style.direction??'');
 const ids=new Set();
 let auto=0;
 plan.scenes=plan.scenes.filter((scene:any)=>scene&&typeof scene==='object'&&!Array.isArray(scene));
 for(const scene of plan.scenes){
  if(typeof scene.id!=='string'||!scene.id){do{auto++}while(ids.has(`s${auto}`));scene.id=`s${auto}`}
  if(ids.has(scene.id)){let n=2;let candidate=`${scene.id}-${n}`;while(ids.has(candidate))candidate=`${scene.id}-${++n}`;scene.originalId=scene.id;scene.id=candidate}
  ids.add(scene.id);
  if(scene.purpose!==undefined&&typeof scene.purpose!=='string')scene.purpose=String(scene.purpose);
  if(scene.narration!==undefined&&typeof scene.narration!=='string')scene.narration=String(scene.narration);
  if(scene.visual!==undefined&&typeof scene.visual!=='string')scene.visual=String(scene.visual);
  if(scene.durationSeconds!==undefined&&(!Number.isFinite(Number(scene.durationSeconds))||Number(scene.durationSeconds)<=0))scene.durationSeconds=undefined;
  if(scene.durationSeconds!==undefined)scene.durationSeconds=Number(scene.durationSeconds);
  if(scene.motion!==undefined&&!Array.isArray(scene.motion))scene.motion=[];
 }
 if(!Array.isArray(plan.skillSources))plan.skillSources=[];
 if(plan.openQuestions!==undefined&&!Array.isArray(plan.openQuestions))plan.openQuestions=[];
 return plan;
}
// What the user approved: the plan minus per-scene implementation descriptions
// (how a shot is animated/laid out). Editing a visual description alone must not
// invalidate an approval or become a contract; the actual render artifact hash
// covers what the film really looks like.
export function planDecision(plan){
 if(!plan||typeof plan!=='object'||Array.isArray(plan))return plan;
 const copy=JSON.parse(JSON.stringify(plan));
 if(Array.isArray(copy.scenes))copy.scenes=copy.scenes.map((scene:any)=>{
  if(!scene||typeof scene!=='object'||Array.isArray(scene))return scene;
  const {visual:_visual,motion:_motion,...rest}=scene;return rest;
 });
 return copy;
}
// The contract fields the platform consumes for review and for carrying a
// decision into later stages. Skill-native extras stay in the stored plan for
// audit but are not forwarded to production as instructions.
export function planContract(plan){
 if(!plan||typeof plan!=='object'||Array.isArray(plan))return plan;
 const scenes=Array.isArray(plan.scenes)?plan.scenes.filter((scene:any)=>scene&&typeof scene==='object'&&!Array.isArray(scene)).map((scene:any)=>{
  const out:any={id:scene.id,purpose:scene.purpose??'',narration:scene.narration??'',assets:Array.isArray(scene.assets)?scene.assets:[]};
  if(scene.durationSeconds!==undefined)out.durationSeconds=scene.durationSeconds;
  if(Array.isArray(scene.assetRefs))out.assetRefs=scene.assetRefs;
  if(scene.referenceShift)out.referenceShift=scene.referenceShift;
  return out;
 }):[];
 const view:any={
  schemaVersion:plan.schemaVersion??2,
  understanding:{summary:plan.understanding?.summary??'',...(plan.understanding?.narrationAsset?{narrationAsset:plan.understanding.narrationAsset}:{})},
  style:{direction:plan.style?.direction??''},
  assets:{existing:Array.isArray(plan.assets?.existing)?plan.assets.existing:[],needs:Array.isArray(plan.assets?.needs)?plan.assets.needs:[]},
  scenes,
  skillSources:Array.isArray(plan.skillSources)?plan.skillSources:[],
 };
 if(plan.script!==undefined)view.script=plan.script;
 if(Array.isArray(plan.openQuestions)&&plan.openQuestions.length)view.openQuestions=plan.openQuestions;
 return view;
}
// The creative script is a Skill-owned dynamic document. The platform only
// needs a JSON object it can show and carry between stages; every field shape
// (paragraphs, sentences, onScreen, materials, Skill extras) is optional.
export function validateScript(script){
 assert(script&&typeof script==='object'&&!Array.isArray(script),'创作脚本必须是对象');
 if(script.paragraphs!==undefined&&!Array.isArray(script.paragraphs))script.paragraphs=[];
 if(script.sentences!==undefined&&!Array.isArray(script.sentences))script.sentences=[];
 return script;
}
// The recording's real spoken content is immutable once a script is derived
// from real narration/subtitle material; visual expression fields stay open.
export function mergeLockedNarration(previous,incoming){
 const prev=previous&&typeof previous==='object'?previous:{};
 const next=incoming&&typeof incoming==='object'&&!Array.isArray(incoming)?incoming:{};
 let changed=false;
 for(const key of ['source','format'])if(prev[key]!==undefined&&next[key]!==prev[key]){next[key]=prev[key];changed=true}
 if(prev.text!==undefined&&next.text!==prev.text){next.text=prev.text;changed=true}
 if(Array.isArray(prev.sentences)){
  if(!Array.isArray(next.sentences)||next.sentences.length!==prev.sentences.length){
   next.sentences=prev.sentences.map(sentence=>({...sentence}));changed=true;
  }else{
   next.sentences=prev.sentences.map((before,index)=>{
    const after=next.sentences[index]&&typeof next.sentences[index]==='object'?next.sentences[index]:{};
    const merged={...after,text:before.text};
    if(after.text!==before.text)changed=true;
    for(const key of ['startSeconds','endSeconds']){
     if(before[key]!==undefined){if(after[key]!==before[key])changed=true;merged[key]=before[key]}
    }
    return merged;
   });
  }
 }
 if(Array.isArray(prev.paragraphs)){
  const incomingParas=Array.isArray(next.paragraphs)?next.paragraphs:[];
  const used=new Set();
  if(!Array.isArray(next.paragraphs)||next.paragraphs.length!==prev.paragraphs.length)changed=true;
  const merged=prev.paragraphs.map((before,index)=>{
   let match=incomingParas.findIndex((item,at)=>!used.has(at)&&item&&typeof item==='object'&&((before.id&&item.id===before.id)||(before.sceneId&&item.sceneId===before.sceneId)));
   if(match<0&&index<incomingParas.length&&!used.has(index)&&incomingParas[index]&&typeof incomingParas[index]==='object')match=index;
   if(match<0)match=incomingParas.findIndex((_item,at)=>!used.has(at));
   const after=match>=0&&incomingParas[match]&&typeof incomingParas[match]==='object'?incomingParas[match]:{};
   if(match>=0)used.add(match);
   const out={...after,narration:before.narration};
   if(after.narration!==before.narration)changed=true;
   for(const key of ['startSeconds','endSeconds']){
    if(before[key]!==undefined){if(after[key]!==before[key])changed=true;out[key]=before[key]}
   }
   return out;
  });
  // Extra narration written by an agent cannot invent spoken content for an
  // existing recording; purely visual paragraphs (empty narration) may remain.
  for(const [index,item] of incomingParas.entries()){
   if(used.has(index))continue;
   if(!item||typeof item!=='object'||!String(item.narration||'').trim())merged.push(item);
   else changed=true;
  }
  next.paragraphs=merged;
 }
 return {script:next,changed};
}
export function scriptNarrationChanged(previous,incoming){
 if(!previous)return false;
 if(previous.text!==undefined&&previous.text!==incoming?.text)return true;
 if(Array.isArray(previous.sentences)){
  if(!Array.isArray(incoming?.sentences)||incoming.sentences.length!==previous.sentences.length)return true;
  for(let i=0;i<previous.sentences.length;i++){
   const before=previous.sentences[i],after=incoming.sentences[i]||{};
   if(before.text!==after.text)return true;
   for(const key of ['startSeconds','endSeconds'])if(before[key]!==undefined&&before[key]!==after[key])return true;
  }
 }
 if(Array.isArray(previous.paragraphs)){
  if(!Array.isArray(incoming?.paragraphs)||incoming.paragraphs.length!==previous.paragraphs.length)return true;
  for(let i=0;i<previous.paragraphs.length;i++){
   const before=previous.paragraphs[i],after=incoming.paragraphs[i]||{};
   if(before.narration!==after.narration)return true;
   for(const key of ['startSeconds','endSeconds'])if(before[key]!==undefined&&before[key]!==after[key])return true;
  }
 }
 return false;
}
// The creative plan review record. Skills decide how to plan; the platform
// only needs stable scene and need ids plus well-formed user-supplied links.
// Missing or Skill-specific fields are defaulted for the review UI, never
// rejected, so a Skill can keep its own native plan structure.
export function validateCreativePlan(plan){
 validatePlan(plan);
 if(!plan.assets||typeof plan.assets!=='object'||Array.isArray(plan.assets))plan.assets={};
 if(!Array.isArray(plan.assets.existing))plan.assets.existing=[];
 plan.assets.existing=plan.assets.existing.filter((item:any)=>typeof item==='string');
 if(!Array.isArray(plan.assets.needs))plan.assets.needs=[];
 const needIds=new Set();
 const needs:any[]=[];
 let auto=0;
 for(const need of plan.assets.needs){
  if(!need||typeof need!=='object'||Array.isArray(need))continue;
  if(typeof need.id!=='string'||!need.id){do{auto++}while(needIds.has(`n${auto}`));need.id=`n${auto}`}
  if(needIds.has(need.id)){let n=2;let candidate=`${need.id}-${n}`;while(needIds.has(candidate))candidate=`${need.id}-${++n}`;need.originalId=need.id;need.id=candidate}
  needIds.add(need.id);
  if(typeof need.kind!=='string'||!need.kind)need.kind='document';
  if(typeof need.description!=='string')need.description=String(need.description??'');
  if(typeof need.purpose!=='string')need.purpose=String(need.purpose??'');
  if(!Array.isArray(need.scenes))need.scenes=[];
  if(typeof need.status!=='string'||!need.status)need.status='to_retrieve';
  if(need.supplied!==undefined){
   if(!need.supplied||typeof need.supplied!=='object'||Array.isArray(need.supplied)){delete need.supplied}
   else if(need.supplied.urls!==undefined){
    // Drop unsafe links instead of failing the stage; downloads validate again.
    need.supplied.urls=Array.isArray(need.supplied.urls)?need.supplied.urls.filter((url:any)=>typeof url==='string'&&/^https?:\/\//.test(url)):[];
   }
  }
  needs.push(need);
 }
 plan.assets.needs=needs;
 if(plan.script!==undefined&&(!plan.script||typeof plan.script!=='object'||Array.isArray(plan.script)))delete plan.script;
 if(plan.script!==undefined)validateScript(plan.script);
 return plan;
}
// What the plan promised versus what actually exists on disk. This runs when
// planning finishes so PLAN_REVIEW never shows invented files as finished work.
export function checkPlanAssetReality(plan,{assetIds,dirs=[]}:{assetIds:string[];dirs:string[]}){
 const existing=new Set(assetIds),problems:string[]=[];
 for(const scene of plan.scenes){
  for(const asset of scene.assets||[]){
   const onDisk=dirs.some(dir=>existsSync(path.join(dir,asset)));
   if(!existing.has(asset)&&!onDisk)problems.push(`${scene.id} 引用的素材既不在素材清单也不在工作目录：${asset}`);
   if(onDisk&&!existing.has(asset))problems.push(`${scene.id} 引用了工作目录中未经分析的素材：${asset}`);
  }
 }
 return problems;
}
// The platform-facing storyboard. Only what renderers and review actually
// need is enforced: valid canvas size, stable scene ids and a continuous
// frame timeline. Everything is prompt wording that a Skill may omit.
export function validateArtifact(a,_stage){
 assert(a&&typeof a==='object'&&!Array.isArray(a),'产物必须是对象');
 // Fill renderable defaults instead of rejecting a Skill-native shape. The
 // platform warns at review; it does not block the film over metadata.
 if(!(Number.isInteger(a.fps)&&a.fps>0&&a.fps<=60))a.fps=30;
 for(const key of ['width','height'])if(!(Number.isInteger(a[key])&&a[key]>0&&a[key]<=3840))a[key]=key==='width'?1920:1080;
 if(!Array.isArray(a.scenes))a.scenes=[];
 const ids=new Set();let auto=0;let end=0;
 const clean:any[]=[];
 for(const input of a.scenes){
  if(!input||typeof input!=='object'||Array.isArray(input))continue;
  const s=input;
  if(typeof s.id!=='string'||!s.id){do{auto++}while(ids.has(`s${auto}`));s.id=`s${auto}`}
  if(ids.has(s.id)){let n=2;let candidate=`${s.id}-${n}`;while(ids.has(candidate))candidate=`${s.id}-${++n}`;s.originalId=s.id;s.id=candidate}
  ids.add(s.id);
  if(!Number.isInteger(s.durationFrames)||s.durationFrames<=0)s.durationFrames=Math.max(1,Math.round((Number(s.durationSeconds)||0)*a.fps)||Math.round(30*1));
  // Re-derive a continuous timeline from each scene's duration instead of
  // rejecting overlapping/missing startFrame metadata.
  s.startFrame=end;
  end+=s.durationFrames;
  if(typeof s.narration!=='string')s.narration=String(s.narration??'');
  if(typeof s.design!=='string')s.design=String(s.design??'');
  if(!Array.isArray(s.assets))s.assets=[];
  if(s.assetRequests!==undefined&&!Array.isArray(s.assetRequests))s.assetRequests=[];
  if(s.motionRefs!==undefined&&!Array.isArray(s.motionRefs))s.motionRefs=[];
  if(s.keyframes!==undefined){
   if(!Array.isArray(s.keyframes))s.keyframes=[];
   s.keyframes=s.keyframes.filter((frame:any)=>{const p=typeof frame==='string'?frame:frame?.path;return typeof p==='string'&&p.trim()&&!p.startsWith('/')&&!p.split(/[\\/]/).includes('..')});
  }
  clean.push(s);
 }
 a.scenes=clean;
 if(a.entry!==undefined&&(typeof a.entry!=='string'||a.entry.startsWith('/')||a.entry.split(/[\\/]/).includes('..')))delete a.entry;
 if(a.compositionId!==undefined&&!(typeof a.compositionId==='string'&&a.compositionId.length>0))delete a.compositionId;
 if(a.shotbook!==undefined&&!(typeof a.shotbook==='string'&&a.shotbook.trim()&&!a.shotbook.startsWith('/')&&!a.shotbook.split(/[\\/]/).includes('..')))delete a.shotbook;
 return a;
}
// Version of a Skill directory that changes whenever its real content changes.
// mtime alone misses a re-copy; a re-packaged Skill keeps sizes but changes bytes.
export function skillFingerprint(root:string,files:string[]){
 const digest=createHash('sha256');
 for(const file of files.sort()){
  const full=path.join(root,file);
  try{digest.update(file).update('\0').update(readFileSync(full)).update('\0')}catch{digest.update(file).update('\0missing\0')}
 }
 return digest.digest('hex').slice(0,16);
}
