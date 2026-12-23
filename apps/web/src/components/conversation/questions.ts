// Normalize interaction questions and build the answer payload the server
// expects. Mirrors apps/server/src/workflow/agent-view.ts
// normalizeInteractionQuestions without importing server code.

export type Question = {
 id: string;
 kind: 'choice' | 'multi' | 'question';
 question: string;
 context: string;
 options: {label: string; value: string}[];
 multiple: boolean;
 placeholder: string;
 allowAgentDefault: boolean;
};

export function normalizeQuestions(item: any): Question[] {
 if (!item) return [];
 const legacy = !(Array.isArray(item.questions) && item.questions.length);
 if (!legacy) {
  return item.questions.map((entry: any, index: number) => {
   const options = Array.isArray(entry?.options)
    ? entry.options.filter((option: any) => option && typeof option.label === 'string' && typeof option.value === 'string').map((option: any) => ({label: option.label, value: option.value}))
    : [];
   const explicitKind = entry?.kind === 'choice' || entry?.kind === 'multi' || entry?.kind === 'question' ? entry.kind : null;
   let kind: Question['kind'] = entry?.multiple ? (explicitKind === 'question' ? 'question' : 'multi') : explicitKind || (options.length > 0 ? 'choice' : 'question');
   if (options.length === 0) kind = 'question';
   return {
    id: String(entry?.id || `q${index + 1}`),
    kind,
    question: String(entry?.question || ''),
    context: entry?.context ? String(entry.context) : '',
    options,
    multiple: Boolean(entry?.multiple) || kind === 'multi',
    placeholder: entry?.placeholder ? String(entry.placeholder) : '',
    allowAgentDefault: entry?.allowAgentDefault !== false,
   };
  });
 }
 const type = item.type;
 const options = Array.isArray(item.options)
  ? item.options.filter((option: any) => option && typeof option.label === 'string' && typeof option.value === 'string').map((option: any) => ({label: option.label, value: option.value}))
  : [];
 let kind: Question['kind'] = type === 'choice' ? (item.multiple ? 'multi' : 'choice') : 'question';
 if (options.length === 0) kind = 'question';
 return [
  {
   id: 'answer',
   kind,
   question: String(item.question || ''),
   context: item.context ? String(item.context) : '',
   options,
   multiple: Boolean(item.multiple) || kind === 'multi',
   placeholder: item.placeholder ? String(item.placeholder) : '',
   allowAgentDefault: item.allowAgentDefault !== false,
  },
 ];
}

export function emptyAnswers(questions: Question[]): Record<string, string | string[]> {
 const out: Record<string, string | string[]> = {};
 for (const question of questions) out[question.id] = question.kind === 'multi' ? [] : '';
 return out;
}

export function isAnswered(question: Question, value: any): boolean {
 if (question.kind === 'multi') return Array.isArray(value) && value.length > 0;
 return typeof value === 'string' && value.trim().length > 0;
}

export function answersComplete(questions: Question[], answers: Record<string, any>): boolean {
 return questions.every((question) => question.allowAgentDefault !== false || isAnswered(question, answers[question.id]));
}

export function buildAnswerPayload(questions: Question[], answers: Record<string, any>): Record<string, string | string[]> {
 const payload: Record<string, string | string[]> = {};
 for (const question of questions) {
  const value = answers[question.id];
  if (question.kind === 'multi') payload[question.id] = Array.isArray(value) ? value.map(String) : [];
  else if (question.kind === 'choice') payload[question.id] = typeof value === 'string' ? value : '';
  else payload[question.id] = typeof value === 'string' ? value.trim() : '';
 }
 return payload;
}
