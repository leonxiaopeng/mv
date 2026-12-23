import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {
 mergeActivity,
 traceBlocks,
 activityFace,
 activityGroupKind,
 activityGroupSummary,
 activityTarget,
 toolFileChanges,
 thoughtLine,
 formatElapsed,
 type ActivityStep,
 type TraceBlock,
} from '../../../../../packages/shared/src/activity';
import {parseAgentActivity} from '../AgentActivity';
import {formatDuration, elapsedSeconds} from './helpers.ts';
import {Icon} from './icons';
import {RichText} from './RichText';

// Ported from LoopForge chatbot/src/ActivityTrace.jsx (MIT, Copyright (C) 2026
// Tencent). See NOTICE.md.

const FILE_KIND_LABEL: Record<string, string> = {add: '新增', update: '修改', delete: '删除'};
const faceIcon: Record<string, string> = {
 thinking: 'thinking',
 command: 'command',
 read: 'read',
 search: 'search',
 edit: 'edit',
 image: 'image',
 web: 'web',
 plan: 'plan',
 tool: 'tool',
 status: 'clock',
 error: 'error',
};

function legacySteps(job: any): ActivityStep[] | null {
 const entries = parseAgentActivity(job?.log || '', 12);
 if (!entries.length) return null;
 return entries.map((entry, index): ActivityStep => {
  if (entry.kind === 'error') return {id: `legacy-${index}`, kind: 'error', text: entry.text};
  if (entry.kind === 'command') return {id: `legacy-${index}`, kind: 'tool', toolId: `legacy-${index}`, tool: 'bash', detail: entry.text};
  if (entry.kind === 'info') return {id: `legacy-${index}`, kind: 'thinking', text: entry.text};
  return {id: `legacy-${index}`, kind: 'text', text: entry.text};
 });
}

function durationOf(step: ActivityStep): number | null {
 if (typeof step.startedAt !== 'number' || typeof step.finishedAt !== 'number') return null;
 return Math.max(0, step.finishedAt - step.startedAt);
}

function StepRow({step, live, interrupted}: {step: ActivityStep; live: boolean; interrupted: boolean}) {
 const face = activityFace(step);
 const target = activityTarget(step);
 const pending = live && step.finishedAt === undefined;
 const stopped = !step.finishedAt && interrupted;
 const failed = Boolean(step.failed) || step.kind === 'error';
 const duration = durationOf(step);
 const thought = step.kind === 'thinking' ? thoughtLine(step.text || '', pending) : '';
 const changes = step.kind === 'tool' ? toolFileChanges(step) : [];
 const inputText = step.input !== undefined
  ? (() => { try { return JSON.stringify(step.input, null, 2).slice(0, 8000); } catch { return String(step.input); } })()
  : '';
 let label = face.done;
 if (step.kind === 'thinking') label = pending ? '正在思考' : '已思考';
 else if (failed) label = step.kind === 'error' ? '执行出错' : '执行失败';
 else if (stopped) label = '已中断';
 else if (pending) label = face.busy;
 else if (face.kind === 'command' && duration !== null && duration >= 1000) label = `已在${formatElapsed(duration)}内运行`;
 const status = failed ? 'failed' : stopped ? 'interrupted' : pending ? 'running' : 'done';
 const iconName = failed ? 'error' : faceIcon[face.kind] || 'tool';
 return (
  <div className={`execution-step ${pending && !stopped && !failed ? 'is-running' : ''} ${failed ? 'is-failed' : ''}`} data-kind={face.kind} data-status={status}>
   <Icon name={pending && !stopped && !failed ? (iconName === 'tool' ? 'spinner' : iconName) : iconName} size={15}/>
   <div className="execution-step-content">
    <details className={`execution-item ${face.kind === 'command' ? 'execution-command' : ''}`}>
     <summary className="execution-step-title">
      <span>{label}</span>
      {thought && <span className="execution-step-thought">{thought}</span>}
      {target && step.kind !== 'thinking' && <span className={`execution-step-target ${['read', 'edit'].includes(face.kind) ? 'is-file' : ''}`} title={step.detail || target}>{target}</span>}
      {failed && <span className="execution-step-badge">失败</span>}
      <Icon name="chevron" size={13} className="execution-item-chevron"/>
     </summary>
     <div className="execution-item-expanded">
      {duration !== null && <small className="execution-duration">耗时 {formatElapsed(duration)}</small>}
      {step.kind === 'thinking'
       ? <pre className="execution-thought">{step.text || thought || '（暂无内容）'}</pre>
       : <div className="execution-item-body">
         {step.tool && <div className="execution-tool-name">{step.tool}</div>}
         {step.detail && <pre className="execution-detail">{step.detail}</pre>}
         {changes.length > 0 && <ul className="execution-file-changes">
           {changes.map((change, index) => <li key={index + change.path}>
             <span className="execution-file-name">{change.path}</span>
             {change.add !== undefined
              ? <><span className="execution-add">+{change.add}</span><span className="execution-del">−{change.del ?? 0}</span></>
              : <span className={`execution-file-kind kind-${change.kind}`}>{FILE_KIND_LABEL[change.kind] || change.kind}</span>}
           </li>)}
         </ul>}
         {inputText && step.kind === 'tool' && !changes.length && <pre className="execution-detail">{inputText}</pre>}
         {step.output && <pre className="execution-detail execution-output">{step.output}</pre>}
        </div>}
     </div>
    </details>
   </div>
  </div>
 );
}

