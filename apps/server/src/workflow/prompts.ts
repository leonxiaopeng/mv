// Platform-level prompt discipline shared by every creative stage.
// Every tool call re-sends accumulated history to the model. Large terminal
// dumps and base64 images dominate context, so keep them out of the session.
export const outputDiscipline=`\n【上下文效率】避免在终端整份回显 asset-manifest.json、全量素材清单、完整 Skill 文档或 base64 图片；需要时直接读取或过滤后查看。平台不限制你按所选 Skill 的需要读取 Skill 文档、参考图或原生产物。`;
// Source discipline: concrete on-screen facts must come from real material or
// the user. It does not dictate what a Skill should ask for, only that nothing
// unverified is presented as real evidence.
export const sourceDiscipline=`\n【事实来源纪律】画面中要呈现的具体命令、日志输出、代码片段、数据、原文引用或外部链接，如果既不能从项目真实素材（asset-manifest / found-assets）验证，也不能通过检索工具查到，必须在方案 assets.needs 中声明缺口，或通过统一交互协议请用户提供，不得自行编造后当作真实证据呈现。用户通过平台补充到 skills_producer/context/content-facts.json 的内容属于已确认事实，画面中涉及这些内容时必须原样使用，并在摘要中说明用在哪一镜。`;
// Platform-owned layout: agents must not invent parallel control trees or leave
// scratch scripts/contact sheets in the project root next to the real outputs.
export const workspaceGovernance=`\n【工作目录治理（平台硬性纪律）】
1. 流程、审批、版本和状态由平台管理：不要创建或写入 Skill 独立版的流程目录（00_本期控制/、01_稿件/、02_配音/、03_视觉设计/、04_素材/、05_制作工程/、06_审片与QA/、07_交付/）以及 state.json、HANDOFF.md、制作分段方案.md 等替代记录；平台用根目录的 creative-plan.json、creative-script.json、storyboard.json、studio-artifacts.json、out/qa/、output/ 以及 skills_producer/ 下的 Skill 原生产物承接对应内容。Skill 文档中的旧路径按这个映射理解，不要照搬。
2. 工作目录按用途分区（可见目录，不要隐藏）：
   - 根目录只放平台审核适配契约：creative-plan.json（下游阶段为已批准方案快照）、creative-script.json、storyboard.json（当前分镜输出）、studio-artifacts.json、remotion/（或适配器约定的原生工程根）；
   - skills_producer/ 放 Skill 要求/使用的产物：DESIGN.md、shotbook.md/json、design-keyframes/、ASSETS.md、REFERENCE.md、icons.json 等；
   - public/assets/ 放用户上传素材（保持原目录）；
   - skills_producer/context/ 放平台注入给 Skill 的只读上下文（asset-manifest.json、motion-registry.json、approved-storyboard.json、found-assets.json、asset-finder.mjs、asset-finder.json、content-facts.json、keyframes/）；
   - ai_runtime/ 放运行时日志与沙箱文件（agent-transcript.log、agent-final.txt、isolation.sb）；review/、previews/ 归平台审片。
3. 临时文件一律放 .studio-tmp/：一次性脚本（如 plates.py、parts.py、preview.cjs）、检查拼图（check.jpg、first-strip.jpg、总览.jpg 等）、试渲染 MP4、webpack/Remotion bundle、参考截图、审图 HTML 和草稿图片都写到 .studio-tmp/，任务结束后平台会自动删除；禁止散落在项目根、remotion/src 或其它目录。需要随成果保留的 QA 摘要/少量检查图只放 out/qa/。
4. 不要自建重复的输入副本：用户上传目录已由平台放到 public/assets/，不要另外复制成根目录的 images/、style/、video/、audio/；渲染工程需要的素材只放 public/assets/ 或原生工程的 public/assets/（可复制或保持引用）。
5. 平台注入的只读上下文统一放在 skills_producer/context/：asset-manifest.json、motion-registry.json、approved-storyboard.json（已批准分镜基线）、found-assets.json、asset-finder.mjs、asset-finder.json、content-facts.json；运行素材检索用 node skills_producer/context/asset-finder.mjs ...。下文提到这些平台上下文文件名时均指 skills_producer/context/ 下的文件，不要把它们复制到根目录；任务运行日志在 ai_runtime/。
6. 平台负责整片/单镜预览、版本快照与最终导出；Skill 要求的实际检查如需运行渲染，临时产物写入 .studio-tmp/。根目录遗留的一次性脚本、散落图片和 Skill 独立版控制目录会被工作目录审计记录并点名，不能当作交付物。不要写与当前阶段无关的文件或目录。`;
