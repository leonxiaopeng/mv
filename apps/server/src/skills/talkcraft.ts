import {access,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {run} from '../agents/process.ts';
import {assert,validateArtifact} from '../../../../packages/shared/src/contracts.ts';
export const skillRoot=process.env.TALKCRAFT_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft');
export const runtimeRequire=createRequire(path.join(skillRoot,'runtime/package.json'));
export class TalkcraftAdapter {
 id='video-talkcraft';
 async check(){await access(path.join(skillRoot,'SKILL.md'));for(const p of ['references/cinematography.md','references/taxonomy.md','template/cards'])await access(path.join(skillRoot,p));return {id:this.id,stages:['storyboard','production'],path:skillRoot}}
 async prepareTask(task){await this.check();return `读取 ${skillRoot}/SKILL.md，按当前阶段引用真实 references 和 template/cards 资源。你是创作执行器，外部程序管理审批；不要启动 Skill 自身工作台或改变流程状态。\n当前任务：${JSON.stringify(task)}\n只执行 ${task.stage} 阶段。storyboard 阶段先读取 public/assets 下整个素材文件夹（保留子目录），结合 Skill 的真实分析工具与规则分析音频内容、SRT、录屏、文稿和代码；目录扫描与 ffprobe 元信息不等于内容分析。自行识别主口播、背景音乐、音效和素材间关系，不要求用户逐文件指定用途。多个音频不能按文件顺序随意认定主口播，选定后在标准分镜中填写 narrationAsset 为清单中的精确相对路径（无口播时省略）。对无法识别的文件说明原因，不伪造分析结果。然后并输出完整分镜及首镜真实动画草稿，其他镜头可为明确标记的待制作画面；production 阶段严格按批准分镜实现全部镜头，保留原分镜 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变。复用真实 Talkcraft 配方并记录来源，不伪造素材或音频。\n可以使用 Skill 自身的 Remotion 工程结构，复用本目录已存在的工程与源码，禁止重新创建工作台。输出标准分镜 JSON（只做数据转换，不重新制作一份动画），并写 studio-artifacts.json 索引，格式 {storyboard:"原生输出目录/storyboard.json",remotion:{root:"原生输出目录/remotion",entry:"src/index.tsx",componentModule:"src/video.tsx",componentExport:"Video",compositionId:"Video"},preview:"原生输出目录/preview.mp4"}。所有路径都必须指向实际文件，preview 和 componentModule 可省略，已有 MP4 可直接索引；只有提供 componentModule 并命名导出纯视频组件才能接入实时 Player，index.tsx 仍注册同一个组件。也兼容根目录 artifact.json + src/index.tsx + src/video.tsx 形式。不要为了符合示例改造原生目录。，使用 registerRoot 和 Composition 注册 Video。产物格式：{schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:90,narration:'口播',design:'画面与动效设计',assets:[],implementation:{engine:'remotion',componentId:'Scene01'}}]}。时间轴连续，时长匹配口播。可使用 react、remotion 和共享 runtime 已有依赖；不得安装依赖。素材使用 public/assets 下的文件配合 staticFile。必须生成能真实播放的 Remotion 动画，不能用静态图冒充。不要导出最终 MP4，不要写工作目录之外的文件。最终只回复完成摘要。`;}
 validateOutput(result,stage){return validateArtifact(result,stage)}
}
