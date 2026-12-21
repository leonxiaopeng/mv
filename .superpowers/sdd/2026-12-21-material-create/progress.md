# SDD ledger — plan: docs/superpowers/plans/2026-12-21-material-create.md
Ruling: 在当前 main 工作树直接执行、不新建 worktree、不做 git commit — 工作区已有大量未提交改动且本方案触及同一批文件，worktree 会丢失这些改动；提交由用户决定 — 若错误，改动仍在工作区可整理提交
Task 1: complete (preset 内置 + MaterialCreateAdapter + capability-planner builtin + adapters.json; tests: node --test test/material.test.mjs → 3/3 pass; old remake.test preset assertions pending Task 11)
Task 2: complete (referenceVideoId/referenceSource + preset.renderTarget template; tests: node --test test/material-reference.test.mjs → pass)
Task 3: complete (study.ts deterministic preprocessing + injection + Workflow.breakdown wiring + material skips referenceShift validation; tests: node --test test/material-study.test.mjs → 2/2 pass)
Task 5: complete (NMT partial render / forceSingleSample / onlyScenes + nmt-cache.ts sceneContentHashes + changedMaterialScenes; tests: node --test test/nmt-material.test.mjs → 3/3 pass)
Task 8: complete (material/sfx.ts shared assets + instances + resolve/register/replace/sync + routes /api/projects/:id/sfx/* & /project-sfx; sound-events resolves sfxId; tests: node --test test/material-sfx.test.mjs → 5/5 pass)
Task 4: complete (material/agent.ts + draft.ts + stage.ts; one-pass plan draft with partial preview, issues, scene snapshots, approval confirm gate for failed scenes; tests: node --test test/material-draft.test.mjs → 3/3 pass)
Task 6: complete (material quality final + forceSingleSample across preview-refresh/export/review-repair renderScene; tests: node --test test/material-quality.test.mjs → 2/2 pass; full export/renderScene path asserted in material-review test)
Task 7: complete (draft-update stage + routing in postScriptParagraph/postMessage/revise/editScript + submitDraftFeedback + /draft/feedback route; tests: node --test test/material-update.test.mjs → 3/3 pass)
Task 9: complete (material/qa.ts + production.ts; render from cache -> earshot on actual mix -> conditional re-render -> deterministic QA -> DELIVERY_REVIEW; tests: node --test test/material-production.test.mjs → 3/3 pass)
Task 11: complete (material review-repair semantics verified with final/forceSingleSample + material prompt guidance + remake old tests updated; tests: node --test test/material-review.test.mjs test/remake.test.mjs → pass)
Task 10: complete (CreateProject builtin: reference video upload / hide render target / material text; CreativeAnalysis draft preview+player link+issues+feedback+sounds; ProjectReview qa report; style.css; tests: npm run typecheck + npm run build → pass)
Task 12: complete (README + docs/material-creation-sound.md updated; full npm test 319/319 pass, npm run build pass, npm run typecheck pass)
Ruling: 未做 git commit — 工作区初始已有大量未提交改动（111 个文件），提交会把无关改动混入；改动留在工作树由用户决定提交 — 若错误，用户可用 git diff 整理提交
Ruling: 用户指出素材创作不应有 Skill —— 删除 MaterialCreateAdapter 适配器与 adapters.json 注册，preset.skillId=null、builtin 项目不配置 stage.skill，任务书改为平台内 material/prompt.ts 直接生成；capability-planner 内置分支不查 Skill；UI 文案改为“平台内置流程，不需要 Skill” — 按用户明确要求 — 若错误，仅为多一个不需要的适配器/配置
