# Agent 思考程度（effort）可选配置 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在创建页与已有项目页可选 Agent 思考程度（low/medium/high/xhigh/max 或跟随 CLI 默认），并让 Claude 与 Codex 执行器实际生效。

**Architecture:** 项目 `config.creation.effort` 存储档位（null=CLI 默认），经 `effectiveCreationConfig` → task → runner 传递；Claude 追加 `--effort`，Codex 在 `turn/start` 带 `effort`；已有项目用 `creation/settings` 操作修改。

**Tech Stack:** TypeScript（后端 Node http + SQLite，前端 React）、node:test。

**Spec:** `docs/superpowers/specs/2026-12-22-agent-effort-design.md`

## Global Constraints

- 允许值仅 `low` / `medium` / `high` / `xhigh` / `max`，或 null（跟随 CLI 默认）；非法值明确报错。
- effort 不进入审批哈希与产物指纹。
- 留空时行为与改动前一致（不向 CLI 传参数）。
- 运行或排队任务期间拒绝更新设置。

## Review Focus

- 旧项目无 `effort` 字段：按 null 处理，创建与执行均不报错。
- 切换 effort 后：不恢复旧会话（与切换 model 同样处理），在新任务从工作区文件继续。
- 无效档位（如 `ultra`、大小写混杂、空白）：创建/更新接口报清晰错误。
- 项目运行中尝试修改 effort：返回“已有任务正在执行”类错误，不改库。
- Claude 未配置 effort：传给 CLI 的参数不含 `--effort`。

---

### Task 1: 共享 effort 词表与校验

**Files:**
- Modify: `packages/shared/src/contracts.ts`
- Test: `test/agent-effort.test.mjs`

