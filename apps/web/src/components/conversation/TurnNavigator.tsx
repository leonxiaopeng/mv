import {useCallback, useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import type {TurnSummary} from './turns.ts';

// Ported from LoopForge chatbot/src/TurnNavigator.jsx and turn-navigator.css
// (MIT, Copyright (C) 2026 Tencent). See NOTICE.md.

const HOVER_OPEN_DELAY = 45;
const HOVER_CLOSE_DELAY = 140;

function nearTick(rail: HTMLElement | null, event: {clientY: number; target: any}, count: number): number | null {
 const direct = event.target?.closest?.('[data-turn-index]');
 if (direct) {
  const parsed = Number(direct.dataset.turnIndex);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed < count) return parsed;
 }
 const ticks = rail?.querySelectorAll('[data-turn-index]');
 if (!ticks?.length || !Number.isFinite(event.clientY)) return null;
 let best: number | null = null;
 let bestDistance = Infinity;
 ticks.forEach((el: any) => {
  const rect = el.getBoundingClientRect();
  if (!rect.height && !rect.top && !rect.bottom) return;
  const dist = Math.abs(event.clientY - (rect.top + rect.height / 2));
  if (dist < bestDistance) {
   bestDistance = dist;
   best = Number(el.dataset.turnIndex);
  }
 });
 return best;
}