function StepList({steps, live, interrupted}: {steps: ActivityStep[]; live: boolean; interrupted: boolean}) {
 return <div className="execution-list">{steps.map((step) => <StepRow key={step.id} step={step} live={live} interrupted={interrupted}/>)}</div>;
}

function ScrollList({steps, live, interrupted, follow = false}: {steps: ActivityStep[]; live: boolean; interrupted: boolean; follow?: boolean}) {
 const ref = useRef<HTMLDivElement>(null);
 const atEnd = useRef(true);
 const [fade, setFade] = useState({top: false, bottom: false});
 const measure = () => {
  const el = ref.current;
  if (!el) return;
  const top = el.scrollTop > 1;
  const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  atEnd.current = !bottom;
  setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : {top, bottom}));
 };
 useLayoutEffect(() => {
  const el = ref.current;
  if (el && follow && atEnd.current) el.scrollTop = el.scrollHeight;
  measure();
 });
 useEffect(() => {
  const el = ref.current;
  if (!el || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => measure());
  if (el.firstElementChild) observer.observe(el.firstElementChild);
  return () => observer.disconnect();
 }, []);
 return (
  <div ref={ref} className={`execution-scroll ${fade.top ? 'fade-top' : ''} ${fade.bottom ? 'fade-bottom' : ''}`} onScroll={measure}>
   <StepList steps={steps} live={live} interrupted={interrupted}/>
  </div>
 );
}

function ActivityGroup({block, live, interrupted, expandAll}: {block: TraceBlock & {type: 'activity'}; live: boolean; interrupted: boolean; expandAll: boolean}) {
 const active = live && Boolean(block.active);
 const [open, setOpen] = useState(active || expandAll);
 useEffect(() => { setOpen(active || expandAll); }, [active, expandAll]);
 const steps = block.steps;
 if (active && steps.every((step) => step.kind === 'thinking')) {
  return <div className="execution-group" data-status="running"><StepList steps={steps} live={live} interrupted={interrupted}/></div>;
 }
 if (steps.length === 1 && steps[0].kind !== 'thinking' && !active) return <StepList steps={steps} live={live} interrupted={interrupted}/>;
 if (active && steps.some((step) => step.kind !== 'thinking')) {
  return <div className="execution-group is-running" data-status="running"><ScrollList steps={steps} live={live} interrupted={interrupted} follow/></div>;
 }
 const failed = steps.filter((step) => step.failed || step.kind === 'error');
 const summary = activityGroupSummary(steps, {active});
 return (
  <div className={`execution-group ${active ? 'is-running' : ''}`} data-status={active ? 'running' : 'done'}>
   <details className="execution-group-fold" open={open} onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary className="execution-group-title">
     <Icon name={faceIcon[activityGroupKind(steps)] || 'tool'} size={15}/>
     <span className="execution-group-label">{summary}</span>
     {failed.length > 0 && <span className="execution-group-failed-count">{failed.length} 步失败</span>}
     <Icon name="chevron" size={13} className="execution-item-chevron"/>
    </summary>
    {open && <div className="execution-group-body"><ScrollList steps={steps} live={live} interrupted={interrupted}/></div>}
   </details>
   {!open && failed.length > 0 && <div className="execution-group-body is-failures"><StepList steps={failed} live={live} interrupted={interrupted}/></div>}
  </div>
 );
}

