# 素材需求文字/链接补充 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 允许用户在方案审核页对 Skill 声明的 `assets.needs` 缺口直接补充文字或链接，把内容留痕并注入后续阶段上下文。

**Architecture:** 需求状态新增 `supplied`；项目级 `assetSupplies` 持久保存用户填写内容；新操作 `supplyNeed` 更新 need 并在方案存在时复用 `replan`；`creative-stage.ts` 把内容写入 `skills_producer/context/content-facts.json`，公共提示追加“事实来源纪律”；`AssetNeeds.tsx` 增加表单。

**Tech Stack:** Node >=22.18, TypeScript (tsc --noEmit), React + Vite, node:test.

**Spec:** `docs/superpowers/specs/2026-12-19-need-supplement-design.md`

## Global Constraints

- 不新增平台强制的 `contentNeeds` 清单字段，不修改任何 Skill 提示词、预设 `guidance` 或 Skill 目录。
- 不改变现有 provider 检索/上传链路与 `assets/needs` 路由行为。
- 链接只接受公开 http/https，复用 `apps/server/src/assets/providers/shared.ts` 的 `isAllowedDownloadUrl`。
- 变更后运行 `npm test`、`npm run build`、`npm run typecheck`。

## Review Focus

- 同一 need 重复提交：应覆盖原记录而非产生重复 `assetSupplies` 条目。
- 提交空内容：应清空 `supplied` 并恢复原状态。
- 方案重新规划后 need ID 变化：`content-facts.json` 仍应输出项目级 `assetSupplies` 全部记录，不依赖当前 plan 里是否还有该 ID。
- 无方案（plan 尚未生成）时提交：应更新 `project.assetNeeds` 并保存，不报错不触发 replan。
- `supplied` 的 need 不应再被素材策略弹窗计为待检索缺口。

---

### Task 1: 类型与方案校验

**Files:**
- Modify: `packages/shared/src/types.ts` (AssetNeed 接口)
- Modify: `packages/shared/src/contracts.ts` (`validateCreativePlan`)
- Test: `test/workflow.test.mjs` (在现有 `validateCreativePlan` 用例附近追加)

**Interfaces:**
- Produces: `NeedSupply {text?:string; urls?:string[]; note?:string; at:string}`；`AssetNeed.status` 增加 `'supplied'`；`AssetNeed.supplied?: NeedSupply`；`AssetNeedState` 继承该字段。

- [ ] **Step 1: 写失败测试**

在 `test/workflow.test.mjs` 的 validateCreativePlan 用例组中追加：

```js
test('validateCreativePlan 接受 supplied 状态与补充内容，拒绝非法链接',()=>{
 const base={schemaVersion:2,understanding:{summary:'x'},style:{direction:'x'},assets:{existing:[],needs:[{id:'n1',kind:'document',description:'安装命令',purpose:'s01 演示',scenes:['s01'],status:'to_retrieve'}]},scenes:[{id:'s01',purpose:'x',narration:'',visual:'x',assetRefs:['n1']}],skillSources:['SKILL.md']};
 const supplied={...base,assets:{existing:[],needs:[{...base.assets.needs[0],status:'supplied',supplied:{text:'npm i -g foo',urls:['https://github.com/a/b'],note:'README',at:'2026-12-19T00:00:00.000Z'}}]}};
 assert.equal(validateCreativePlan(supplied),supplied);
 assert.throws(()=>validateCreativePlan({...base,assets:{existing:[],needs:[{...base.assets.needs[0],status:'supplied',supplied:{text:'x',urls:['javascript:alert(1)'],at:'now'}}]}}),/补充链接/);
 assert.throws(()=>validateCreativePlan({...base,assets:{existing:[],needs:[{...base.assets.needs[0],status:'supplied',supplied:'text'}]}}),/补充内容/);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/workflow.test.mjs` — Expected: FAIL（`supplied` 状态无效）。

- [ ] **Step 3: 实现**

`packages/shared/src/types.ts`：

```ts
export interface NeedSupply {text?:string; urls?:string[]; note?:string; at:string}
// AssetNeed:
status:'existing'|'to_retrieve'|'to_generate'|'to_animate'|'unavailable'|'supplied';
supplied?:NeedSupply;
```

`packages/shared/src/contracts.ts` `validateCreativePlan`：状态枚举加入 `'supplied'`；若 `need.supplied!==undefined`，断言其为对象、`at` 为字符串、`text`/`note` 若存在须为字符串、`urls` 若存在须为字符串数组且每项匹配 `/^https?:\/\//`（错误消息含“补充链接”）；`supplied` 非对象时报“补充内容格式错误”。

