import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {StreamEntry, TurnSummary} from './turns.ts';
import {extractTurns} from './turns.ts';
import {fullTime, messageTimeLabel, validDate} from './helpers.ts';
import {ReplyTrace} from './ReplyTrace';
import {RichText} from './RichText';
import {InteractionCard} from './InteractionCard';
import {TurnNavigator} from './TurnNavigator';
import {Icon} from './icons';

// Message stage ported from LoopForge chatbot/src/MessageHistory.jsx and
// chatbot/src/styles.css (MIT, Copyright (C) 2026 Tencent). See NOTICE.md.

const PAGE_SIZE = 40;

function CopyButton({value, label}: {value: string; label: string}) {
 const [copied, setCopied] = useState(false);
 return (
  <button type="button" className="icon-button" aria-label={copied ? '已复制' : label} title={copied ? '已复制' : label} onClick={async () => {
   try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    else {
     const area = document.createElement('textarea');
     area.value = value;
     document.body.append(area);
     area.select();
     document.execCommand('copy');
     area.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
   } catch { setCopied(false); }
  }}>
   <Icon name={copied ? 'check' : 'copy'} size={14}/>
  </button>
 );
}

function TimeLabel({value}: {value: string}) {
 const date = validDate(value);
 if (!date) return null;
 return <time className="message-time" dateTime={date.toISOString()} title={fullTime(value)}>{messageTimeLabel(date)}</time>;
}

function activeTurnFor(turns: TurnSummary[], scroller: HTMLDivElement | null): number {
 if (!turns.length) return -1;
 if (turns.length === 1) return 0;
 if (!scroller) return turns.length - 1;
 const containerRect = scroller.getBoundingClientRect();
 const rendered: {turnIndex: number; top: number}[] = [];
 turns.forEach((turn, index) => {
  const node = scroller.querySelector(`[data-entry-index="${turn.entryIndex}"]`);
  if (node) rendered.push({turnIndex: index, top: node.getBoundingClientRect().top - containerRect.top});
 });
 if (!rendered.length) return turns.length - 1;
 const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
 const distanceFromBottom = Math.max(0, maxScroll - scroller.scrollTop);
 const bottomBlend = maxScroll > 0 && distanceFromBottom < 80 ? Math.max(0, Math.min(1, 1 - distanceFromBottom / 80)) : maxScroll === 0 ? 1 : 0;
 const baseAnchor = Math.min(180, Math.max(72, scroller.clientHeight * 0.34));
 const bottomAnchor = Math.max(baseAnchor, scroller.clientHeight - 72);
 const anchorY = baseAnchor + (bottomAnchor - baseAnchor) * bottomBlend;
 let active = rendered[0].turnIndex;
 for (const entry of rendered) {
  if (entry.top <= anchorY) active = entry.turnIndex;
  else break;
 }
 return active;
}

