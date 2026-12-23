# Conversation Workspace (LoopForge port) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current `AgentConversation` modal/panel with a LoopForge-style conversation workbench: centered message column, in-stream reply traces and answer cards, turn navigator, queued tray, and card composer.

**Architecture:** Pure TypeScript helpers (`helpers.ts`, `turns.ts`, `questions.ts`, `markdown.ts`) normalize the existing `/conversation` endpoint and `project.jobs` into render entries; React components under `apps/web/src/components/conversation/` port LoopForge's UI structure and render those entries; `AgentConversation.tsx` becomes a thin entry that keeps the `{project, onCancel}` contract and adds an optional `onSettings`.

**Tech Stack:** React 19 (existing), `packages/shared/src/activity.ts` (`mergeActivity`, `traceBlocks`, `activityFace`, `activityGroupSummary`, `activityTarget`), Node `node:test` for helper tests, no new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-23-conversation-workspace-design.md`

## Global Constraints

- Do not change backend code or endpoints.
- Do not add npm dependencies.
- Interface structure/geometry/copy ported from LoopForge `chatbot/src` (MIT, Copyright (C) 2026 Tencent); keep `conversation/NOTICE.md`.
- All new CSS selectors scoped under `.conversation-workspace`; use existing theme variables (`--studio-*`, `--line-soft`, `--ink`, `--muted`).
- Run `npm test`, `npm run build`, `npm run typecheck` before claiming completion.
- Follow AGENTS.md: no fake approvals, no pretending test doubles are real AI verification.

## File Structure

- Create `apps/web/src/components/conversation/helpers.ts` — time/elapsed/text helpers (no React).
- Create `apps/web/src/components/conversation/turns.ts` — merge messages/jobs/interactions into stream entries and turn summaries (no React).
- Create `apps/web/src/components/conversation/questions.ts` — normalize interaction questions and build answer payloads (no React).
- Create `apps/web/src/components/conversation/markdown.ts` — block/inline markdown parser (no React).
- Create `apps/web/src/components/conversation/icons.tsx` — inline 24px stroke icons.
- Create `apps/web/src/components/conversation/RichText.tsx` — renders markdown tokens as React nodes.
- Create `apps/web/src/components/conversation/ReplyTrace.tsx` — LoopForge ActivityTrace port over shared activity module + legacy log fallback.
- Create `apps/web/src/components/conversation/InteractionCard.tsx` — in-stream question/approval card.
- Create `apps/web/src/components/conversation/TurnNavigator.tsx` — left rail + popover.
- Create `apps/web/src/components/conversation/MessageHistory.tsx` — scroll area, paging, follow, queue tray, entry rendering.
- Create `apps/web/src/components/conversation/Composer.tsx` — input card, toolbar, send/stop, pending bar.
- Create `apps/web/src/components/conversation/ConversationWorkspace.tsx` — state, fetch/poll, send/answer/cancel/settings.
- Create `apps/web/src/components/conversation/conversation.css`.
- Modify `apps/web/src/components/AgentConversation.tsx` — thin wrapper.
- Modify `apps/web/src/pages/ProjectReview.tsx:186` — pass `onSettings`.
- Modify `apps/web/tsconfig.json` — add `"allowImportingTsExtensions": true` so Node tests and tsc accept `.ts` imports.
- Test `test/conversation-workspace.test.mjs`.

## Review Focus

- Queued user messages (`status: 'queued'`) must never appear in the stream while queued, and must move into the stream once `delivered`; users sending several messages while a job runs expect them only in the queue tray until sent.
- A waiting job's pending interaction must render in that job's reply block, and after answering (interaction becomes `answered`, old job becomes `completed`, a new job is queued) the card must disappear and not linger on the completed job.
- `answerInteraction` rejects stale versions (`问题已回答或版本已变化`): the card must surface the error and trigger a refetch so the latest interaction state replaces the stale one.
- Jobs with `status: 'running'` but no accumulated `activity` yet must still show a live "正在处理" line with elapsed time and keep ticking without a conversation refetch.
- Markdown rendering must never inject HTML: raw `<script>` or `<img onerror>` in agent text must show as escaped text.

---

### Task 1: Pure helpers and their tests

**Files:**
- Create: `apps/web/src/components/conversation/helpers.ts`
- Create: `apps/web/src/components/conversation/turns.ts`
- Create: `apps/web/src/components/conversation/questions.ts`
- Create: `apps/web/src/components/conversation/markdown.ts`
- Test: `test/conversation-workspace.test.mjs` (new file, first four tests)

**Interfaces:**
- Produces:
  - `helpers.ts`: `elapsedSeconds(startedAt?: string, finishedAt?: string): number | null`, `formatDuration(seconds: number): string` (不到1秒 / N秒 / N分钟M秒), `fullTime(value?: string): string`, `messageTimeLabel(date: Date, now?: Date): string`, `stripMarkdownForPreview(source: string): string`, `summarizeUserPrompt(message: any): {text: string; fallback: boolean}`.
  - `turns.ts`:
    - `export type TurnEntry = {kind:'user'; id:string; at:string; text:string; queued:boolean; messageIndex:number} | {kind:'reply'; id:string; at:string; job?:any; text:string; outcome:'running'|'queued'|'waiting'|'completed'|'failed'|'cancelled'|''; interactions:any[]; linkedInteractions:any[]}`
    - `buildConversationStream({messages, jobs, interactions}): {entries: TurnEntry[]; queue: {id:string; text:string; at:string}[]}`
    - `extractTurns(entries: TurnEntry[]): {id:string; entryIndex:number; promptText:string; replyPreview:string; replyPending:boolean}[]`
  - `questions.ts`: `normalizeQuestions(item: any): {id:string; kind:'choice'|'multi'|'question'; question:string; context:string; options:{label:string; value:string}[]; multiple:boolean; placeholder:string; allowAgentDefault:boolean}[]`, `emptyAnswers(questions): Record<string, string|string[]>`, `buildAnswerPayload(questions, answers): Record<string, string|string[]>`, `answersComplete(questions, answers): boolean`.
  - `markdown.ts`: `parseMarkdown(source: string): MdBlock[]` with `MdBlock = {type:'heading'; level:number; text:string} | {type:'paragraph'; text:string} | {type:'code'; language:string; text:string} | {type:'list'; ordered:boolean; items:string[]} | {type:'quote'; lines:string[]}`; `parseInline(text: string): InlineToken[]` with `InlineToken = {type:'text'; text:string} | {type:'code'; text:string} | {type:'strong'; text:string} | {type:'em'; text:string} | {type:'link'; href:string; text:string} | {type:'image'; src:string; alt:string}`.

**Stream algorithm (fixed decisions):**
1. `queue` = user messages with `status === 'queued'`, in message order; they are excluded from `entries`.
2. Group non-queued user messages as `kind:'user'` entries with `messageIndex` = index in original `messages` array.
3. Group agent messages by `taskId` (messages without `taskId` each get their own reply entry with `text` = message text, `at` = `createdAt`).
4. For each agent taskId, find matching job by `id === taskId`. An agent message with no matching job still produces a reply entry (`outcome:''`).
5. Jobs with no agent message produce a reply entry only when `(job.activity && job.activity.length) || job.log || ['queued','running','waiting','failed','cancelled'].includes(job.status)`. Completed jobs with none of these are hidden.
6. Reply entry `outcome`: `job.status` in `queued|running|waiting|failed|cancelled` → same value; `completed` → `'completed'`; no job → `''`.
7. Reply entry `at` = job?.startedAt || job?.createdAt || first agent message createdAt.
8. Reply entry `text` = agent messages for that taskId joined with `\n\n`; for job without message, `''`.
9. Pending interactions (`status === 'pending'`): those with `checkpointId && expectedHash` go to `linkedInteractions` of the reply entry whose `job?.id === taskId`; others go to `interactions` of that entry. If no entry matches `taskId`, append a reply entry `{kind:'reply', id:'interaction-'+item.taskId, job: undefined, text:'', outcome:'', interactions:[item], ...}` ordered by `at` and attach to the job-less entry with matching id (create one for the taskId at `item.createdAt`).
10. Sort all entries by `Date.parse(at)` ascending, stable (ties keep original order: messages before jobs as inserted).

**`extractTurns`:** a turn starts at each `kind:'user'` entry. `promptText = summarizeUserPrompt({text: entry.text}).text`. For the following reply entries up to the next user entry, `replyPreview` = last non-empty `stripMarkdownForPreview(text)` truncated to 320 chars, or joined trace text (activity event `kind === 'text'`) when `text` empty. `replyPending = !replyPreview && (last turn and last reply outcome is running/queued/waiting)`. Leading reply entries before the first user entry produce no turn.

**Question normalization (fixed):** mirror `apps/server/src/workflow/agent-view.ts` `normalizeInteractionQuestions`: use `item.questions` when non-empty array, else synthesize one from `item.type/question/options/multiple` (`choice`/`multi`/`question`). `buildAnswerPayload` trims question answers and returns `{}`-free payload where choice is a string, multi is a string array, question is trimmed string. `answersComplete`: every question with `allowAgentDefault === false` must be answered (multi length>0, others trimmed non-empty); questions with default allowed may be empty.

**Markdown rules:** fenced blocks ```` ```lang ````, ATX headings `#`..`######`, `-`/`*`/`+` bullet lists, `1.` ordered lists, `>` quotes, blank-line separated paragraphs. Inline: backtick code, `**strong**`, `*em*`, `[text](url)`, `![alt](url)`. URLs kept only when they start with `http://`, `https://`, `/`, or `#`; otherwise the token falls back to plain text. No HTML parsing.

