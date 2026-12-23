import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildConversationStream, extractTurns} from '../apps/web/src/components/conversation/turns.ts';
import {normalizeQuestions, emptyAnswers, buildAnswerPayload, answersComplete} from '../apps/web/src/components/conversation/questions.ts';
import {formatDuration, elapsedSeconds, messageTimeLabel, stripMarkdownForPreview} from '../apps/web/src/components/conversation/helpers.ts';
import {parseMarkdown, parseInline, safeUrl} from '../apps/web/src/components/conversation/markdown.ts';

test('对话流：排队消息进入托盘，空完成 job 隐藏，待回答交互挂在对应 job 回复块', () => {
 const {entries, queue} = buildConversationStream({
  messages: [
   {id: 'u1', role: 'user', text: '做个预告片', createdAt: '2026-01-01T00:00:00Z'},
   {id: 'a1', role: 'agent', taskId: 'j1', text: '已完成', createdAt: '2026-01-01T00:01:00Z'},
   {id: 'u2', role: 'user', text: '再调整一下', status: 'queued', createdAt: '2026-01-01T00:02:00Z'},
  ],
  jobs: [
   {id: 'j1', status: 'completed', startedAt: '2026-01-01T00:00:10Z', finishedAt: '2026-01-01T00:01:00Z', activity: [{kind: 'tool', id: 't1', tool: 'bash', at: 1}]},
   {id: 'j2', status: 'completed', startedAt: '2026-01-01T00:03:00Z', finishedAt: '2026-01-01T00:04:00Z'},
   {id: 'j3', status: 'waiting', startedAt: '2026-01-01T00:05:00Z', activity: []},
  ],
  interactions: [{interactionId: 'i1', taskId: 'j3', status: 'pending', type: 'choice', question: '选哪个', options: [{label: 'A', value: 'a'}]}],
 });
 assert.deepEqual(queue.map((item) => item.text), ['再调整一下']);
 const ids = entries.map((entry) => entry.id);
 assert.ok(!ids.includes('j2'), 'empty completed job is hidden');
 const reply = entries.find((entry) => entry.kind === 'reply' && entry.id.includes('j3'));
 assert.ok(reply, 'waiting job without message still shows');
 assert.equal(reply.interactions.length, 1);
 assert.equal(reply.outcome, 'waiting');
 assert.equal(entries[0].kind, 'user');
});

test('对话流：带 checkpointId 的待审批挂到 linkedInteractions', () => {
 const {entries} = buildConversationStream({
  messages: [{id: 'u1', role: 'user', text: 'hi', createdAt: '2026-01-01T00:00:00Z'}],
  jobs: [{id: 'j1', status: 'waiting', startedAt: '2026-01-01T00:00:01Z'}],
  interactions: [{interactionId: 'i1', taskId: 'j1', status: 'pending', checkpointId: 'plan', expectedHash: 'h', type: 'approval'}],
 });
 const reply = entries.find((entry) => entry.kind === 'reply');
 assert.equal(reply.interactions.length, 0);
 assert.equal(reply.linkedInteractions.length, 1);
});

test('回合摘要：用户提示、回复预览与等待状态', () => {
 const {entries} = buildConversationStream({
  messages: [
   {id: 'u1', role: 'user', text: '第一轮', createdAt: '2026-01-01T00:00:00Z'},
   {id: 'a1', role: 'agent', taskId: 'j1', text: '**结果**\n已完成', createdAt: '2026-01-01T00:01:00Z'},
   {id: 'u2', role: 'user', text: '第二轮', createdAt: '2026-01-01T00:02:00Z'},
  ],
  jobs: [{id: 'j1', status: 'completed'}, {id: 'j2', status: 'running', startedAt: '2026-01-01T00:02:01Z'}],
 });
 const turns = extractTurns(entries);
 assert.equal(turns.length, 2);
 assert.equal(turns[0].promptText, '第一轮');
 assert.equal(turns[0].replyPreview, '结果 已完成');
 assert.equal(turns[1].replyPending, true);
 assert.equal(turns[1].replyPreview, '');
});

