# 用户所选文件夹即项目工作目录

## 目标与背景
现在创建项目时浏览器上传素材到 `data/uploads/<文件夹>/`（一次拷贝），任务开始后又复制到 `projects/<id>/public/assets/`（二次拷贝），方案、脚本、预览和成片都产在 `projects/<id>/`，和用户素材分在两处。用户要的是：选中的本地文件夹就是工作目录，所有文件都在里面——原素材不动、不复制，平台产出的方案、脚本、关键帧、预览、成片也写在这里。

## 范围
- 创建页用服务端 `osascript` 原生对话框选目录，记绝对路径为项目 `workspace.path`（新字段 `externalWorkspace: true`）。
- agent 的 cwd、渲染、预览、审批产物全部落在该目录。
- 素材零拷贝：目录里的文件原地使用，`public/assets/...` 用符号链接指向同目录内的原文件（目标在 cwd 内，现有越界校验天然允许，无需放行外部根）。
- 平台新增素材（检索 `found/`、手动补充 `_manual/`）也写在该目录，符合用户选择。
- 旧项目（`data/uploads` + `projects/<name>`）保持原行为；`data/uploads` 只服务旧项目。

## 非目标
- 不改审批哈希规则：审批仍绑定产物与素材内容的 sha256。
- 不把控制数据（`data/studio.db`、审批/队列）放进用户目录。
- 不自动迁移旧项目到外部目录。

## 设计
1. **选择目录**：`POST /api/folders/pick` 调 `osascript -e 'choose folder'`，返回绝对路径或 `cancelled`；`POST /api/folders/scan` 返回文件计数与按类型统计（复用 `includeAsset`，忽略隐藏项、`node_modules`、`__MACOSX`，限制深度与数量）。
2. **创建项目**：请求带 `sourceDir`；服务端校验存在、可读、非符号链接越界，扫描生成 `assets`（`relativePath` 相对工作目录，如 `audio/voice.wav`；`path` 为绝对路径）。`sourceFolder` = 目录 basename，仅用于显示。
3. **工作目录**：`Workflow.projectDirFor(project)` 返回 `project.workspace.path`（外部目录）或 `projects/<name>`。创建时写 `workspace={folder,path,external:true}`。
4. **安全边界**：拒绝 `/`、用户主目录、仓库根、`data/`、`projects/` 本身；一个目录只允许一个未删除项目占用（其 `.studio/workspace.json` 里记录 projectId，不一致则拒绝）。
5. **运行时状态留在平台**：codex/claude 的隔离 home、`isolation.sb`、comp 渲染缓存统一在 `data/runtime/<projectId>/`。新增 `project.runtimeDir`，`job-runner` 算出后经 ctx 传给 agent runner 与渲染缓存，不再按 cwd 推断（否则会在用户目录旁生成 `.studio-runtime`）。
6. **素材链接**：`prepareAgentAssets` 对每个素材建立 `public/assets/<relativePath>` → `../../<relativePath>` 文件符号链接（幂等，清理失效项），不复制字节。agent 已有 cwd 读权限，沙箱阻止写 `data/`、`~/.codex`。
7. **素材只读核对**：任务结束时对 `user_initial` 素材重新指纹；与创建时不一致则在日志与本轮质量告警中明确标注「用户素材被改写」，审批哈希随之失效，不静默接受。
8. **删除项目**：只删平台自有子目录（`previews`、`output`、`.studio`、`.studio-tmp`、`.studio-home`、`.studio-cache`、`.studio-render`，以及仅含平台生成物时的 `public`），**永不删除用户目录本身或用户素材**；删除前以 `.studio/workspace.json` 确认归属。
9. **清理/生命周期**：`planLifecycle` 与 `applyLifecycle` 除 `projects/` 外，按数据库里带外部工作目录的项目逐个处理其平台自有子目录。
10. **迁移**：`migrateProjectDirectories` 跳过外部工作目录。
11. **界面**：创建页改为「选择素材文件夹 → 显示绝对路径 + 文件统计」，并明确提示产物会写入该目录；项目页显示工作目录、素材位于 `public/assets`（链接）与产物位置。移除上传进度与 `uploadFolder` 调用。
12. **文档**：更新 `AGENTS.md` 中「项目产物在 `projects/<id>`」一句，改为「新项目产物写入用户所选工作目录；运行态仍在 `data/runtime/<id>`，审批库仍在 `data/studio.db`」。

## 涉及文件
新增 `apps/server/src/assets/folder.ts`（选目录、扫描）。
`apps/server/src/index.ts`（目录路由、素材预览允许根、手动补充写入工作目录）、`assets/location.ts`、`routes/create-project.ts`、`routes/projects.ts`、`workflow/{machine,job-runner,project-ops,materials,found-assets,creative-context,context,lifecycle}.ts`、`artifacts/workspace.ts`、`library/cache.ts`、`agents/{codex-runner,claude-runner}.ts`、`apps/web/src/pages/CreateProject.tsx`、`apps/web/src/api/client.ts`、`AGENTS.md`。

## 测试
- 选目录/扫描：过滤规则、计数、取消。
- 创建：`sourceDir` 生成相对路径素材；拒绝危险目录、被占用目录、不可读目录。
- `projectDirFor` / `runtimeDir`：外部与旧项目两条路径。
- `prepareAgentAssets`：建立链接、不复制、重复执行幂等、移除失效链接。
- 采集/预览：素材链接可被收集与冻结，其他越界链接仍拒绝；素材被改写时指纹告警。
- 删除项目：用户目录与素材保留，平台子目录移除；旧项目删除行为不变。
- 现有 `shared-workdir`、`assets`、`artifacts`、`live-preview` 等测试保持通过；`AGENTS.md` 文档变更同步。

## 风险与回退
- 平台获得用户目录写权限：只写声明过的子目录与素材区，删除严格限定；拒绝危险目录。
- agent 可能通过链接改写原素材：结束时指纹核对并告警，审批随之失效。
- 外部目录被移动/改名：任务中素材报 unreadable，按现有规则不阻塞；项目仍指向旧路径并在界面提示。
- 回退：旧项目路径不变；新逻辑以 `externalWorkspace` 开关隔离。