- [ ] **Step 1: Write failing tests** in `test/conversation-workspace.test.mjs` covering: stream ordering & queued exclusion & hidden empty completed job & waiting interaction attachment; extractTurns preview/pending; normalizeQuestions legacy + batch + `answersComplete` allowAgentDefault; formatDuration/elapsedSeconds/messageTimeLabel; parseMarkdown fences/lists/inline link safety/escaping raw HTML as text token.
- [ ] **Step 2: Run** `node --test test/conversation-workspace.test.mjs` — expect module-not-found failure.
- [ ] **Step 3: Implement** the four modules above with the fixed decisions.
- [ ] **Step 4: Run test** — pass.
- [ ] **Step 5: Commit** `feat: add conversation workspace helpers`.

---

### Task 2: Icons, RichText, ReplyTrace, InteractionCard

**Files:**
- Create: `apps/web/src/components/conversation/icons.tsx`, `RichText.tsx`, `ReplyTrace.tsx`, `InteractionCard.tsx`
- Modify: `apps/web/tsconfig.json` (add `"allowImportingTsExtensions": true`)

**Interfaces:**
- Consumes: helpers, questions, shared activity module `packages/shared/src/activity.ts`, `parseAgentActivity` from `../AgentActivity`.
- Produces:
  - `icons.tsx`: `export function Icon({name, size=15, className}: {name: string; size?: number; className?: string})` with names: thinking, command, read, search, edit, image, web, plan, tool, error, chevron, check, copy, close, send, stop, spinner, alert, doc, user, queue, branch, clock.
  - `RichText.tsx`: `export function RichText({text}: {text: string})` — renders `parseMarkdown`/`parseInline` as React elements (no `dangerouslySetInnerHTML`).
  - `ReplyTrace.tsx`: `export function ReplyTrace({job, live, fallbackLog, startedAt, finishedAt}: {job?: any; live: boolean; fallbackLog?: string; startedAt?: string; finishedAt?: string})` — live header `正在处理 · 已用 N秒`, finished `<details>` summary `回复已完成 · 已处理 N秒` / `回复失败` / `回复已停止`; body renders grouping per LoopForge: single non-thinking step renders directly; multi-step active renders scroll list; finished groups fold with `activityGroupSummary`; step row shows icon by `activityFace(step).kind`, label, target, failed badge, `<details>` for details (thinking text / tool name / detail / output / file changes). When `job.activity` is empty and `fallbackLog` present, map `parseAgentActivity` entries to error/command/message steps (legacy). Elapsed timer ticks every second while live using an internal `useState(now)`.
  - `InteractionCard.tsx`: `export function InteractionCard({item, busy, error, onAnswer, onDismiss, linked}: {...})` — for `item.type === 'approval'` renders `批准此请求` / `拒绝此请求` calling `onAnswer(item, 'approve'|'reject')`; otherwise renders each normalized question (radio/checkbox/textarea labelled), artifact refs (link + image/video preview for `/` paths), and footer `X / Y 已回答` + `提交并继续 →` disabled when `!answersComplete` or busy. `linked` renders an info card "需要到作品审核页批准或返修该版本" with no submit. Card exposes title `等待你的决定` + stage name and optional `稍后处理` button when `onDismiss` given.
