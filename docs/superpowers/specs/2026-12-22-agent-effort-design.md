# Agent 思考程度（effort）可选配置

## 目标与背景
用户希望在界面里直接选择 Claude CLI 的思考程度（`--effort low/medium/high/xhigh/max`，或不指定、跟随 CLI 默认），并让 Codex 也支持同样的档位。当前 `claude-runner.ts` 只传 `--model`，项目实际总是以 CLI 默认 `high` 运行，长思考导致单轮等待很久。

## 范围
- 新建项目时在「执行器与模型」区域选择思考程度（可选）。
- 已有项目在工作台页面可修改思考程度，后续新任务生效。
- 同时支持 Claude 与 Codex。
- 留空/跟随默认时，行为与现在完全一致（不传参数）。

## 非目标
- 不改变 CLI 全局配置（`~/.claude/settings.json`、`~/.codex/config.toml`）。
- 不拦截/自动降级正在运行的任务。
- 不修改审批哈希与产物指纹（effort 属于执行参数，与 `model` 同级，不进入审批输入）。

## 设计
1. **配置存储**：项目 `config.creation.effort`，取值 `null`（跟随 CLI 默认）或 `'low' | 'medium' | 'high' | 'xhigh' | 'max'`。legacy 逐阶段 config 也兼容读取 `effort`。
2. **校验**：服务端在创建与更新时校验白名单，非法值明确报错。
3. **Claude 执行器**：`task.effort` 存在时在 `--model` 后追加 `--effort <level>`。
4. **Codex 执行器**：通过 app-server `turn/start` 的 `effort` 字段传递（schema 已确认 `TurnStartParams.effort`）。若该档位为 `max` 且当前模型不支持，由 Codex 自身按最近可用档位处理。
5. **会话恢复**：`saveAgentSession` / `resumeCandidate` 比较 effort，与 model 一样，切换档位时不恢复旧会话（换执行参数应新开会话），并在 workspace 已有文件基础上继续。
6. **任务上下文**：`task.json` 写入 `effort` 供执行器使用。
7. **界面**：
   - 创建页「执行器与模型」增加“思考程度”下拉：跟随 CLI 默认 / low / medium / high / xhigh / max，附简短说明（low 更快、high 更深入）。
   - 项目页显示当前 Agent/模型/思考程度，可在无活动任务时修改保存；修改后新任务生效。
8. **API**：项目页修改通过新操作 `creation/settings`（POST）更新 `config.creation.effort`（以及可选 model），拒绝在有运行/排队任务时修改，校验白名单。

## 测试
- 单测：effort 校验；Claude 参数包含 `--effort`；Codex `turn/start` 带 `effort`；切换 effort 不恢复旧会话。
- 集成：创建项目保存 effort；项目页修改 effort；非法值报错。

## 风险与回退
- 旧项目无 effort 字段时按 `null` 处理，完全兼容。
- 修改 effort 只影响后续任务，不影响已有审批与产物哈希。