function Narration({blocks, live, interrupted, expandAll}: {blocks: TraceBlock[]; live: boolean; interrupted: boolean; expandAll: boolean}) {
 return <>{blocks.map((block) => block.type === 'text'
  ? <div key={block.id} className="reply-trace-text"><RichText text={block.text}/></div>
  : <ActivityGroup key={block.id} block={block} live={live} interrupted={interrupted} expandAll={expandAll}/>)}</>;
}

export function ReplyTrace({job, live, startedAt, finishedAt, fallbackLog}: {job?: any; live: boolean; startedAt?: string; finishedAt?: string; fallbackLog?: string}) {
 const [now, setNow] = useState(() => Date.now());
 const [expanded, setExpanded] = useState(false);
 useEffect(() => { if (!live) setExpanded(false); }, [live]);
 useEffect(() => {
  if (!live) return;
  setNow(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  return () => clearInterval(timer);
 }, [live, startedAt]);
 const events = Array.isArray(job?.activity) ? job.activity : [];
 const steps = events.length
  ? mergeActivity(events, {finished: !live})
  : (legacySteps({...job, log: job?.log ?? fallbackLog}) || []);
 const blocks = traceBlocks(steps, {live});
 const interrupted = !live && ['failed', 'cancelled'].includes(job?.status);
 const seconds = elapsedSeconds(startedAt || job?.startedAt, live ? new Date(now).toISOString() : finishedAt || job?.finishedAt);
 const elapsed = seconds !== null ? ` ${formatDuration(seconds)}` : '';
 const divider = <span className="reply-divider" role="separator" aria-label="回复正文分隔线"/>;
 const status = job?.status || '';
 const outcomeLabel = status === 'failed' ? '回复失败' : status === 'cancelled' ? '回复已停止' : status === 'completed' ? '回复已完成' : '';
 if (live) {
  const waiting = status === 'waiting';
  const queued = status === 'queued';
  const title = waiting
   ? `等待你的决定${elapsed ? ` · 已用${elapsed}` : ''}`
   : queued
    ? `已排队${elapsed ? ` · 已用${elapsed}` : ''}`
    : `正在处理${elapsed}`;
  return (
   <div className="reply-timing execution-trace is-live">
    <div className="execution-summary-row"><span className="live-elapsed">{title}</span></div>
    {divider}
    <div className="execution-body" aria-label="执行过程">
     {blocks.length
      ? <Narration blocks={blocks} live={live && !waiting && !queued} interrupted={false} expandAll/>
      : <span className="execution-current" data-kind="status">
        <Icon name={queued ? 'clock' : waiting ? 'alert' : 'spinner'} size={15}/>
        <span className="execution-current-text">{queued ? '等待前一个任务完成后开始…' : waiting ? '等待你的回答后继续…' : '正在处理…'}</span>
       </span>}
    </div>
   </div>
  );
 }
 const total = <span className="execution-total">
  {outcomeLabel && <strong data-outcome={status}>{outcomeLabel}</strong>}
  {outcomeLabel && elapsed ? ' · ' : ''}
  {elapsed ? `已处理${elapsed}` : ''}
 </span>;
 if (!blocks.length) {
  return (
   <div className="reply-timing execution-trace">
    <span className="execution-summary-row">{total}{!outcomeLabel && !elapsed && <span className="execution-empty">未保存执行过程</span>}</span>
    {divider}
   </div>
  );
 }
 return (
  <details className="reply-timing execution-trace" open={expanded} onToggle={(event) => { if (event.target === event.currentTarget) setExpanded(event.currentTarget.open); }}>
   <summary>
    <span className="execution-summary-row">{total}<Icon name="chevron" size={14} className="execution-chevron"/></span>
    {divider}
   </summary>
   {expanded && <div className="execution-body" aria-label="执行过程"><Narration blocks={blocks} live={false} interrupted={interrupted} expandAll/></div>}
  </details>
 );
}
