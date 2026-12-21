// 素材创作不使用任何外部 Skill：平台只提供阶段边界、适配产物契约、
// HTML/NMT 协议与交互协议，创作内容全部交给 LLM 本身的能力。
export const materialCreatePrompt=(task:any,resume=false)=>{
 const stage=task.stage||'plan';
 const reference=task.referenceSource||task.referenceBreakdown||task.referenceStudy
  ? '参考材料在 skills_producer/context/reference/（含 meta.json、cuts.json、transcript.json、frames/ 截帧；已有拆片时另有 reference-breakdown/ 文档）。只看做法、结构、节奏，不把原片画面/文字/声音放进成片。'
  : '没有参考：直接以用户提供的素材（口播、字幕、图片、视频、文稿，位于 public/assets/ 与素材清单）和文字需求创作；不需要也不要去寻找参考视频或拆片，不要读取其他项目充当参考，不要因为缺少参考而停顿或向用户索要参考。';
 const feedback=Array.isArray(task.feedback)&&task.feedback.length
  ? '\n本次修改请求：\n'+task.feedback.map((entry:any)=>`- ${entry.sceneId?`镜头 ${entry.sceneId}：`:''}${entry.text||''}${entry.scriptParagraph?.instruction?`（脚本段落 ${Number(entry.scriptParagraph.index)+1}：${entry.scriptParagraph.instruction}）`:''}`).join('\n')
  : '';
 const stageBoundary=stage==='audio-review'
  ? '阶段边界：成片后的可选音频校准。平台已从当前成片抽出实际混音（路径见任务上下文 mixManifest），请按 sound-tools.json 的 review 角色工具（默认 earshot）针对这份实际混音做声音检查，并把检查对象（实际混音文件相对路径与 sha256）、工具/版本、实际命令、测量结果与结论写入 audio/sound-review.json；只有确认有必要时才修正声音 cue/音效参数（或必要的画面事件），不要改写无关镜头。若平台因你的修改重新合成了成片，请针对新的 mixManifest 重新检查并更新 sound-review.json；没有新问题就不要继续改文件。'
  : stage==='production'
  ? '阶段边界：成片制作与质检。平台已按缓存渲染成片预览与混音并完成确定性质检（路径见任务上下文 mixManifest）。本阶段不自动运行 earshot：音频校准由用户在成片审核页选择触发，初稿与局部更新阶段不要运行 earshot，也不要写 audio/sound-review.json。'
   : stage==='draft-update'
   ? '阶段边界：局部更新。只修改本次请求影响的内容（对应脚本段落、镜头 HTML/依赖、字幕/动效、声音 cue），其余镜头保持不变；保持可打开的实时预览。'
   : '阶段边界：一次生成完整初稿，不中途停下来等确认。只有确实缺少无法决定的必要信息时，才把缺口写进素材需求与问题清单；不要使用交互协议暂停。';
 return [
  resume?'继续当前项目会话；沿用已有成果，只处理本轮变更，不要重读或重写无关内容。':'你是平台内置的素材创作执行器。',
  stageBoundary,
  task.brief?`用户需求：${task.brief}`:'',
  reference,
  feedback.trim(),
  `适配产物（路径相对项目工作目录；平台只消费这些）：
- creative-plan.json：schemaVersion 2；understanding{summary,narrationAsset?}、style{direction}、assets{existing[],needs[{id,kind,description,purpose,scenes,status}]}、scenes[{id,purpose,narration,durationSeconds,assets,soundEvents?}]、skillSources[]（可写空数组）；可选 script 与自定义字段。understanding.narrationAsset 写用户真实口播在工程内的相对路径（如 public/assets/.../full.wav）；平台会自动把它作为 voice 音轨加入 NMT 混音，无需自己在 nmt.audioTracks 重复声明，也不要为了口播去改 audioTracks。
- creative-script.json：持续演进的脚本；paragraphs[{id,narration,startSeconds?,endSeconds?,sceneId,onScreen?,visualIntent?,materials?}]；已有配音/字幕的口播原文与时间不可改。
- storyboard.json：schemaVersion 1；fps/width/height 与项目画幅一致；scenes[{id,startFrame,durationFrames,narration,design,assets,soundEvents?}]，时间轴连续。
- studio-artifacts.json：{"engine":"nmt","storyboard":"storyboard.json","nmt":{"entry":"index.html","scenes":{"<sceneId>":{"entry":"shots/<sceneId>.html","dependencies":["..."]}},"audioTracks":[]}}。每个分镜镜头必须有独立入口与显式依赖；不写 motionBlurSamples（平台固定每帧只截图一次）。
- 可运行示例：skills_producer/context/scaffold/ 是一个最小可通过的 2 镜 NMT 工程（creative-plan.json、creative-script.json、storyboard.json、studio-artifacts.json、index.html、shots/s1.html、shots/s2.html）。可以直接复制到工作目录后按用户素材改写；它已符合下面所有契约与页面协议。
- 自检（写完初稿立即运行）：node skills_producer/context/check-material-draft.mjs 。它按平台实际收集/渲染规则检查上面的文件、镜头时间轴、每镜入口、依赖文件与音效引用；有「错误」必须修正，直到输出「通过」。
- HTML/NMT 页面协议：每镜页面提供 window.ready Promise、window.renderAt(t 秒) 完整设置该时刻画面、window.CUES=[{id,localFrame}]（如有动作事件）；renderAt 可乱序重复调用且结果一致；固定随机种子；禁止真实时钟/setInterval 驱动画面；禁止未固定外链；字幕、动效都在所属镜头页面或依赖里。
- 素材：用户素材在 public/assets/ 与 skills_producer/context/asset-manifest.json；文件引用用工程内真实相对路径；缺失素材写进 assets.needs 与问题清单，不编造路径。
- 声音：先读 skills_producer/context/sound-tools.json 与 sound-library.json，以及项目 audio/sfx-index.json（共享音效资源池，audio/sfx/ 下只存一份文件）。已有合适音效直接复用（cue 用 sfxId 引用）；确无候选才按注册表调用可用工具生成并登记来源/授权/参数到 audio/sfx-index.json。sound-plan.json 记录事件意图（id,sceneId,eventId,plannedFrame,sfxId或file,description,source）；\`audio/sound-review.json\` 只在成片后的「音频校准」阶段写入，记录检查对象（实际混音文件相对路径与 sha256）、工具/命令/结果；初稿与局部更新阶段不要运行 earshot、不要写 sound-review 冒充通过；earshot 等工具不可用或未运行时写「未检查」，不得写成通过。
- draft-issues.json：{"issues":[{"kind":"asset|reference|visual|sound|script|other","sceneId":"可选","message":"..."}]}，列出遗留问题与缺口供用户审稿。
- 参考分析：有参考时写 reference-analysis.json（口播/镜头/字幕要点、动效与节奏、视觉风格、可借鉴之处）。
- 问题清单必须包含：未提供配音时的配音缺口（无口播初稿，requireAudio 为 false）。
只写当前项目工作目录；禁止修改平台控制代码、数据库、审批记录、tools 安装目录。`,
  `工作方式：直接依据 public/assets/ 里的用户素材与口播开始创作，不要先研究其他项目、拆片或平台源码。先落盘可运行的最小初稿（creative-plan.json、creative-script.json、storyboard.json、studio-artifacts.json 与每镜 HTML），运行自检通过后，再逐步完善画面与声音；契约以本任务书、任务上下文与自检脚本的输出为准。`,
  `任务上下文：${task.contextFile||'skills_producer/context/task.json'}。完成后简述实际修改与仍待确认的内容。`,
 ].filter(Boolean).join('\n');
};


