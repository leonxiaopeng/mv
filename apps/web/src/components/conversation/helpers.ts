// Time, duration and text formatting for the conversation workbench.
// Ported and adapted from LoopForge chatbot/src/api.js and message-info.js
// (MIT, Copyright (C) 2026 Tencent). See NOTICE.md.

export function elapsedSeconds(startedAt?: string, finishedAt?: string): number | null {
 const start = Date.parse(String(startedAt || ''));
 const end = Date.parse(String(finishedAt || ''));
 if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end < start) return null;
 return Math.floor((end - start) / 1000);
}

export function formatDuration(seconds: number): string {
 if (seconds < 1) return '不到1秒';
 const hours = Math.floor(seconds / 3600);
 const minutes = Math.floor((seconds % 3600) / 60);
 const rest = seconds % 60;
 return `${hours ? `${hours}小时` : ''}${minutes ? `${minutes}分钟` : ''}${rest || (!hours && !minutes) ? `${rest}秒` : ''}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function validDate(value: any): Date | null {
 if (!value) return null;
 const date = new Date(value);
 return Number.isFinite(date.getTime()) && date.getFullYear() > 1970 ? date : null;
}

export function fullTime(value?: string): string {
 const date = validDate(value);
 return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` : '未上报';
}

/** Short label: 14:05 today, 10-31 14:05 this year, 2025-12-01 14:05 before. */
export function messageTimeLabel(date: Date, now = new Date()): string {
 const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
 if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return time;
 const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
 return date.getFullYear() === now.getFullYear() ? `${day} ${time}` : `${date.getFullYear()}-${day} ${time}`;
}

const MAX_PROMPT_CHARS = 220;
const MAX_PREVIEW_CHARS = 320;

export function truncateChars(text: string, limit: number): string {
 const chars = Array.from(text);
 return chars.length <= limit ? text : chars.slice(0, limit).join('') + '…';
}

export function collapseWhitespace(text: string): string {
 return String(text || '').replace(/\s+/g, ' ').trim();
}

export function stripMarkdownForPreview(source = ''): string {
 let text = String(source || '');
 if (!text.trim()) return '';
 text = text
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, body) => ` ${body} `)
  .replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))*\)/g, '$1')
  .replace(/^#{1,6}\s+/gm, '')
  .replace(/^\s{0,3}>\s?/gm, '')
  .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
  .replace(/`([^`]+)`/g, '$1')
  .replace(/\*\*([^*]+)\*\*/g, '$1')
  .replace(/__([^_]+)__/g, '$1')
  .replace(/~~([^~]+)~~/g, '$1')
  .replace(/(^|[\s(「『（【])\*([^*\n]+)\*(?=[\s).,!?:;」』）】]|$)/g, '$1$2')
  .replace(/(^|[\s(「『（【])_([^_\n]+)_(?=[\s).,!?:;」』）】]|$)/g, '$1$2');
 return collapseWhitespace(text);
}

export function summarizeUserPrompt(message: any): {text: string; fallback: boolean} {
 const cleaned = collapseWhitespace(message?.text || message?.content || '');
 if (cleaned) return {text: truncateChars(cleaned, MAX_PROMPT_CHARS), fallback: false};
 return {text: '（空消息）', fallback: true};
}

export function summarizeReplyText(text: string): string {
 const source = String(text || '');
 const stripped = stripMarkdownForPreview(source);
 return stripped ? truncateChars(stripped, MAX_PREVIEW_CHARS) : '';
}