**Interfaces:**
- Produces: `agentEfforts: readonly string[]`；`normalizeAgentEffort(value:any): 'low'|'medium'|'high'|'xhigh'|'max'|null`（空/null/undefined→null；非法抛 Error 含“无效的思考程度”）

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAgentEffort,agentEfforts} from '../packages/shared/src/contracts.ts';
test('思考程度只接受 low/medium/high/xhigh/max 或留空',()=>{
 assert.deepEqual([...agentEfforts],['low','medium','high','xhigh','max']);
 for(const value of [undefined,null,'','  '])assert.equal(normalizeAgentEffort(value),null);
 assert.equal(normalizeAgentEffort(' LOW '),'low');
 assert.equal(normalizeAgentEffort('xhigh'),'xhigh');
 assert.throws(()=>normalizeAgentEffort('ultra'),/无效的思考程度/);
 assert.throws(()=>normalizeAgentEffort('persistent'),/无效的思考程度/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/agent-effort.test.mjs`
Expected: FAIL（导出不存在）

- [ ] **Step 3: Implement in `packages/shared/src/contracts.ts`**

```ts
export const agentEfforts=['low','medium','high','xhigh','max'] as const;
export function normalizeAgentEffort(value:any):string|null{
 if(value===undefined||value===null||String(value).trim()==='')return null;
 const text=String(value).trim().toLowerCase();
 if(!agentEfforts.includes(text as any))throw new Error(`无效的思考程度：${value}（可选 ${agentEfforts.join(' / ')}，或留空跟随 CLI 默认）`);
 return text;
}
```

- [ ] **Step 4: Run test** — `node --test test/agent-effort.test.mjs` PASS；commit：`feat: add agent effort vocabulary`

### Task 2: 项目配置存储、校验与更新

**Files:**
- Modify: `apps/server/src/workflow/project-ops.ts`（`create` 约 136-145 行；新增导出 `updateCreationSettings`）
- Modify: `apps/server/src/workflow/creative-context.ts`（`effectiveCreationConfig` 返回 `effort`）
- Modify: `apps/server/src/workflow/machine.ts`（暴露 `updateCreationSettings(id,input)`）
- Modify: `apps/server/src/routes/create-project.ts`（校验 effort）
- Modify: `apps/server/src/routes/projects.ts`（`case 'creation/settings'`）
- Test: `test/agent-effort.test.mjs`

**Interfaces:**
- `config.creation.effort: string|null`
- `effectiveCreationConfig(project,stage?).effort: string|null`
- `Workflow.updateCreationSettings(id:string, input:{effort?:any;model?:any}): {creation:any}`：无活动任务时更新；`effort` 走 `normalizeAgentEffort`；`model` 为字符串 trim 后最长 200，空转 null；不改审批哈希。

- [ ] **Step 1: Write failing tests**（在 `test/agent-effort.test.mjs` 追加）
  - `Workflow.create` 传入 `config.creation.effort:'low'` 后 `config.creation.effort==='low'`；传 `'ultra'` 时 reject；
  - 用 Store+Workflow 建项目（`workflow.create`），`updateCreationSettings(id,{effort:'medium'})` 后 `effectiveCreationConfig(store.get(id)).effort==='medium'`；
  - 存在 `status:'running'` job 时更新 reject `/已有任务正在执行/`；
  - legacy 项目（`config.creation` 无 effort，`config.plan.effort:'low'` 且 `legacyStageOverrides:true`）`effectiveCreationConfig` 返回 `'low'`。
- [ ] **Step 2: Run** — FAIL。
- [ ] **Step 3: Implement**：
  - `create`：`effort:normalizeAgentEffort(input.config?.creation?.effort??config.effort??config.production?.effort??config.plan?.effort)`，并逐阶段 `if(config[stage].effort===undefined&&config.creation.effort)config[stage].effort=config.creation.effort`。
  - `effectiveCreationConfig`：非 legacy 分支加 `effort:normalizeAgentEffort(creation.effort??null)`；legacy 分支加 `effort:normalizeAgentEffort(legacy.effort??null)`。
  - `updateCreationSettings`：`ctx.store.transaction`，断言无 queued/running job，`project.config.creation={...(project.config.creation||{}), ...(effort 提供时 {effort:normalizeAgentEffort(input.effort)}), ...(model 提供时 {model:...})}`，`ctx.store.save(project)`，返回 `{creation:effectiveCreationConfig(project)}`。
  - `create-project.ts`：`if(input.config?.creation&&'effort' in input.config.creation) input.config.creation.effort=normalizeAgentEffort(input.config.creation.effort)`。
  - `routes/projects.ts` case：`case 'creation/settings':result=workflow.updateCreationSettings(id,input);break`。
  - `machine.ts` 加方法委托。
- [ ] **Step 4: Run** — PASS；commit：`feat: persist and update project agent effort`

### Task 3: 执行器传递 effort

**Files:**
- Modify: `apps/server/src/agents/claude-runner.ts`（导出 `claudeEffortArgs(effort:any):string[]`；execute 在 `--model` 后追加）
- Modify: `apps/server/src/agents/codex-app-server.ts`（`start opts` 增加 `effort?:string`；`turn/start` params 有 effort 时带 `effort`）
- Modify: `apps/server/src/agents/codex-runner.ts`（`client.start({...effort:task.effort||undefined})`）
- Modify: `apps/server/src/workflow/creative-context.ts`（`writeTaskContext` 的 task 增加 `effort:config.effort||null`）
- Modify: `apps/server/src/workflow/creative-stage.ts`（`executeCreativeAgent` 调用 `agent.execute({..., model:config.model, effort:config.effort||null},...)`；`saveAgentSession` 存 `effort`；`resumeCandidate` effort 与 model 一样比较，不同则 null）
- Test: `test/agent-effort.test.mjs`、`test/activity.test.mjs`（Codex client 测试追加）

**Interfaces:**
- `claudeEffortArgs(effort)`：null/空→`[]`，合法档位→`['--effort', level]`。
- Codex `turn/start` params 含 `effort`（仅提供时）。

- [ ] **Step 1: Failing tests**
```js
import {claudeEffortArgs} from '../apps/server/src/agents/claude-runner.ts';
assert.deepEqual(claudeEffortArgs('low'),['--effort','low']);
assert.deepEqual(claudeEffortArgs(null),[]);
assert.deepEqual(claudeEffortArgs(''),[]);
```
Codex：`c.start({prompt:'p',cwd:'/w',effort:'medium'})` 握手后 `writes.at(-1).method==='turn/start'` 且 `params.effort==='medium'`；不传 effort 时无该字段。
以及会话：`Workflow` 或 `resumeCandidate` 行为——切换 effort 后 `job.sessionId` 不沿用旧会话（可在 workflow 中通过 agent 捕获 `task.effort` 与 sessionId 验证：首次 execute 返回 sessionId 并写 plan，retry 前 `updateCreationSettings` 改 effort，第二次 execute 收到 `task.sessionId===undefined` 且 `task.effort==='low'`；若 effort 未变则与现有 session-resume 测试一致）。
- [ ] **Step 2: Run** — FAIL。
- [ ] **Step 3: Implement** 上述文件。
- [ ] **Step 4: Run** `node --test test/agent-effort.test.mjs test/activity.test.mjs test/session-resume.test.mjs` — PASS；commit：`feat: pass agent effort to Claude and Codex`

### Task 4: 界面（创建页 + 已有项目页）

**Files:**
- Modify: `apps/web/src/pages/CreateProject.tsx`
- Modify: `apps/web/src/pages/ProjectReview.tsx`
- Test: `test/agent-effort.test.mjs`（源码断言 UI 使用 effort 与 creation/settings）

**Interfaces:**
- 创建页「执行器与模型」增加 `<select name="effort">` 选项：`""`（跟随 CLI 默认）、`low`、`medium`、`high`、`xhigh`、`max`；提交时 `config.creation.effort = effort || null`。
- 项目页增加设置区（标题旁或 ProjectProgress 上方）：显示 Agent/模型/`思考程度` select + 保存按钮，`action('creation/settings',{effort: draftEffort||null})`；有活动任务时禁用。

- [ ] **Step 1: Failing tests** — 读取两文件源码断言：CreateProject 含 `name="effort"`、`creation:{agent:agentId,model:model||null,effort:`；ProjectReview 含 `creation/settings` 与 effort select。
- [ ] **Step 2: Run** — FAIL。
- [ ] **Step 3: Implement UI**（`useEffect` 在 `p.creation?.effort` 变化时同步草稿值；保存成功提示或由 action 刷新）。
- [ ] **Step 4: Run tests + `npm run build` + `npm run typecheck`** — PASS；commit：`feat(web): choose agent effort in create and project pages`