export const materialPlanPrompt=(task:any)=>materialCreatePrompt(task,false);
export const materialResumePrompt=(task:any)=>materialCreatePrompt(task,true);

// 平台能力预检（不依赖外部 Skill）：本机需要的渲染/预处理工具。
import {access} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {browserPath} from '../../../renderer/src/engine.ts';
const execFileAsync=promisify(execFile);
const hasCommand=async(command:string,args:string[])=>{try{await execFileAsync(command,args,{timeout:8000});return true}catch{return false}};
export async function materialCapabilityCheck(){
 const notes:string[]=[];
 if(!await hasCommand('ffmpeg',['-version']))notes.push('缺少 ffmpeg：NMT 合成与音视频检查不可用');
 if(!await hasCommand('ffprobe',['-version']))notes.push('缺少 ffprobe：媒体检查不可用');
 if(!await hasCommand('python3',['--version']))notes.push('缺少 python3：参考视频预处理脚本不可用');
 try{await access(browserPath())}catch{notes.push('缺少可用 Chrome/Chromium：NMT 浏览器截图不可用')}
 return {id:'material-create',stages:['plan','production'],path:'platform',version:'1',capabilities:{workflow:true,visual_design:true,storyboard:true,asset_guidance:true,sound_design:true,native_editor:false},notes};
}