- [ ] **Step 4: 运行通过**

Run: `node --test test/workflow.test.mjs` — Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts packages/shared/src/contracts.ts test/workflow.test.mjs
git commit -m "feat(shared): allow supplied content on plan asset needs"
```

---

### Task 2: supplyNeed 操作、路由与素材策略过滤

**Files:**
- Modify: `apps/server/src/workflow/project-ops.ts` (追加 `supplyNeed`)
- Modify: `apps/server/src/workflow/machine.ts` (导入并暴露 `supplyNeed`)
- Modify: `apps/server/src/routes/projects.ts` (`assets/needs` 后追加 `needs/supply`)
- Test: `test/need-supply.test.mjs`、`test/material-strategy.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `NeedSupply`。
- Produces: `supplyNeed(ctx, id, {needId, text?, urls?, note?}) => {needs, supplies, replanned:boolean}`；`Workflow.supplyNeed(id, input)`；`POST /api/projects/:id/needs/supply`。
- `project.assetSupplies: Array<{id,needId,needDescription,scenes,text?,urls?,note?,previousStatus,at}>`。

- [ ] **Step 1: 写失败测试**

新建 `test/need-supply.test.mjs`，参考 `test/material-strategy.test.mjs` 的 fixture（Store、Workflow、replacement agent、fixture skill、IndexedArtifactAdapter、renderer）。构造项目并手动设置 `project.assetNeeds` 与 `project.revisions.plan`（需含一条 `to_retrieve` need `n1`），保存后调用 `w.supplyNeed(...)`：

```js
// 用例 1：补充文字与链接
const result=w.supplyNeed(created.id,{needId:'n1',text:'npm install -g foo',urls:['https://github.com/example/foo'],note:'README'});
const saved=store.get(created.id);
const need=saved.assetNeeds.find(n=>n.id==='n1');
assert.equal(need.status,'supplied');
assert.equal(need.supplied.text,'npm install -g foo');
assert.deepEqual(need.supplied.urls,['https://github.com/example/foo']);
assert.equal(saved.revisions.plan.plan.assets.needs.find(n=>n.id==='n1').status,'supplied');
assert.equal(result.replanned,true);
assert.equal(saved.status,'PLANNING');
assert.equal(saved.assetSupplies.length,1);
assert.equal(saved.assetSupplies[0].needId,'n1');

// 用例 2：重复提交覆盖而非追加
w.supplyNeed(created.id,{needId:'n1',text:'新文本'});
assert.equal(store.get(created.id).assetSupplies.length,1);
assert.equal(store.get(created.id).assetSupplies[0].text,'新文本');

// 用例 3：清空恢复原状态
w.supplyNeed(created.id,{needId:'n1',text:'',urls:[]});
assert.equal(store.get(created.id).assetNeeds.find(n=>n.id==='n1').status,'to_retrieve');
assert.equal(store.get(created.id).assetNeeds.find(n=>n.id==='n1').supplied,undefined);
assert.equal(store.get(created.id).assetSupplies.length,0);

// 用例 4：非法链接被拒绝
assert.throws(()=>w.supplyNeed(created.id,{needId:'n1',urls:['ftp://x']}),/补充链接/);

// 用例 5：不存在 need 被拒绝
assert.throws(()=>w.supplyNeed(created.id,{needId:'missing',text:'x'}),/素材需求不存在/);
```

注意用例之间需要重新构造或恢复项目状态（例如每个用例独立 setup 函数，或把项目状态复位为 `PLAN_REVIEW` 且清空任务），避免第一次 `replanned` 后任务队列干扰后续断言。

在 `test/material-strategy.test.mjs` 追加：

```js
test('已补充内容的 need 不再算作待检索缺口',()=>{
 const value=plan();
 value.assets={existing:[],needs:[{id:'n1',kind:'document',description:'安装命令',purpose:'演示',scenes:['s01'],status:'supplied',supplied:{text:'npm i',at:'2026-12-19T00:00:00.000Z'}}]};
 assert.equal(materialStrategyConfirmation({assetManifest:{assets:[]},revisions:{plan:{plan:value}}}),null);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/need-supply.test.mjs` — Expected: FAIL（`supplyNeed` 未定义）。

- [ ] **Step 3: 实现**

`apps/server/src/workflow/project-ops.ts`（import `isAllowedDownloadUrl` from `../assets/providers/shared.ts`）：

