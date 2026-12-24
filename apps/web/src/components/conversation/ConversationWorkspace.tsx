import {useEffect, useMemo, useState} from 'react';
import {api} from '../../api/client';
import {buildConversationStream, pendingInteractions} from './turns.ts';
import {MessageHistory} from './MessageHistory';
import {Composer} from './Composer';
import {PlanScriptCard} from './PlanScriptCard';
import {Icon} from './icons';
import './conversation.css';

const LIVE_STATUSES = ['ANALYZING', 'PLANNING', 'PRODUCTION', 'WAITING_INPUT', 'REVISION_REQUIRED'];

export function ConversationWorkspace({project, onCancel, onSettings, agents = [], onApprovePlan, onOpenWorkspace}: {
 project: any;
 onCancel: () => Promise<boolean>;
 onSettings?: (data: any) => Promise<boolean>;
 agents?: any[];
 onApprovePlan?: () => Promise<boolean>;
 onOpenWorkspace?: () => void;
}) {
 const [data, setData] = useState<any>({messages: [], interactions: []});
 const [text, setText] = useState('');
 const [error, setError] = useState('');
 const [feedback, setFeedback] = useState('');
 const [busy, setBusy] = useState(false);
 const [cancelling, setCancelling] = useState(false);
 const [dismissed, setDismissed] = useState<string[]>([]);
 const [interactionErrors, setInteractionErrors] = useState<Record<string, string>>({});

 const jobs: any[] = project.jobs || [];
 const lastJob = jobs.at(-1);
 const activeJob = jobs.some((job) => ['running', 'queued', 'waiting'].includes(job.status));
 const cancellable = activeJob;
 const cancelPending = cancelling || jobs.some((job) => job.cancelRequested && ['running', 'queued'].includes(job.status));

 const refresh = () => api(`/api/projects/${project.id}/conversation`).then((value) => setData(value));

 useEffect(() => {
  let live = true;
  api(`/api/projects/${project.id}/conversation`).then((value) => { if (live) setData(value); }).catch((e: any) => { if (live) setError(e.message); });
  return () => { live = false; };
 }, [project.id, project.status, lastJob?.status, lastJob?.activityRev, lastJob?.log]);

 useEffect(() => {
  if (!LIVE_STATUSES.includes(project.status) && !activeJob) return;
  let live = true;
  const timer = setInterval(() => {
   api(`/api/projects/${project.id}/conversation`).then((value) => { if (live) setData(value); }).catch(() => {});
  }, 2000);
  return () => { live = false; clearInterval(timer); };
 }, [project.id, project.status, activeJob]);

 useEffect(() => {
  if (!feedback) return;
  const timer = setTimeout(() => setFeedback(''), 5000);
  return () => clearTimeout(timer);
 }, [feedback]);

 const stream = useMemo(() => buildConversationStream({messages: data.messages, jobs, interactions: data.interactions}), [data, jobs]);
 const artifactHref = useMemo(() => {
  const previewUrl = project.livePreview?.url || project.revisions?.production?.livePreview?.url || null;
  const revisionStage = project.revisions?.production ? 'production' : project.revisions?.plan ? 'plan' : project.revisions?.storyboard ? 'storyboard' : null;
  return (raw: string) => {
   const value = String(raw || '').trim().replace(/^\.\//, '');
   if (!value || /\s/.test(value)) return null;
   if (/^https?:\/\//i.test(value)) return value;
   if (/(^|\/)index\.html$/i.test(value)) return previewUrl || null;
   if (/\.mp4$/i.test(value)) {
    if (/final\.mp4$/i.test(value)) return `/media/${encodeURIComponent(project.id)}/final`;
    if (revisionStage) return `/media/${encodeURIComponent(project.id)}/${revisionStage}`;
    return null;
   }
   if (!/\.(json|md|txt|srt|vtt|wav|mp3|m4a|png|jpe?g|webp|svg|webm)$/i.test(value)) return null;
   let relative = value;
   if (relative === 'check-report.json' || relative === 'BRIEF.md') relative = `skills_producer/context/${relative}`;
   if (!/^(skills_producer\/context\/|audio\/|previews\/|output\/|tools\/|assets\/|public\/)/.test(relative) && !/^[\w.\-\u4e00-\u9fa5]+\.(json|md|txt|srt|vtt|wav|mp3|m4a|png|jpe?g|webp|svg)$/.test(relative)) return null;
   return `/project-file/${encodeURIComponent(project.id)}/${relative.split('/').map(encodeURIComponent).join('/')}`;
  };
 }, [project.id, project.livePreview?.url, project.revisions?.plan?.hash, project.revisions?.production?.hash, project.revisions?.production?.livePreview?.url]);
 const activeJobEntry = jobs.find((job) => ['running', 'queued', 'waiting'].includes(job.status));
 const runningStep = activeJobEntry?.recipe?.steps?.find((step: any) => step.state === 'running');
 const deliveryPending = project.status === 'DELIVERY_REVIEW' && project.checkpoints?.delivery?.status === 'pending' && Boolean(project.revisions?.production);
 const deliveryRevision = project.revisions?.production;
 const pendingAll = useMemo(() => pendingInteractions(stream.entries), [stream]);
 const visiblePending = pendingAll.filter((item) => !dismissed.includes(item.interactionId));

 const send = async () => {
  if (busy || !text.trim()) return;
  setBusy(true);
  setError('');
  try {
   await api(`/api/projects/${project.id}/conversation/message`, {text});
   setText('');
   setFeedback(activeJob ? '消息已排队，当前回复结束后自动发送' : '消息已提交');
   setData(await api(`/api/projects/${project.id}/conversation`));
  } catch (e: any) { setError(e.message); }
  finally { setBusy(false); }
 };

 const answer = async (item: any, value: any) => {
  if (busy) return;
  setBusy(true);
  setError('');
  setInteractionErrors((current) => { const next = {...current}; delete next[item.interactionId]; return next; });
  try {
   await api(`/api/projects/${project.id}/conversation/answer`, {interactionId: item.interactionId, version: item.version, answer: value});
   setFeedback('回答已提交，任务将自动继续');
   setData(await api(`/api/projects/${project.id}/conversation`));
  } catch (e: any) {
   const message = e.message || '提交回答失败';
   setInteractionErrors((current) => ({...current, [item.interactionId]: message}));
   refresh().catch(() => {});
  } finally { setBusy(false); }
 };

 const cancel = async () => {
  if (cancelPending) return;
  setCancelling(true);
  setError('');
  try { await onCancel(); } catch (e: any) { setError(e.message); }
  finally { setCancelling(false); }
 };

 const saveSettings = onSettings ? async (data: {agent?: string; model?: string | null; effort?: string | null}) => {
  try {
   setError('');
   const ok = await onSettings(data);
   if (!ok) { setError('保存执行设置失败'); return false; }
   setFeedback('执行设置已更新，将用于后续任务');
   return true;
  } catch (e: any) { setError(e.message); return false; }
 } : undefined;

 const empty = stream.entries.length === 0 && stream.queue.length === 0;
 const revealPending = () => setDismissed([]);

 return (
  <section className="conversation-workspace" aria-label="创作对话">
   {empty
    ? <div className="cw-empty">
      <div className="cw-empty-icon"><Icon name="thinking" size={26}/></div>
      <h3>一起创作</h3>
      <p>讨论脚本、画面或具体修改，执行过程会显示在这里。</p>
     </div>
    : <MessageHistory entries={stream.entries} busy={busy} interactionErrors={interactionErrors} onAnswer={(item, value) => void answer(item, value)} onDismiss={(item) => setDismissed((current) => current.includes(item.interactionId) ? current : [...current, item.interactionId])} dismissed={dismissed} artifactHref={artifactHref}/>}
   {activeJobEntry && !deliveryPending && <section className="cw-next-step is-running" aria-label="平台进度"><span className="cw-next-badge">平台进行中</span><strong>{activeJobEntry.stage === 'production' ? '制作收尾与成片检查' : activeJobEntry.stage === 'plan' ? '生成创作方案' : '处理本轮任务'}</strong><p>{runningStep ? `${runningStep.label || runningStep.id}${runningStep.detail ? ` · ${runningStep.detail}` : ''}` : '等待 Agent 结束本轮；之后平台会自动自查、渲染并机检。'}</p><small>Agent 交回本轮后会自动进入下一步，完成后这里会出现成片审核入口。</small></section>}
   {deliveryPending && deliveryRevision && <section className="cw-next-step is-ready" aria-label="成片待审核"><span className="cw-next-badge">下一步</span><strong>成片预览已准备好，等待你的审核</strong><p>审片、圈注或直接批准后即可进入高清导出。</p><div className="cw-next-actions"><a className="secondary" href={deliveryRevision.livePreview?.url || `/player/${encodeURIComponent(project.id)}/${encodeURIComponent(deliveryRevision.jobId)}/index.html`} target="_blank" rel="noreferrer">打开实时预览 ↗</a><a className="secondary" href={`/media/${encodeURIComponent(project.id)}/production`} target="_blank" rel="noreferrer">打开审核视频 ↗</a><button type="button" className="primary" onClick={() => onOpenWorkspace?.()}>去审核并批准成片</button></div></section>}
   <PlanScriptCard project={project} onApprovePlan={onApprovePlan} onOpenWorkspace={onOpenWorkspace}/>
   <Composer
    project={project}
    text={text}
    onTextChange={setText}
    onSubmit={() => void send()}
    busy={busy}
    queueing={activeJob}
    cancellable={cancellable}
    cancelPending={cancelPending}
    onCancel={() => void cancel()}
    pendingCount={visiblePending.length}
    onRevealPending={revealPending}
    feedback={feedback}
    error={error}
    onDismissError={() => setError('')}
    agents={agents}
    onSaveSettings={saveSettings}
    queue={stream.queue}
   />
  </section>
 );
}