test('问题归一化、回答载荷与完整性', () => {
 const legacy = normalizeQuestions({type: 'choice', question: '颜色', options: [{label: '红', value: 'red'}, {label: '蓝', value: 'blue'}]});
 assert.equal(legacy.length, 1);
 assert.equal(legacy[0].kind, 'choice');
 const batch = normalizeQuestions({
  questions: [
   {id: 'q1', kind: 'choice', question: '选一个', options: [{label: 'A', value: 'a'}, {label: 'B', value: 'b'}], allowAgentDefault: false},
   {id: 'q2', kind: 'multi', question: '多选', options: [{label: 'X', value: 'x'}, {label: 'Y', value: 'y'}]},
   {id: 'q3', question: '备注', allowAgentDefault: true},
  ],
 });
 assert.deepEqual(batch.map((q) => q.kind), ['choice', 'multi', 'question']);
 const answers = emptyAnswers(batch);
 answers.q2 = ['x'];
 answers.q3 = '  尽量快  ';
 assert.equal(answersComplete(batch, answers), false);
 answers.q1 = 'a';
 assert.equal(answersComplete(batch, answers), true);
 assert.deepEqual(buildAnswerPayload(batch, answers), {q1: 'a', q2: ['x'], q3: '尽量快'});
});

test('时间与耗时格式', () => {
 assert.equal(elapsedSeconds('2026-01-01T00:00:00Z', '2026-01-01T00:00:05Z'), 5);
 assert.equal(elapsedSeconds('2026-01-01T00:00:05Z', '2026-01-01T00:00:00Z'), null);
 assert.equal(formatDuration(0), '不到1秒');
 assert.equal(formatDuration(5), '5秒');
 assert.equal(formatDuration(65), '1分钟5秒');
 assert.equal(messageTimeLabel(new Date(2026, 0, 1, 14, 5), new Date(2026, 0, 1, 20, 0)), '14:05');
 assert.equal(messageTimeLabel(new Date(2025, 11, 1, 8, 3), new Date(2026, 0, 1, 20, 0)), '2025-12-01 08:03');
 assert.equal(stripMarkdownForPreview('# 标题\n**粗体** `代码` [链接](https://x.test)'), '标题 粗体 代码 链接');
});

test('Markdown 解析：块级、行内与安全链接', () => {
 const blocks = parseMarkdown('# 标题\n\n段落一\n第二行\n\n- 甲\n- 乙\n\n1. 一\n2. 二\n\n> 引用\n\n```js\nconst a = 1;\n```');
 assert.equal(blocks[0].type, 'heading');
 assert.equal(blocks[0].level, 1);
 assert.equal(blocks[1].type, 'paragraph');
 assert.equal(blocks[2].type, 'list');
 assert.equal(blocks[2].ordered, false);
 assert.equal(blocks[3].type, 'list');
 assert.equal(blocks[3].ordered, true);
 assert.equal(blocks[4].type, 'quote');
 assert.equal(blocks[5].type, 'code');
 assert.equal(blocks[5].language, 'js');
 assert.equal(blocks[5].text, 'const a = 1;');

 const inline = parseInline('看 **粗体** 和 *斜体* 与 `代码` 和 [链接](https://example.com) 以及 [坏](javascript:alert(1))');
 assert.deepEqual(inline.map((token) => token.type), ['text', 'strong', 'text', 'em', 'text', 'code', 'text', 'link', 'text']);
 assert.equal(inline.find((token) => token.type === 'link').href, 'https://example.com');
 assert.equal(safeUrl('javascript:alert(1)'), null);
 assert.equal(safeUrl('/api/x'), '/api/x');
});

test('Markdown 不解析原始 HTML，只作为文本 token', () => {
 const blocks = parseMarkdown('<script>alert(1)</script>\n<img src=x onerror=alert(2)>');
 const inline = parseInline(blocks[0].text);
 assert.ok(blocks.every((block) => block.type === 'paragraph' || block.type === 'list'));
 assert.ok(inline.every((token) => token.type === 'text'));
 assert.match(inline.map((token) => token.text).join(''), /<script>alert\(1\)<\/script>/);
});