- [ ] **Step 1: Write components** per interfaces.
- [ ] **Step 2: Run** `npm run typecheck` — passes.
- [ ] **Step 3: Commit** `feat: add LoopForge-style reply trace and interaction cards`.

---

### Task 3: TurnNavigator, Composer, MessageHistory

**Files:**
- Create: `apps/web/src/components/conversation/TurnNavigator.tsx`, `Composer.tsx`, `MessageHistory.tsx`

**Interfaces:**
- Consumes: Task 1 helpers, Task 2 components.
- Produces:
  - `TurnNavigator({turns, activeIndex, onJump})` — port of LoopForge `TurnNavigator`: left rail of ticks, hover/click opens popover list (`对话目录`) with prompt rows and 3-line reply preview, click row calls `onJump(turn, index)`, Escape closes. Can be simplified from upstream but keep aria-labels and tick proximity styling.
  - `Composer({project, text, onTextChange, onSubmit, busy, queueing, cancellable, cancelPending, onCancel, pendingInteractions, onRevealPending, feedback, error, onDismissError, onSaveEffort})` — card with auto-growing textarea (`aria-label="与你的 Agent 对话"`, placeholder `描述你希望如何修改…`, Enter sends / Shift+Enter newline, IME safe), toolbar with executor + model pills (`project.creation?.agent`, `project.creation?.model || 'CLI 默认'`), effort menu button (`跟随 CLI 默认`/low/medium/high/xhigh/max) calling `onSaveEffort(effort || null)`, right side: stop circular button while `cancellable` (`停止任务`/`正在取消…`), send button when `text.trim()` or not busy (`发送消息` / while busy tooltip `当前回复结束后自动发送`). When `pendingInteractions.length > 0` render bar above composer: `还有 N 个问题待回答` + `回答问题`.
  - `MessageHistory({entries, queue, pendingById, project, busy, ...})` — `.message-stage` with `.message-scroll` + `.message-column`, page size 40 with `显示更早的消息`, follow-bottom logic (copy LoopForge `onScroll`/`first` logic), renders each entry with `data-entry-index`: user entry → right-aligned `.user-bubble` with author row `你` + time + hover copy button; reply entry → `.message.assistant` containing `ReplyTrace`, `RichText` body when `text`, pending `InteractionCard`s, linked info card. Queue tray under message list inside composer region (rendered by workspace, not here). Integrates `TurnNavigator` with active turn measurement (copy LoopForge `findActiveTurnIndex`-style measurement inline or simple nearest turn by offsetTop).
