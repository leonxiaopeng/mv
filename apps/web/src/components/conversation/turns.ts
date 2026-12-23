// Merge the project's messages, jobs and pending interactions into one ordered
// conversation stream. Pure data — no React, no DOM — so it is testable in Node.
// Structure follows LoopForge's turn model (chatbot/src/turn-navigator.js,
// MIT, Copyright (C) 2026 Tencent). See NOTICE.md.

import {summarizeReplyText, summarizeUserPrompt, truncateChars, collapseWhitespace} from './helpers.ts';

export type StreamEntry =
 | {kind: 'user'; id: string; at: string; text: string; queued: boolean; messageIndex: number}
 | {
    kind: 'reply';
    id: string;
    at: string;
    job?: any;
    text: string;
    outcome: '' | 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
    interactions: any[];
    linkedInteractions: any[];
   };

export type TurnSummary = {
 id: string;
 entryIndex: number;
 promptText: string;
 replyPreview: string;
 replyPending: boolean;
};

const outcomeOf = (job: any): StreamEntry extends infer _ ? any : any => {
 if (!job) return '';
 if (['queued', 'running', 'waiting', 'failed', 'cancelled', 'completed'].includes(job.status)) return job.status;
 return '';
};

export function entryVisibleJob(job: any): boolean {
 if (!job) return false;
 if (Array.isArray(job.activity) && job.activity.length) return true;
 if (job.log) return true;
 return ['queued', 'running', 'waiting', 'failed', 'cancelled'].includes(job.status);
}

export function buildConversationStream(input: {messages?: any[]; jobs?: any[]; interactions?: any[]} = {}): {
 entries: StreamEntry[];
 queue: {id: string; text: string; at: string}[];
} {
 const messages = Array.isArray(input.messages) ? input.messages : [];
 const jobs = Array.isArray(input.jobs) ? input.jobs : [];
 const interactions = Array.isArray(input.interactions) ? input.interactions : [];
 const queue = messages
  .filter((message) => message?.role === 'user' && message.status === 'queued')
  .map((message) => ({id: String(message.id || ''), text: String(message.text || ''), at: String(message.createdAt || '')}));
 const visible = messages.filter((message) => !(message?.role === 'user' && message.status === 'queued'));
 const jobsById = new Map<string, any>();
 for (const job of jobs) if (job?.id) jobsById.set(String(job.id), job);

 const agentByTask = new Map<string, any[]>();
 const looseAgent: any[] = [];
 for (const message of visible) {
  if (message?.role !== 'agent') continue;
  if (message.taskId) {
   const list = agentByTask.get(String(message.taskId)) || [];
   list.push(message);
   agentByTask.set(String(message.taskId), list);
  } else looseAgent.push(message);
 }

 let seq = 0;
 const entries: any[] = [];
 const usedJobs = new Set<string>();
 const pushReply = (key: string, job: any, agentMessages: any[]) => {
  const text = agentMessages.map((message) => String(message?.text || '')).filter(Boolean).join('\n\n');
  const agentAt = agentMessages[0]?.createdAt || '';
  entries.push({
   kind: 'reply',
   id: `reply-${key}`,
   at: String(job?.startedAt || job?.createdAt || agentAt || ''),
   job,
   text,
   outcome: outcomeOf(job),
   interactions: [],
   linkedInteractions: [],
   _taskId: key,
   _seq: seq++,
  });
 };

 const userEntries: any[] = [];
 for (const [index, message] of visible.entries()) {
  if (message?.role !== 'user') continue;
  userEntries.push({
   kind: 'user',
   id: String(message.id || `user-${index}`),
   at: String(message.createdAt || ''),
   text: String(message.text || ''),
   queued: false,
   messageIndex: index,
   _seq: seq++,
  });
 }
 entries.push(...userEntries);

 for (const [taskId, list] of agentByTask) {
  const job = jobsById.get(taskId);
  if (job) usedJobs.add(taskId);
  pushReply(taskId, job, list);
 }
 for (const message of looseAgent) {
  entries.push({
   kind: 'reply',
   id: String(message.id || `agent-${seq}`),
   at: String(message.createdAt || ''),
   job: undefined,
   text: String(message.text || ''),
   outcome: outcomeOf(undefined) as any,
   interactions: [],
   linkedInteractions: [],
   _taskId: '',
   _seq: seq++,
  });
 }
 for (const job of jobs) {
  if (!job?.id || usedJobs.has(String(job.id))) continue;
  if (!entryVisibleJob(job)) continue;
  pushReply(String(job.id), job, []);
 }

 for (const item of interactions) {
  if (item?.status !== 'pending') continue;
  const taskId = String(item.taskId || '');
  let entry = taskId ? entries.find((candidate) => candidate.kind === 'reply' && candidate._taskId === taskId) : null;
  if (!entry) {
   const job = jobsById.get(taskId);
   pushReply(taskId || `interaction-${item.interactionId}`, job, []);
   entry = entries[entries.length - 1];
   if (!entry.at) entry.at = String(item.createdAt || '');
  }
  if (item.checkpointId && item.expectedHash) entry.linkedInteractions.push(item);
  else entry.interactions.push(item);
 }

 entries.sort((a, b) => {
  const at = Date.parse(a.at);
  const bt = Date.parse(b.at);
  const an = Number.isFinite(at) ? at : 0;
  const bn = Number.isFinite(bt) ? bt : 0;
  if (an !== bn) return an - bn;
  if (a.kind !== b.kind) return a.kind === 'user' ? -1 : 1;
  return a._seq - b._seq;
 });

 return {
  entries: entries.map(({_taskId, _seq, ...entry}) => entry as StreamEntry),
  queue,
 };
}

