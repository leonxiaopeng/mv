// Shared resources are available to every Skill, independently of its engine.
export function sharedToolsNote():string{
 return '共享资源（按需使用）：public/assets/，skills_producer/context/ 下的 asset-manifest.json、motion-registry.json、library-index.json、sound-tools.json、sound-library.json、asset-finder.mjs、page-capture.mjs、sfx-source.py（若存在）；共享运行时通过 STUDIO_RUNTIME_MODULES / NODE_PATH 提供，浏览器通过 CHROME_PATH 提供；Skill 可使用自己的依赖与工具；单个工具不可用时可用本机终端或 Skill 原生脚本继续。配音效先读 sound-tools.json：按注册表的可修改角色/偏好选择可用工具并读取 SKILL.md；脚本分镜可先规划音效，实际画面后校准事件帧，先检索复用音效库，无合适候选才生成；工具不可用则降级继续并报告，单镜修改仅更新相关音效；交片提供 cue 时间表、独立音轨与声音检查报告，未执行检查不得写通过。先查特效注册表，复用已有组件和参数，缺合适组件时按 Skill 制作需求记录候选。';
}
export const interactionProtocol='需要用户决定时，使用统一交互协议 {"interaction":{"type":"question|choice|clarification|approval|revision_request","question":"问题","options":[{"label":"选项","value":"值"}]},"summary":"进度"} 并暂停；也支持 questions 数组。平台已有审批由工作台处理。';
