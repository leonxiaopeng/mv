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
    : <MessageHistory entries={stream.entries} busy={busy} interactionErrors={interactionErrors} onAnswer={(item, value) => void answer(item, value)} onDismiss={(item) => setDismissed((current) => current.includes(item.interactionId) ? current : [...current, item.interactionId])} dismissed={dismissed}/>}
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