- [ ] **Step 1: Write components.**
- [ ] **Step 2: Run** `npm run typecheck` — passes.
- [ ] **Step 3: Commit** `feat: add conversation message history, turn navigator and composer`.

---

### Task 4: ConversationWorkspace, CSS, wiring

**Files:**
- Create: `apps/web/src/components/conversation/ConversationWorkspace.tsx`, `conversation.css`
- Modify: `apps/web/src/components/AgentConversation.tsx` (replace body with wrapper rendering `ConversationWorkspace`), `apps/web/src/pages/ProjectReview.tsx:186` (pass `onSettings={(data)=>action('creation/settings',data)}`)

**Interfaces:**
- Consumes: all previous tasks; `api` from `../../api/client`.
- Produces: `ConversationWorkspace({project, onCancel, onSettings})`:
  - state `data {messages, interactions}`, fetched from `/api/projects/:id/conversation`; refetch when `project.id`, `project.status`, last job status/activityRev/log change, and every 2000ms while status in ANALYZING/PLANNING/PRODUCTION/WAITING_INPUT/REVISION_REQUIRED or any job queued/running/waiting.
  - `stream = buildConversationStream({messages: data.messages, jobs: project.jobs, interactions: data.interactions})`.
  - `busy` = send/answer in flight; `cancellable` = any job running/queued/waiting; `cancelPending` as before.
  - send: if busy return; POST `conversation/message`; refresh conversation; clear text; feedback `消息已提交` (feedback auto-clears after 5s).
  - answer: POST `conversation/answer` with `{interactionId, version, answer}`; on error set error and refetch conversation; on success refetch, clear answers, feedback `回答已提交，任务将自动继续`.
  - dismiss tracked per interactionId; dismissed pending cards removed from stream and surfaced via Composer pending bar.
  - Empty state when no entries and no queue: welcome block `一起创作` / `讨论脚本、画面或具体修改，执行过程会显示在这里。`
  - Layout: fills available height (`height: calc(100dvh - 250px)`, media query `calc(100dvh - 170px)`), flex column: headerless; MessageHistory flex 1; queue tray; Composer.
