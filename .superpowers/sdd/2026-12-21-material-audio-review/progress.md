# SDD ledger — plan: docs/superpowers/plans/2026-12-21-material-audio-review.md

Pre-flight: Tasks 1→2 share renderFull/material/qa; Task 2→3 share route audio-review/run; no conflicts found.
Ruling: skip git commits — working tree already has extensive uncommitted prior work and user has not asked to commit — cost: changes stay in working tree for user review.
Task 1: complete — production 不再调用 Agent；qa 未检查文案含音频校准；prompt 文案更新；agent.ts 清空 audio-review feedback. Tests: node --test test/material-production.test.mjs test/material-review.test.mjs 4/4 after task 1, then extended.
Task 2: complete — audio-review.ts + startAudioReview + job-runner 分派 + transitions + route + machine. Tests: node --test test/material-production.test.mjs 7/7.
Task 3: complete — ProjectReview 音频校准按钮 + ProjectProgress job 标签. npm run typecheck + npm run build 通过.
Task 4: complete — npm test 325/325 pass; npm run typecheck pass; npm run build pass.
Final: minor (deferred): 清理任务结束时 cleanupJobTempDirs 删除 .studio-cache，earshot 模型缓存会随项目临时目录一起清掉，下次音频校准可能重新下载模型；如需保留可把 EARSHOT_HOME 改到持久目录。
Final: minor (deferred): ProjectReview 按钮未做单独的 busy 状态回显（依赖 locked/SSE 刷新）。
Final review: self-review (no subagent tool) — checked audio-review loop, approval invalidation, error recovery paths.
Note: at 16:19 the running dev server and project video-001-3 were removed outside this session (user side); not a side effect of our edits (no delete/stop commands were issued by us).
Follow-up (minimal mounting for built-in preset): prepareClaudeConfig(includeResources) + minimalResources ctx flag + prepareCodexHome({minimal}) + material/agent.ts passes minimalResources:true. Tests: node --test test/adapters.test.mjs 25/25, material-draft 4/4; full suite 332/332; typecheck + build pass.
Ruling: built-in presets only (素材创作) opt in via ctx.minimalResources=true; external-Skill presets (talkcraft/shotcraft/table/onetake) keep full skill/plugin mounting unchanged — cost: external presets still pay full context.