function replyTraceText(job: any): string {
 if (!job) return '';
 const texts: string[] = [];
 for (const event of job.activity || []) {
  if (event?.kind === 'text' && event.text) texts.push(String(event.text));
 }
 return texts.join('\n\n');
}

export function extractTurns(entries: StreamEntry[]): TurnSummary[] {
 const turns: TurnSummary[] = [];
 for (let i = 0; i < entries.length; i++) {
  const entry = entries[i];
  if (entry.kind !== 'user') continue;
  let preview = '';
  let pending = false;
  let lastReply: StreamEntry | null = null;
  for (let j = i + 1; j < entries.length && entries[j].kind !== 'user'; j++) {
   const reply = entries[j] as any;
   lastReply = reply;
   const fromText = summarizeReplyText(reply.text);
   const fromTrace = fromText ? '' : summarizeReplyText(replyTraceText(reply.job));
   const candidate = fromText || fromTrace;
   if (candidate) preview = candidate;
  }
  const isLastTurn = !entries.slice(i + 1).some((candidate) => candidate.kind === 'user');
  if (!preview && isLastTurn && lastReply && ['running', 'queued', 'waiting'].includes((lastReply as any).outcome)) pending = true;
  turns.push({
   id: `turn-${entry.id}`,
   entryIndex: i,
   promptText: summarizeUserPrompt({text: entry.text}).text,
   replyPreview: preview,
   replyPending: pending,
  });
 }
 return turns;
}

export function firstPendingInteraction(entries: StreamEntry[], dismissed: string[]): any | null {
 for (const entry of entries) {
  if (entry.kind !== 'reply') continue;
  for (const item of entry.interactions) {
   if (!dismissed.includes(item.interactionId)) return item;
  }
 }
 return null;
}

export function pendingInteractions(entries: StreamEntry[]): any[] {
 const out: any[] = [];
 for (const entry of entries) if (entry.kind === 'reply') out.push(...entry.interactions);
 return out;
}

export function hiddenPreview(text: string): string {
 return truncateChars(collapseWhitespace(text), 80);
}
