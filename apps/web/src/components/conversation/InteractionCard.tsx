import {useEffect, useMemo, useState} from 'react';
import {normalizeQuestions, emptyAnswers, answersComplete, isAnswered, buildAnswerPayload, type Question} from './questions.ts';
import {Icon} from './icons';

// In-stream answer / approval card, modelled on LoopForge's NativeApprovalPanel
// (MIT, Copyright (C) 2026 Tencent) and adapted to the studio's interaction
// protocol (questions, choices, text, approval). See NOTICE.md.

const stageNames: Record<string, string> = {analysis: '素材分析', plan: '创作方案', keyframes: '关键帧与分镜', storyboard: '首镜样片', production: '整片制作', conversation: '对话'};

function ArtifactRef({refValue}: {refValue: string}) {
 if (!refValue.startsWith('/')) return <div className="cw-artifact-ref"><span>关联产物：{refValue}</span></div>;
 const isImage = /\.(png|jpe?g|webp|gif)(\?|$)/i.test(refValue);
 const isVideo = /\.(mp4|webm)(\?|$)/i.test(refValue);
 return (
  <div className="cw-artifact-ref">
   <a href={refValue} target="_blank" rel="noreferrer">查看关联产物：{refValue}</a>
   {isImage && <img src={refValue} alt="关联图片预览" loading="lazy"/>}
   {isVideo && <video src={refValue} controls preload="metadata"/>}
  </div>
 );
}

function QuestionField({question, value, onChange}: {question: Question; value: any; onChange: (value: any) => void}) {
 if (question.kind === 'question') {
  return (
   <div className={`interaction-question kind-${question.kind}`}>
    <div className="interaction-question-title"><strong>{question.question}</strong></div>
    {question.context && <p className="muted">{question.context}</p>}
    <textarea value={String(value || '')} onChange={(event) => onChange(event.target.value)} placeholder={question.placeholder || '请输入你的回答'} aria-label={question.question}/>
    {question.allowAgentDefault && <small className="muted">留空时由 Agent 自行决定。</small>}
   </div>
  );
 }
 const multi = question.kind === 'multi';
 return (
  <div className={`interaction-question kind-${question.kind}`}>
   <div className="interaction-question-title"><strong>{question.question}</strong><span className="badge">{multi ? '可多选' : '单选'}</span></div>
   {question.context && <p className="muted">{question.context}</p>}
   <div className="interaction-options">
    {question.options.map((option) => {
     const checked = multi ? Array.isArray(value) && value.includes(option.value) : value === option.value;
     return (
      <label key={option.value}>
       <input type={multi ? 'checkbox' : 'radio'} name={`${question.id}-${option.value}`} checked={checked} onChange={() => {
        if (!multi) return onChange(option.value);
        const list: string[] = Array.isArray(value) ? value : [];
        onChange(list.includes(option.value) ? list.filter((entry) => entry !== option.value) : [...list, option.value]);
       }}/>
       <span>{option.label}</span>
      </label>
     );
    })}
   </div>
   {question.allowAgentDefault && <small className="muted">留空时由 Agent 自行决定。</small>}
  </div>
 );
}

export function InteractionCard({item, busy, error, onAnswer, onDismiss, linked = false}: {
 item: any;
 busy: boolean;
 error?: string;
 onAnswer: (item: any, value: any) => void;
 onDismiss?: () => void;
 linked?: boolean;
}) {
 const questions = useMemo(() => (item.type === 'approval' ? [] : normalizeQuestions(item)), [item]);
 const [answers, setAnswers] = useState<Record<string, any>>(() => emptyAnswers(questions));
 useEffect(() => { setAnswers(emptyAnswers(questions)); }, [item.interactionId, item.version]);
 const summary = item.question || questions.map((question) => question.question).filter(Boolean).join('；') || '请确认';
 if (linked) {
  return (
   <section className="native-approval cw-interaction is-linked" aria-label="待审核作品">
    <div className="native-approval-head">
     <span className="native-approval-badge">待审核</span>
     <strong className="native-approval-summary">{summary}</strong>
     <span className="native-approval-kind">{stageNames[item.stage] || item.stage || '审核'}</span>
    </div>
    <p className="native-approval-risk"><Icon name="alert" size={13}/>该请求已与当前作品版本的人工审批合并，请使用作品审核区的批准或返修按钮。</p>
    {item.artifactRefs?.map((refValue: string) => <ArtifactRef key={refValue} refValue={refValue}/>)}
   </section>
  );
 }
 const isApproval = item.type === 'approval';
 return (
  <section className="native-approval cw-interaction" aria-label="等待你的决定" aria-live="polite">
   <div className="native-approval-head">
    <span className="native-approval-badge">等待决定</span>
    <strong className="native-approval-summary">{isApproval ? summary : item.source === 'platform' ? '确认创作决策' : 'Agent 有问题需要你决定'}</strong>
    <span className="native-approval-kind">{stageNames[item.stage] || item.stage || '对话'}</span>
    {onDismiss && <button type="button" className="cw-card-dismiss" onClick={onDismiss} aria-label="稍后处理" title="稍后处理">稍后处理</button>}
   </div>
   {item.artifactRefs?.map((refValue: string) => <ArtifactRef key={refValue} refValue={refValue}/>)}
   {isApproval
    ? <div className="native-approval-actions">
      <button type="button" className="is-deny" disabled={busy} onClick={() => onAnswer(item, 'reject')}>拒绝此请求</button>
      <button type="button" className="primary" disabled={busy} onClick={() => onAnswer(item, 'approve')}>{busy ? '正在提交…' : '批准此请求'}</button>
     </div>
    : <>
      <div className="cw-interaction-questions">
       {questions.map((question) => <QuestionField key={question.id} question={question} value={answers[question.id]} onChange={(value) => setAnswers((current) => ({...current, [question.id]: value}))}/>)}
      </div>
      <div className="native-approval-actions cw-interaction-footer">
       <small>{questions.filter((question) => isAnswered(question, answers[question.id])).length} / {questions.length} 已回答{busy ? ' · 正在提交…' : ''}</small>
       <button type="button" className="primary" disabled={busy || !answersComplete(questions, answers)} onClick={() => onAnswer(item, buildAnswerPayload(questions, answers))}>提交并继续 →</button>
      </div>
     </>}
   {error && <p role="alert" className="native-approval-error">{error}</p>}
   <p className="native-approval-expiry">当前任务已暂停，提交回答后自动继续。</p>
  </section>
 );
}
