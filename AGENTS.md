# AI Video Studio

- 工作台在 apps/web，控制器在 apps/server，共享协议与渲染器在 packages。
- 项目产物在 projects/<id>，审批与队列数据库在 data/studio.db。
- 工作流不得依赖具体 Agent、模型或 Skill；通过注册表和统一协议调用。
- AI 生成任务只能写当前任务工作目录，禁止修改控制代码、数据库和审批记录。
- 分镜和首镜必须由用户审核后才能正式制作；成片必须由用户审核后才能高清导出。
- 返修必须失效相应审批，不能代替用户批准，也不能把测试替身产物描述为真实 AI 验证。
- 变更运行 npm test、npm run build、npm run typecheck；按实际情况报告阻塞和缺失。