```ts
export function supplyNeed(ctx:any, id:string, input:any){
 const project=ctx.store.get(id);
 assert(!ctx.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)),'已有任务正在执行，请等待完成后再补充内容');
 const needId=String(input?.needId||'');
 assert(needId,'缺少素材需求 ID');
 const needs=project.assetNeeds?.length?project.assetNeeds:(project.revisions?.plan?.plan?.assets?.needs||[]);
 const need=needs.find((item:any)=>item.id===needId);
 assert(need,'素材需求不存在：'+needId);
 const text=String(input.text||'').trim();
 const urls=(Array.isArray(input.urls)?input.urls:String(input.urls||'').split(/\s+/)).map((value:string)=>String(value||'').trim()).filter(Boolean);
 for(const url of urls)assert(isAllowedDownloadUrl(url),'补充链接必须是公开 http/https 地址：'+url);
 const note=String(input.note||'').trim();
 project.assetSupplies||=[];
 if(!text&&!urls.length&&!note){
   delete need.supplied;
   const previous=project.assetSupplies.find((item:any)=>item.needId===needId)?.previousStatus;
   project.assetNeeds=(project.assetNeeds||[]).map((item:any)=>item.id===needId?{...item,status:previous||'to_retrieve'}:item);
   project.assetSupplies=project.assetSupplies.filter((item:any)=>item.needId!==needId);
   syncPlanNeed(project,needId,project.assetNeeds.find((item:any)=>item.id===needId));
   ctx.store.save(project);
   const replanned=replanIfPlan(ctx,id,needId,'已清空');
   return {needs:project.assetNeeds,supplies:project.assetSupplies,replanned};
 }
 const previousStatus=project.assetSupplies.find((item:any)=>item.needId===needId)?.previousStatus||need.status;
 const supply={...(text?{text}:{}),...(urls.length?{urls}:{}),...(note?{note}:{}),at:new Date().toISOString()};
 const updated={...need,status:'supplied',supplied:supply};
 project.assetNeeds=needs.map((item:any)=>item.id===needId?updated:item);
 syncPlanNeed(project,needId,updated);
 const record={id:'supply-'+needId,needId,needDescription:need.description,scenes:need.scenes||[],text,urls,note,previousStatus,at:supply.at};
 project.assetSupplies=[...project.assetSupplies.filter((item:any)=>item.needId!==needId),record];
 ctx.store.save(project);
 const replanned=replanIfPlan(ctx,id,needId,text?'用户补充了文字/链接':'');
 return {needs:project.assetNeeds,supplies:project.assetSupplies,replanned};
}
```

辅助逻辑（同文件内私有函数）：`syncPlanNeed(project,needId,updated)` 把 `project.revisions?.plan?.plan?.assets?.needs` 里对应项同步/替换；`replanIfPlan(ctx,id,needId,detail)` 当 `project.revisions?.plan` 存在时调用 `replan(ctx,id,`素材需求 ${needId} 已由用户补充内容${detail?`（${detail}）`:''}：请重新核对方案并在分镜/制作中沿用用户提供的内容`)` 并返回 `true`，否则 `false`。

`machine.ts` 导入 `supplyNeed` 并加方法 `supplyNeed(id,input){return supplyNeed(this,id,input)}`。

`routes/projects.ts` 在 `case 'assets/needs'` 后加：

```ts
case 'needs/supply':result=workflow.supplyNeed(id,input);break;
```

`material-strategy.ts` 的 `openNeeds` 条件改为 `['to_retrieve','to_generate'].includes(need?.status)`（`supplied` 自然排除；确认测试通过即可）。

- [ ] **Step 4: 运行通过**

