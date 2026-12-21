import path from 'node:path';

type ArtifactKind = 'native' | 'comp' | 'nmt' | 'any';

// Describe only the files the review desk consumes. Keep the creative method,
// project structure and tool selection in the installed Skill.
const planContract = 'creative-plan.json（schemaVersion 2；understanding{summary,narrationAsset?}、style{direction}、assets{existing,needs[]}、scenes[{id,purpose,narration,durationSeconds,assets,soundEvents?}]、skillSources[]；可选 script 与 Skill 原生字段）。';
const boardContract = 'storyboard.json（schemaVersion 1；fps/width/height、scenes[{id,startFrame,durationFrames,narration,design,assets,soundEvents?}]，镜头 ID 唯一，时间轴连续）。';
const nativeIndex = '{"storyboard":"storyboard.json","remotion":{"root":"工程目录","entry":"实际入口","componentModule":"实际组件模块（可选）","componentExport":"实际导出名（可选）","compositionId":"实际合成 ID"},"shotbook":"实际路径","motionSources":{}}';
const compIndex = '{"engine":"comp","storyboard":"storyboard.json","comp":"实际 comp.html 路径","audio":"实际音轨路径"}';

export function stageContract(task:any, kind:ArtifactKind='any') {
 if(task.renderTarget==='nmt'||task.template?.renderTarget==='nmt')kind='nmt';
 const stage=task.stage;
 if(stage==='conversation')return '平台阶段边界：创作对话协作阶段：处理用户反馈，将修改保存到当前原生产物及对应 creative-plan.json / creative-script.json，保留已有真实口播原文及时间。审批由平台记录。';
 if(stage==='plan')return '平台阶段边界：完成 Skill 的创作规划并提交方案审核。方案批准前暂停正式视频制作。适配产物：'+planContract+(kind==='comp'?' 方案保留概念与节拍表。':'');
 if(stage==='keyframes')return '平台阶段边界：完成分镜与关键帧设计，供后续首镜审核，整片制作待首镜批准。适配产物：'+boardContract+(kind==='native'?' SHOTBOOK 写在 Skill 原生位置并登记 shotbook 路径。':'');
 const goal=stage==='storyboard'
  ? '按已批准方案完成分镜与首镜实现，提交首镜预览审核。'
  : task.sceneId
   ? '单镜返修：落实指定镜头反馈，保留其他镜头。'
   : '按已批准方案完成整片所有镜头或返修，提交成片审核。';
 const htmlIndex='{"engine":"nmt","storyboard":"storyboard.json","nmt":{"entry":"index.html","scenes":{"s01":{"entry":"shots/s01.html","dependencies":[],"timeOrigin":"scene"}},"audioTracks":[]}}';
 const index=kind==='nmt'?htmlIndex:kind==='comp'?compIndex:kind==='native'?nativeIndex:nativeIndex+' 或 '+compIndex+' 或 {"engine":"timeline","storyboard":"storyboard.json","timeline":"timeline.json"}';
 return (kind==='nmt'?'【HTML 渲染目标】生成 HTML/CSS/JavaScript 工程，不依赖 Remotion；每镜独立入口便于局部缓存。页面提供 ready Promise、renderAt(t 秒) 和 CUES=[{id,localFrame}]；任意顺序 seek 必须得到一致画面。固定随机种子，预加载字体/图片/视频，禁止用真实时间或异步循环驱动画面；显式指定所有依赖文件。声音由 FFmpeg 合成，不在导出页面自动播放；不默认增加运动模糊采样。':'')+'平台阶段边界：'+goal+' 适配产物：'+boardContract+' studio-artifacts.json 索引原生文件：'+index+'。路径使用工程内实际相对路径，可选字段如 audio、shotbook 按实际产物填写。Skill 原生渲染与自检可正常运行，已有审核视频可在索引登记 preview。高清交付须经成片审批。'+(kind==='comp'?' 按 Skill 使用 render.py 生成草稿并完成其原生验收，登记 preview 与实际音轨 audio；高清 --final 由审批后的交付执行。':'');
}

export function skillTaskPrompt(task:any, root:string, kind:ArtifactKind='any', resume=false) {
 const source=path.join(root,'SKILL.md');
 const context=task.contextFile
  ? '任务信息及已确认选择：'+task.contextFile
  : '当前任务：'+JSON.stringify({...task,analysis:undefined,assetManifest:undefined,approvedPlan:undefined,approvedStoryboard:undefined,skillManifest:undefined,conversation:undefined,script:undefined});
 const htmlTarget=task.renderTarget==='nmt'||task.template?.renderTarget==='nmt';
 return [
  htmlTarget?'本任务显式选择 HTML 渲染目标：Skill 用于文案、分镜、设计与素材指导；其 Remotion 专属实现/导出要求由平台 HTML 协议替代，勿安装或调用 Remotion。':'',
  resume?'继续当前项目会话；沿用已有创作成果。':'请读取 '+source+'，按其原生流程、工具和目录完成用户需求。',
  resume?'Skill 入口：'+source:'',
  stageContract(task,kind),
  context,
 ].filter(Boolean).join('\n');
}