- `conversation.css`: port LoopForge's `.message-stage/.message-scroll/.message-column/.message/.user-bubble/.message-actions/.reply-timing/.reply-divider/.execution-*/.turn-nav-*/.queued-messages*/.composer*` geometry under `.conversation-workspace` prefix with dark theme tokens (`--cw-surface: rgba(16,20,29,.5)`, `--cw-line: var(--line-soft)`, text `var(--ink)`, muted `var(--muted)`, user bubble `rgba(160,199,255,.14)`, accent `#9cc2ff`), column max-width 832px, scrollbar styling, responsive rules (`max-width: 1100px` hide turn nav, composer toolbar wraps, `@media (prefers-reduced-motion: reduce)` disables transitions).
- `AgentConversation.tsx`:
```tsx
import {ConversationWorkspace} from './conversation/ConversationWorkspace';
export function AgentConversation({project,onCancel,onSettings}:{project:any;onCancel:()=>Promise<boolean>;onSettings?:(data:any)=>Promise<boolean>}){
 return <ConversationWorkspace project={project} onCancel={onCancel} onSettings={onSettings}/>;
}
```
- [ ] **Step 1: Write workspace + CSS + wrapper + ProjectReview wiring.**
- [ ] **Step 2: Run** `npm run typecheck`, `npm run build`, `npm test` — all pass.
- [ ] **Step 3: Smoke-check app** — start dev server, open a project page, verify: composer send, trace live section when a job is running, interaction card submit, turn navigator hover, no console errors (report what was actually observed; if the dev server can't run here, say so).
- [ ] **Step 4: Commit** `feat: rebuild agent conversation as LoopForge-style workbench`.

---

## Self-Review Notes

- Spec coverage: message column, reply trace, in-stream cards, turn navigator, queue tray, composer, settings, attribution, tests — all mapped to Tasks 1–4.
- Error handling: interaction refetch on stale version covered in Task 4; running job with no activity covered by ReplyTrace live line + Task 3 scroll/elapsed; markdown raw HTML escaped tested in Task 1; queued exclusion tested in Task 1.
- No task touches backend; non-goals (attachments, edit/fork, approval mode) intentionally absent from Composer.