Run: `node --test test/need-supply.test.mjs test/material-strategy.test.mjs` — Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/workflow/project-ops.ts apps/server/src/workflow/machine.ts apps/server/src/routes/projects.ts test/need-supply.test.mjs test/material-strategy.test.mjs
git commit -m "feat(workflow): allow supplying text/links for plan asset needs"
```

---

### Task 3: 上下文注入与事实来源纪律

**Files:**
- Modify: `apps/server/src/workflow/prompts.ts`
- Modify: `apps/server/src/workflow/creative-stage.ts`
- Test: `test/need-supply.test.mjs`（追加一个阶段注入用例）

**Interfaces:**
- Consumes: `project.assetSupplies`（Task 2）、`contextPath` / `ensureContextDir`（已有）。
- Produces: `prompts.ts` 导出 `sourceDiscipline`；工作目录写入 `skills_producer/context/content-facts.json`。

- [ ] **Step 1: 写失败测试**

在 `test/need-supply.test.mjs` 追加：用与 `material-strategy.test.mjs` 相同的 agent fixture，项目设置 `assetSupplies`（一条含 `text` 的记录）与待审核方案，执行 `w.approve(id,'plan',hash)` 后 `await w.tick()`（若有 material-strategy 弹窗，先 `answerInteraction(...,'keep')` 再 tick，参考 material-strategy 测试），捕获 `seen[0].prompt` 与 `seen[0].cwd`：

```js
// agent execute 内记录 cwd 和 prompt
assert.match(seen[0].prompt,/事实来源纪律/);
assert.match(seen[0].prompt,/content-facts\.json/);
const facts=JSON.parse(await readFile(path.join(seen[0].cwd,'skills_producer/context/content-facts.json'),'utf8'));
assert.equal(facts[0].text,'npm install -g foo');
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/need-supply.test.mjs` — Expected: FAIL（prompt 不含“事实来源纪律”）。

- [ ] **Step 3: 实现**

`apps/server/src/workflow/prompts.ts` 追加：

```ts
export const sourceDiscipline=`\n【事实来源纪律】画面中要呈现的具体命令、日志输出、代码片段、数据、原文引用或外部链接，如果既不能从项目真实素材（asset-manifest / found-assets）验证，也不能通过检索工具查到，必须在方案 assets.needs 中声明缺口，或通过统一交互协议请用户提供，不得自行编造后当作真实证据呈现。用户通过平台补充到 skills_producer/context/content-facts.json 的内容属于已确认事实，画面中涉及这些内容时必须原样使用，并在摘要中说明用在哪一镜。`;
```

`prompts.ts` 的 `workspaceGovernance` 第 5 条文件清单补充 `content-facts.json`。

`creative-stage.ts`：导入 `sourceDiscipline`，在 `writeAgentManifest` 附近若 `Array.isArray(project.assetSupplies)&&project.assetSupplies.length`，写 `contextPath(cwd,'content-facts.json')` 为 `JSON.stringify(project.assetSupplies.map(...),null,2)`（字段 `id,needId,needDescription,scenes,text,urls,note,at`）；构造 `const contentFactsNote=Array.isArray(project.assetSupplies)&&project.assetSupplies.length?`\n用户已补充的素材需求内容见 skills_producer/context/content-facts.json：...``，并在 `prompt` 拼接末尾加入 `sourceDiscipline` 与 `contentFactsNote`。

- [ ] **Step 4: 运行通过**

Run: `node --test test/need-supply.test.mjs` — Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/workflow/prompts.ts apps/server/src/workflow/creative-stage.ts test/need-supply.test.mjs
git commit -m "feat(workflow): inject supplied need facts into stage context"
```

---

### Task 4: 方案审核页补充表单

**Files:**
- Modify: `apps/web/src/components/AssetNeeds.tsx`
- Modify: `apps/web/src/pages/CreativeAnalysis.tsx` (`statusGroups`)

**Interfaces:**
- Consumes: `POST /api/projects/:id/needs/supply`（Task 2）。

- [ ] **Step 1: 修改 `AssetNeeds.tsx`**

- `statusLabels` 加 `supplied:'已补充内容'`。
- 每个 `need.status!=='existing'` 行加可折叠表单：文本域（`text`）、链接文本域（按换行拆分 `urls`）、说明输入（`note`），提交按钮调用 `api('/api/projects/'+project.id+'/needs/supply',{needId:need.id,text,urls:urls.split(/\n/).map(s=>s.trim()).filter(Boolean),note})` 后 `onChanged()`；`need.status==='supplied'` 时显示已填内容并提供“编辑/清空”（清空提交空字段）。
- 保留原有“为该需求检索素材”。

- [ ] **Step 2: 修改 `CreativeAnalysis.tsx`**

`statusGroups` 在 `existing` 之后加 `{key:'supplied',title:'已补充内容',hint:'用户以文字或链接补充的素材依据'}`；侧栏计数自动包含。

- [ ] **Step 3: 验证**

Run: `npm run typecheck && npm run build` — Expected: 无错误。

- [ ] **Step 4: 全量验证**

Run: `npm test && npm run build && npm run typecheck` — Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/AssetNeeds.tsx apps/web/src/pages/CreativeAnalysis.tsx
git commit -m "feat(ui): let users supply text/links for plan asset needs"
```