export function TurnNavigator({turns, activeIndex, onJump}: {turns: TurnSummary[]; activeIndex: number; onJump: (turn: TurnSummary, index: number) => void}) {
 const count = turns.length;
 const resolvedActive = count ? Math.min(count - 1, Math.max(0, activeIndex >= 0 ? activeIndex : count - 1)) : -1;
 const [open, setOpen] = useState(false);
 const [hovered, setHovered] = useState<number | null>(null);
 const navRef = useRef<HTMLElement>(null);
 const railRef = useRef<HTMLButtonElement>(null);
 const listRef = useRef<HTMLOListElement>(null);
 const openTimer = useRef<any>(null);
 const closeTimer = useRef<any>(null);
 const popoverId = `turn-nav-popover-${useId().replace(/[^a-z0-9]/gi, '')}`;
 const clearTimers = useCallback(() => {
  if (openTimer.current) { clearTimeout(openTimer.current); openTimer.current = null; }
  if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
 }, []);
 useEffect(() => clearTimers, [clearTimers]);
 useEffect(() => {
  if (!open) { setHovered(null); return; }
  const onPointerDown = (event: PointerEvent) => { if (!navRef.current?.contains(event.target as Node)) { clearTimers(); setOpen(false); } };
  const onBlur = () => { clearTimers(); setOpen(false); };
  document.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('blur', onBlur);
  return () => { document.removeEventListener('pointerdown', onPointerDown); window.removeEventListener('blur', onBlur); };
 }, [open, clearTimers]);
 const scheduleOpen = useCallback((index: number | null = null) => {
  if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
  if (index !== null) setHovered(index);
  if (open || openTimer.current) return;
  openTimer.current = setTimeout(() => { openTimer.current = null; setOpen(true); }, HOVER_OPEN_DELAY);
 }, [open]);
 const scheduleClose = useCallback(() => {
  if (openTimer.current) { clearTimeout(openTimer.current); openTimer.current = null; }
  if (closeTimer.current) clearTimeout(closeTimer.current);
  closeTimer.current = setTimeout(() => { closeTimer.current = null; setOpen(false); }, HOVER_CLOSE_DELAY);
 }, []);
 useLayoutEffect(() => {
  if (!open) return;
  const item = listRef.current?.querySelector(`[data-turn-nav-item="${resolvedActive}"]`);
  if (item && listRef.current) listRef.current.scrollTop = Math.max(0, (item as HTMLElement).offsetTop - listRef.current.clientHeight / 2);
 }, [open, resolvedActive]);
 if (!count) return null;
 const previewIndex = hovered !== null && hovered >= 0 && hovered < count ? hovered : resolvedActive;
 const previewTurn = turns[previewIndex] || turns[resolvedActive] || null;
 const previewBody = previewTurn?.replyPreview || (previewTurn?.replyPending ? '正在生成回复…' : '暂无回复');
 const trigger = (index: number, fromKeyboard = false) => {
  const turn = turns[index];
  if (!turn) return;
  clearTimers();
  setHovered(null);
  setOpen(false);
  onJump(turn, index);
  if (fromKeyboard) railRef.current?.focus({preventScroll: true});
 };
 return (
  <nav className="turn-nav" aria-label="对话目录" ref={navRef}>
   <button
    ref={railRef}
    type="button"
    className={`turn-nav-rail-btn${open ? ' is-open' : ''}`}
    aria-label="对话目录"
    aria-expanded={open}
    aria-controls={open ? popoverId : undefined}
    onPointerEnter={(event) => { if (event.pointerType !== 'touch') scheduleOpen(nearTick(railRef.current, event, count)); }}
    onPointerMove={(event) => {
     if (event.pointerType === 'touch') return;
     const idx = nearTick(railRef.current, event, count);
     if (idx !== null) setHovered(idx);
     if (!open) scheduleOpen(idx); else if (closeTimer.current) clearTimeout(closeTimer.current);
    }}
    onPointerLeave={(event) => { if (event.pointerType !== 'touch') scheduleClose(); }}
    onPointerDown={(event) => { if (event.detail === 0) railRef.current?.focus(); }}
    onClick={(event) => {
     if (!open) { clearTimers(); setOpen(true); return; }
     const idx = nearTick(railRef.current, event, count);
     if (event.detail === 0) { clearTimers(); setOpen(false); return; }
     if (idx !== null) trigger(idx);
    }}
    onKeyDown={(event) => {
     if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); clearTimers();
      const start = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : resolvedActive;
      setHovered(start); setOpen(true);
     } else if (event.key === 'Escape' && open) { event.preventDefault(); clearTimers(); setOpen(false); }
    }}
   >
    <span className="turn-nav-ticks" aria-hidden="true">
     {turns.map((turn, index) => (
      <span key={turn.id} data-turn-index={index} data-distance={Math.min(3, Math.abs(index - (open ? previewIndex : resolvedActive)))} className={`turn-nav-tick${index === resolvedActive ? ' is-active' : ''}${open && index === previewIndex ? ' is-hovered' : ''}`}/>
     ))}
    </span>
   </button>
   {open && (
    <div id={popoverId} className="turn-nav-popover" role="region" aria-label="对话目录列表" onPointerEnter={() => { if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; } }} onPointerLeave={scheduleClose}
     onKeyDown={(event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); clearTimers(); setOpen(false); railRef.current?.focus({preventScroll: true}); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-turn-nav-item]') || []);
      if (!buttons.length) return;
      const current = buttons.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : event.key === 'ArrowDown' ? (current < 0 ? 0 : (current + 1) % buttons.length) : (current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length);
      const target = buttons[next];
      const turnIndex = Number(target.dataset.turnNavItem);
      setHovered(turnIndex);
      target.focus({preventScroll: true});
     }}>
     <ol className="turn-nav-list" ref={listRef}>
      {turns.map((turn, index) => {
       const isCurrent = index === resolvedActive;
       const isPreview = index === previewIndex;
       return (
        <li key={turn.id} className="turn-nav-list-row">
         <button type="button" data-turn-nav-item={index} className={`turn-nav-item${isCurrent ? ' is-current' : ''}${isPreview ? ' is-preview' : ''}`} aria-current={isCurrent ? 'true' : undefined}
          onPointerEnter={() => setHovered(index)} onFocus={() => setHovered(index)} onClick={(event) => trigger(index, event.detail === 0)}>
          <span className="turn-nav-item-text">{turn.promptText}</span>
         </button>
        </li>
       );
      })}
     </ol>
     <div className="turn-nav-preview">
      <p className={`turn-nav-preview-text${previewTurn?.replyPending || !previewTurn?.replyPreview ? ' is-pending' : ''}`}>{previewBody}</p>
     </div>
    </div>
   )}
  </nav>
 );
}
