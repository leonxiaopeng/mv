import {useEffect, useRef, useState} from 'react';
import {Icon} from './icons';

// Composer region ported from LoopForge chatbot/src/App.jsx (composer +
// queued messages tray, MIT, Copyright (C) 2026 Tencent). Adapted to the
// studio's project settings and send/cancel actions. See NOTICE.md.

const EFFORTS: [string, string][] = [['', '跟随 CLI 默认'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']];

type AgentOption = {id: string; ok?: boolean; detail?: any};

function defaultModelOf(agents: AgentOption[], agentId: string): string {
 const agent = agents.find((item) => item.id === agentId);
 const detail = agent?.detail && typeof agent.detail === 'object' ? agent.detail : null;
 return typeof detail?.defaultModel === 'string' ? detail.defaultModel : '';
}

export function QueueTray({queue}: {queue: {id: string; text: string; at: string}[]}) {
 if (!queue.length) return null;
 return (
  <section className="queued-messages" aria-label="排队中的消息">
   <ol className="queued-messages-list">
    {queue.map((item) => (
     <li key={item.id} className="queued-message">
      <Icon name="queue" size={14} className="queued-message-icon"/>
      <span className="queued-message-text" title={item.text}>{item.text || '（空消息）'}</span>
      <span className="queued-message-state" title="当前回复结束后自动发送">已排队</span>
     </li>
    ))}
   </ol>
  </section>
 );
}

export function Composer({
 project, agents = [], text, onTextChange, onSubmit, busy, queueing, cancellable, cancelPending, onCancel,
 pendingCount, onRevealPending, feedback, error, onDismissError, onSaveSettings, queue = [],
}: {
 project: any;
 agents?: AgentOption[];
 text: string;
 onTextChange: (value: string) => void;
 onSubmit: () => void;
 busy: boolean;
 queueing: boolean;
 cancellable: boolean;
 cancelPending: boolean;
 onCancel: () => void;
 pendingCount: number;
 onRevealPending: () => void;
 feedback: string;
 error: string;
 onDismissError: () => void;
 onSaveSettings?: (data: {agent?: string; model?: string | null; effort?: string | null}) => Promise<boolean>;
 queue?: {id: string; text: string; at: string}[];
}) {
 const textareaRef = useRef<HTMLTextAreaElement>(null);
 const [menu, setMenu] = useState<'' | 'agent' | 'model' | 'effort'>('');
 const [saving, setSaving] = useState('');
 const [modelDraft, setModelDraft] = useState('');
 const agentId = project?.creation?.agent || '';
 const model = project?.creation?.model || '';
 const effort = project?.creation?.effort || '';
 const effortLabel = EFFORTS.find(([value]) => value === effort)?.[1] || '跟随 CLI 默认';
 const defaultModel = defaultModelOf(agents, agentId);
 const modelLabel = model || (defaultModel ? `默认 ${defaultModel}` : 'CLI 默认');
 const settingsDisabled = !onSaveSettings || (project?.jobs || []).some((job: any) => ['queued', 'running'].includes(job.status));
 const settingsTitle = settingsDisabled ? '任务运行中，结束后可修改执行设置' : '执行设置只影响后续新任务';

 useEffect(() => {
  if (!menu) return;
  const onDown = (event: PointerEvent) => {
   if (!(event.target as HTMLElement)?.closest?.('[data-cw-menu]')) setMenu('');
  };
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(''); };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('keydown', onKey);
  return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
 }, [menu]);

 useEffect(() => { if (menu !== 'model') setModelDraft(model); }, [menu, model]);

 const save = async (key: 'agent' | 'model' | 'effort', data: {agent?: string; model?: string | null; effort?: string | null}) => {
  if (!onSaveSettings || saving) return;
  setSaving(key);
  try { await onSaveSettings(data); } finally { setSaving(''); setMenu(''); }
 };

 const toggleMenu = (next: 'agent' | 'model' | 'effort') => {
  if (settingsDisabled) return;
  setMenu((current) => (current === next ? '' : next));
 };

 const canSend = Boolean(text.trim()) && !busy;
 const agentOptions = agents.length ? agents : agentId ? [{id: agentId, ok: true}] : [];
 return (
  <>
   <div className="composer-region">
    <div className="composer-column">
     {pendingCount > 0 && (
      <div className="cw-pending-bar" role="status">
       <Icon name="alert" size={14}/>
       <span>还有 {pendingCount} 个问题待回答</span>
       <button type="button" onClick={onRevealPending}>回答问题</button>
      </div>
     )}
     {error && (
      <div className="chat-error" role="alert">
       <span>{error}</span>
       <button type="button" className="icon-button" aria-label="关闭提示" onClick={onDismissError}><Icon name="close" size={14}/></button>
      </div>
     )}
     <div className="composer-stack">
     <QueueTray queue={queue}/>
     <div className="composer">
      <textarea
       ref={textareaRef}
       aria-label="与你的 Agent 对话"
       rows={2}
       placeholder="描述你希望如何修改…"
       value={text}
       onChange={(event) => {
        onTextChange(event.target.value);
        const el = event.target;
        el.style.height = 'auto';
        el.style.height = Math.min(el.scrollHeight, 220) + 'px';
       }}
       onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
         event.preventDefault();
         if (canSend) onSubmit();
        }
       }}
      />
      <footer className="composer-toolbar">
       <div className="cw-menu-anchor" data-cw-menu>
        <button type="button" className="cw-effort-trigger" disabled={settingsDisabled} title={settingsTitle} aria-label={`执行器 ${agentId || '未设置'}`} aria-haspopup="menu" aria-expanded={menu === 'agent'} onClick={() => toggleMenu('agent')}>
         <Icon name="terminal" size={14}/><span>{agentId || '选择执行器'}</span><Icon name="chevron" size={12}/>
        </button>
        {menu === 'agent' && (
         <div className="cw-effort-menu cw-settings-menu" role="menu" aria-label="执行器">
          <span className="cw-menu-label">执行器</span>
          {agentOptions.map((option) => (
           <button key={option.id} type="button" role="menuitemradio" aria-checked={option.id === agentId} className={option.id === agentId ? 'is-checked' : ''} disabled={option.ok === false || saving === 'agent'} onClick={() => void save('agent', {agent: option.id})}>
            <span>{option.id}{option.ok === false ? '（不可用）' : ''}</span>{option.id === agentId && <Icon name="check" size={13}/>}
           </button>
          ))}
          {!agentOptions.length && <span className="cw-menu-empty">当前没有可用执行器</span>}
         </div>
        )}
       </div>
       <div className="cw-menu-anchor" data-cw-menu>
        <button type="button" className="cw-effort-trigger" disabled={settingsDisabled} title={settingsTitle} aria-label={`模型 ${modelLabel}`} aria-haspopup="menu" aria-expanded={menu === 'model'} onClick={() => toggleMenu('model')}>
         <span>{modelLabel}</span><Icon name="chevron" size={12}/>
        </button>
        {menu === 'model' && (
         <div className="cw-effort-menu cw-settings-menu cw-model-menu" role="menu" aria-label="模型">
          <span className="cw-menu-label">模型</span>
          <p className="cw-menu-hint">{defaultModel ? `留空使用 CLI 默认模型（${defaultModel}）。` : '留空使用 CLI 默认模型。'}</p>
          <input className="cw-model-input" value={modelDraft} placeholder={defaultModel || 'CLI 默认模型'} aria-label="模型 ID" onChange={(event) => setModelDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void save('model', {model: modelDraft.trim() || null}); }}/>
          <div className="cw-menu-actions">
           <button type="button" disabled={saving === 'model'} onClick={() => void save('model', {model: modelDraft.trim() || null})}>{saving === 'model' ? '保存中…' : '保存模型'}</button>
          </div>
         </div>
        )}
       </div>
       <div className="cw-menu-anchor" data-cw-menu>
        <button type="button" className="cw-effort-trigger" disabled={settingsDisabled} title={settingsTitle} aria-label={`思考强度 ${effortLabel}`} aria-haspopup="menu" aria-expanded={menu === 'effort'} onClick={() => toggleMenu('effort')}>
         <Icon name="thinking" size={14}/><span>思考强度 {effortLabel}</span><Icon name="chevron" size={12}/>
        </button>
        {menu === 'effort' && (
         <div className="cw-effort-menu" role="menu" aria-label="思考强度">
          <span className="cw-menu-label">思考强度</span>
          {EFFORTS.map(([value, label]) => (
           <button key={value || 'default'} type="button" role="menuitemradio" aria-checked={effort === value} className={effort === value ? 'is-checked' : ''} disabled={saving === 'effort'} onClick={() => void save('effort', {effort: value || null})}>
            <span>{label}</span>{effort === value && <Icon name="check" size={13}/>}
           </button>
          ))}
         </div>
        )}
       </div>
       <span className="toolbar-spacer"/>
       {cancellable && (
        <button type="button" className="send-button stop" aria-label="停止任务" title="停止当前任务" disabled={cancelPending} onClick={onCancel}>
         {cancelPending ? <Icon name="spinner" size={15}/> : <Icon name="stop" size={14}/>}
        </button>
       )}
       <button type="button" className="send-button" aria-label={queueing ? '排队发送' : '发送消息'} title={queueing ? '当前回复结束后自动发送' : '发送消息'} disabled={!canSend} onClick={onSubmit}>
        <Icon name="send" size={18}/>
       </button>
      </footer>
     </div>
     </div>
     <small className="composer-hint">Enter 发送 · Shift + Enter 换行</small>
     {feedback && <p className="conversation-feedback" role="status">{feedback}</p>}
    </div>
   </div>
  </>
 );
}