export function MessageHistory({
 entries, busy, interactionErrors, onAnswer, onDismiss, dismissed, artifactHref,
}: {
 entries: StreamEntry[];
 busy: boolean;
 interactionErrors: Record<string, string>;
 onAnswer: (item: any, value: any) => void;
 onDismiss: (item: any) => void;
 dismissed: string[];
 artifactHref?: (value: string) => string | null;
}) {
 const [first, setFirst] = useState(0);
 const [activeTurn, setActiveTurn] = useState(-1);
 const scrollerRef = useRef<HTMLDivElement>(null);
 const columnRef = useRef<HTMLDivElement>(null);
 const followRef = useRef(true);
 const lastTopRef = useRef(0);
 const jumpLockRef = useRef<{index: number; follow: boolean; nextTop: number; until: number} | null>(null);
 const anchorRef = useRef<{row: Element; top: number} | null>(null);
 const pendingJumpRef = useRef<{localIndex: number; turnIndex: number; instant: boolean} | null>(null);
 const measureFrame = useRef(0);

 const tailStart = Math.max(0, entries.length - PAGE_SIZE);
 const start = Math.min(first, tailStart);
 const turns = useMemo(() => extractTurns(entries), [entries]);

 const measure = useCallback(() => {
  const scroller = scrollerRef.current;
  if (!turns.length) { setActiveTurn(-1); return; }
  const lock = jumpLockRef.current;
  if (lock && performance.now() < lock.until) { setActiveTurn(Math.min(lock.index, turns.length - 1)); return; }
  if (lock) jumpLockRef.current = null;
  const next = activeTurnFor(turns, scroller);
  setActiveTurn((prev) => (prev === next ? prev : next));
 }, [turns]);
 const scheduleMeasure = useCallback(() => {
  if (measureFrame.current) return;
  measureFrame.current = requestAnimationFrame(() => { measureFrame.current = 0; measure(); });
 }, [measure]);
 useEffect(() => () => { if (measureFrame.current) cancelAnimationFrame(measureFrame.current); }, []);
 useEffect(() => { measure(); scheduleMeasure(); }, [measure, scheduleMeasure, start, entries.length]);

 // Follow the newest content while the reader stays near the bottom.
 useLayoutEffect(() => {
  const scroller = scrollerRef.current;
  if (!scroller || !followRef.current) return;
  scroller.scrollTop = scroller.scrollHeight;
 }, [entries.length, start]);

 const performJump = useCallback((jump: {localIndex: number; turnIndex: number; instant: boolean}, fromKeyboard = false) => {
  const scroller = scrollerRef.current;
  if (!scroller) return false;
  const target = scroller.querySelector(`[data-entry-index="${jump.localIndex}"]`);
  if (!target) return false;
  const containerRect = scroller.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const rawTop = scroller.scrollTop + (targetRect.top - containerRect.top) - 24;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const nextTop = Math.max(0, Math.min(rawTop, maxScroll));
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const targetFollow = maxScroll - nextTop < 110;
  followRef.current = targetFollow;
  if (!followRef.current) setFirst((prev) => Math.min(prev || start, start));
  lastTopRef.current = scroller.scrollTop;
  jumpLockRef.current = {index: jump.turnIndex, follow: targetFollow, nextTop, until: performance.now() + 550};
  setActiveTurn(jump.turnIndex);
  scroller.scrollTo({top: nextTop, behavior: jump.instant || reduced ? 'auto' : 'smooth'});
  target.classList.add('is-turn-nav-target');
  setTimeout(() => target.classList.remove('is-turn-nav-target'), 1150);
  if (fromKeyboard) {
   if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
   (target as HTMLElement).focus({preventScroll: true});
  }
  return true;
 }, [start]);

 useLayoutEffect(() => {
  const pending = pendingJumpRef.current;
  if (pending && performJump(pending)) { pendingJumpRef.current = null; anchorRef.current = null; return; }
  const saved = anchorRef.current;
  const scroller = scrollerRef.current;
  if (saved && scroller && saved.row.isConnected) scroller.scrollTop += saved.row.getBoundingClientRect().top - saved.top;
  anchorRef.current = null;
 }, [start, performJump]);

 const handleJump = useCallback((turn: TurnSummary, turnIndex: number, fromKeyboard = false) => {
  const jump = {localIndex: turn.entryIndex, turnIndex, instant: turn.entryIndex < start};
  if (turn.entryIndex < start) {
   anchorRef.current = null;
   pendingJumpRef.current = jump;
   setFirst(Math.max(0, turn.entryIndex - 4));
   return;
  }
  pendingJumpRef.current = null;
  performJump(jump, fromKeyboard);
 }, [start, performJump]);

 const showEarlier = () => {
  const row = scrollerRef.current?.querySelector('[data-entry-index]');
  if (row) anchorRef.current = {row, top: row.getBoundingClientRect().top};
  setFirst(Math.max(0, start - PAGE_SIZE));
 };

 const onScroll = (event: React.UIEvent<HTMLDivElement>) => {
  const el = event.currentTarget;
  const prevTop = lastTopRef.current;
  lastTopRef.current = el.scrollTop;
  const lock = jumpLockRef.current;
  if (lock && performance.now() < lock.until) {
   followRef.current = lock.follow;
   if (Math.abs(el.scrollTop - lock.nextTop) <= 2) jumpLockRef.current = null;
   scheduleMeasure();
   return;
  }
  jumpLockRef.current = null;
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
  const scrollingUp = el.scrollTop < prevTop - 2;
  followRef.current = scrollingUp ? distance < 12 : distance < 110;
  scheduleMeasure();
 };

 const renderEntry = (entry: StreamEntry, index: number) => {
  if (entry.kind === 'user') {
   return (
    <article key={entry.id} className="message user" data-entry-index={index}>
     <div className="message-body">
      <div className="message-author"><span>你</span><TimeLabel value={entry.at}/></div>
      <div className="user-bubble">{entry.text}</div>
      <div className="user-actions"><CopyButton value={entry.text} label="复制消息"/></div>
     </div>
    </article>
   );
  }
  const live = ['running', 'queued', 'waiting'].includes(entry.outcome);
  const visibleInteractions = entry.interactions.filter((item) => !dismissed.includes(item.interactionId));
  const hasBody = Boolean(entry.text) || visibleInteractions.length > 0 || entry.linkedInteractions.length > 0;
  return (
   <article key={entry.id} className={`message assistant${live ? ' live' : ''}`} data-entry-index={index} data-outcome={entry.outcome || undefined}>
    <ReplyTrace job={entry.job} live={live} startedAt={entry.job?.startedAt || entry.job?.createdAt || entry.at} finishedAt={entry.job?.finishedAt} fallbackLog={entry.job?.log}/>
    {hasBody && (
     <div className="message-body">
      {entry.text && <RichText text={entry.text} artifactHref={artifactHref}/>}
      {entry.linkedInteractions.map((item) => <InteractionCard key={item.interactionId} item={item} busy={busy} onAnswer={onAnswer} linked/>)}
      {visibleInteractions.map((item) => (
       <InteractionCard key={`${item.interactionId}-${item.version}`} item={item} busy={busy} error={interactionErrors[item.interactionId]} onAnswer={onAnswer} onDismiss={() => onDismiss(item)}/>
      ))}
     </div>
    )}
    <div className="message-actions">
     <TimeLabel value={entry.at}/>
     {entry.text && <CopyButton value={entry.text} label="复制回复"/>}
     {entry.job?.stage && <span className="cw-stage-chip">{stageLabel(entry.job.stage)}</span>}
    </div>
   </article>
  );
 };

 return (
  <div className="message-stage">
   <div className="message-scroll" ref={scrollerRef} onScroll={onScroll}>
    <div className="message-column" ref={columnRef}>
     {start > 0 && <button type="button" className="message-history-more" onClick={showEarlier}>显示更早的消息</button>}
     {entries.slice(start).map((entry, offset) => renderEntry(entry, start + offset))}
    </div>
   </div>
   <TurnNavigator turns={turns} activeIndex={activeTurn} onJump={(turn, index) => handleJump(turn, index)}/>
  </div>
 );
}

const STAGE_LABELS: Record<string, string> = {analysis: '素材分析', plan: '创作方案', keyframes: '关键帧与分镜', storyboard: '首镜样片', production: '整片制作', conversation: '对话', export: '导出', 'review-repair': '返修'};
function stageLabel(stage: string) {
 return STAGE_LABELS[stage] || stage;
}
