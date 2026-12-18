import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

// A project created in 「拆片复刻」 mode studies one finished breakdown: the
// reference video's shot table, statistics and summary become read-only study
// context (skills_producer/context/reference-breakdown/), while the original
// video and frames stay in the breakdown directory and are never copied into
// the project or rendered. Only the structure (camera, relations, text
// treatments, motion, pacing) is borrowed; copy, characters, visuals and
// sound must all come from the user's own material.

export interface ReferenceBreakdownMeta {
  id: string;
  title: string;
  summary?: string;
  highlights?: string;
  sceneCount: number;
  director?: string;
  source?: string;
  videoFile?: string;
  originalName?: string;
  copiedAt?: string;
}

export interface ReferenceBreakdownSnapshot {
  meta: ReferenceBreakdownMeta;
  scenes: any[];
  shortcuts: Record<string, unknown>;
  documents: Record<string, string>;
  snapshotHash?: string;
}

const ARTIFACT_DIR = ['skills_producer', 'context', 'reference-breakdown'] as const;

/** Build the immutable study snapshot from a finished breakdown record.
 *  Refuses records that are still running, failed, or have no shot table. */
export function buildReferenceSnapshot(record: any): ReferenceBreakdownSnapshot {
  if (!record) throw new Error('拆片记录不存在');
  if (record.stage !== 'ready') throw new Error('所选拆片尚未完成，请等待拆片完成后再创建项目');
  const scenes = record.outputs?.scenes;
  if (!Array.isArray(scenes) || !scenes.length) throw new Error('所选拆片没有镜头表（镜头表.json），不能作为复刻参考');
  const markdown: Record<string, string> = record.outputs?.markdown || {};
  const indexLines = String(markdown['索引.md'] || '').split(/\r?\n/);
  const indexRow = indexLines.find((line: string) => {
    if (!line.startsWith('|')) return false;
    const cells = line.split('|').map((cell: string) => cell.trim());
    return cells.includes(String(record.id)) || cells.includes(String(record.title || ''));
  });
  const cells = indexRow ? indexRow.split('|').map((cell: string) => cell.trim()).filter(Boolean) : [];
  // 索引.md 列：标题 | 来源 | 目录 | 执行者 | 状态 | 镜数 | 一句话亮点
  const source = cells[1] && cells[1] !== '来源' ? cells[1] : undefined;
  const director = cells[3] && cells[3] !== '执行者' ? cells[3] : undefined;
  const highlights = cells.length >= 7 ? cells[cells.length - 1] : undefined;
  return {
    meta: {
      id: String(record.id),
      title: String(record.title || record.id),
      summary: markdown['总结.md'] || undefined,
      highlights,
      sceneCount: scenes.length,
      director,
      source,
      videoFile: record.videoFile || undefined,
      originalName: record.originalName || undefined,
    },
    scenes: scenes.map((scene: any) => ({
      id: scene.id, start: scene.start, end: scene.end,
      line: scene.line || '', kind: scene.kind || '', role: scene.role || '',
      point: scene.point || '', relation: scene.relation || null, impact: scene.impact || '',
      carriers: scene.carriers || [], ground: scene.ground || null, texts: scene.texts || [],
      motion: scene.motion || '', metaphor: scene.metaphor || '', note: scene.note || '',
    })),
    shortcuts: {
      cuts: record.outputs?.cuts?.['切点.txt'] || [],
      suspectedCuts: record.outputs?.cuts?.['切点-疑似.txt'] || [],
      images: (record.outputs?.images || []).map((image: any) => ({path: image.path, group: image.group})),
    },
    documents: Object.fromEntries(Object.entries(markdown).filter(([name]) => /^[\w\u4e00-\u9fff.-]+\.(md|txt)$/.test(name))),
  };
}

/** Write the read-only study context into the task workdir. Text documents
 *  only: the reference video/frames are not copied into the project. */
export async function injectReferenceBreakdown(cwd: string, reference: ReferenceBreakdownSnapshot | null | undefined) {
  if (!hasReferenceBreakdown(reference)) return null;
  const dir = path.join(cwd, ...ARTIFACT_DIR);
  await mkdir(dir, {recursive: true});
  const scenes = reference.scenes || [];
  const meta = reference.meta || ({} as ReferenceBreakdownMeta);
  const totalSeconds = scenes.reduce((total, scene) => total + Math.max(0, Number(scene.end || 0) - Number(scene.start || 0)), 0);
  const index = {
    title: meta.title,
    source: meta.source || meta.originalName || meta.videoFile || '',
    sceneCount: scenes.length,
    totalSeconds: Math.round(totalSeconds * 100) / 100,
    highlights: meta.highlights || '',
    documents: ['镜头表.json', '镜头表.md', '统计.md', '总结.md', '切点.txt'].filter(name => reference.documents?.[name] !== undefined),
    note: '原片与截帧仅用于研究，不随项目复制、不进入成片；复刻时结构、构图与动作可借鉴，文字、角色、画面和声音必须全部换成用户自己的素材。',
  };
  await writeFile(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));
  await writeFile(path.join(dir, '镜头表.json'), JSON.stringify(scenes, null, 2));
  for (const [name, text] of Object.entries(reference.documents || {})) {
    if (!/^[\w\u4e00-\u9fff.-]+\.(md|txt)$/.test(name)) continue;
    await writeFile(path.join(dir, name), String(text));
  }
  return dir;
}

const textSummary = (text: any) => `${text?.content || ''}（${[text?.font, text?.color, text?.treatment, text?.height !== undefined ? text.height + '%高' : ''].filter(Boolean).join('/')}）`;

/** The platform prompt block that tells the agent how to use the study context. */
export function referenceBreakdownNote(reference: ReferenceBreakdownSnapshot | null | undefined) {
  if (!hasReferenceBreakdown(reference)) return '';
  const meta = reference.meta || ({} as ReferenceBreakdownMeta);
  const scenes = reference.scenes || [];
  const lines = scenes.map(scene => {
    const seconds = (Number(scene.end) - Number(scene.start)).toFixed(2);
    return `镜${scene.id} ${Number(scene.start).toFixed(2)}–${Number(scene.end).toFixed(2)}s（${seconds}s）｜${scene.kind || '—'}｜${scene.role || '—'}｜要观众明白：${scene.point || '—'}｜关系：${(scene.relation?.types || []).join('、') || '—'}${scene.relation?.detail ? '（' + scene.relation.detail + '）' : ''}｜载体：${(scene.carriers || []).join('、') || '—'}｜底：${scene.ground?.tone || '—'}${scene.ground?.detail ? '（' + scene.ground.detail + '）' : ''}｜字：${(scene.texts || []).map(textSummary).join('；') || '无'}｜动作：${scene.motion || '—'}｜比喻：${scene.metaphor || '无'}｜特别做法：${scene.note || '无'}｜原口播：${scene.line || '无'}`;
  });
  return `\n【拆片复刻 · 只读参考】本项目基于一次已完成的拆片成果「${meta.title}」（${scenes.length} 镜）进行复刻创作，不重做拆片。
工作目录 skills_producer/context/reference-breakdown/ 提供拆片结果：index.json（索引）、镜头表.json / 镜头表.md（逐镜拆解）、统计.md（节奏与载体/字处理/关系统计）、总结.md（比喻画法、新做法、候选配方）、切点.txt。原片与截帧属于研究资料，不在本项目内；禁止在成片中使用、复制或复刻原片的画面、角色、logo、文字和声音。
复刻规则：
1. 借鉴的是结构而不是内容：逐镜对齐参考的镜头数、时长与切点节奏、画面结构（载体、构图、关系摆法、字的大小与处理、底色调）、动效方向与快慢、比喻的表达方式；把原口播、原文字、原角色、原画面全部替换成用户自己的素材、口播、音频与字幕。
2. 用户上传的音频/字幕/文案是新片的真实口播来源（时间与原文以真实文件为准）；用户上传的图片/视频/录屏只能以真实存在的文件出现在镜头里，不伪造、不把参考截帧当素材、不把待补素材说成已有。参考口播只用来理解每句口播对应的画面做法（role/point/relation）。
3. 用户的口播是主轴：每句口播（音频/SRT/文稿中的完整一句）是原子单位，但允许一个镜头包含多句、或一个长句后续被拆开；新镜头以用户口播的真实起止时间切分。参考镜头时长与新口播不一致时按语义对齐切点，允许合并或拆分参考镜头。切分规则：每个新镜头至少包含用户的一句完整口播（标题镜/无口播镜除外，但必须在 script 中说明），参考的切点只做对齐参考。
4. 每个新镜头都必须在 creative-plan.json 里写 referenceShift，说明它对应哪几个参考镜头；如果和参考不是 1:1（合并 / 拆分 / 新增 / 删去），reason 必须写具体原因（如「参考镜002 10.9s 讲解四个问题，用户第2–3句只有7.4s，合并成一个镜头」）。平台校验：缺 referenceShift、或使用了 merge/split/insert/drop 却没写 reason，方案不会通过。格式：
   "referenceShift":{"referenceScenes":["001"],"relation":"match|merge|split|insert|drop","reason":"match 可省略；其余关系必填"}
   示例（2:1 合并）：{"referenceScenes":["001","002"],"relation":"merge","reason":"…"}；1:1 拆分到多个新镜：每个新镜都写 relation:"split" 并写 reason；参考没有对应而新增的镜头写 {"referenceScenes":[],"relation":"insert","reason":"…"}；参考镜头有做法但用户口播里没有对应内容，在被替代的位置写 {"referenceScenes":["004"],"relation":"drop","reason":"…"}。
5. 镜头表里的原文字（texts[].content）只说明「这里要有多大的字、什么字体/颜色/处理」；新片里每一条字必须换成与用户本段口播匹配的新文字。统计.md 里的载体、字处理和关系做法在新片保持同等水平，不要整套换成别的风格。
6. 素材缺口写入 assets.needs（先查用户素材；确实需要外部检索/生成的写 to_retrieve / to_generate），不要编造素材。
拆片逐镜摘要：
${lines.join('\n') || '（镜头表为空）'}\n`;
}

export function hasReferenceBreakdown(reference: any): reference is ReferenceBreakdownSnapshot {
  return Boolean(reference && Array.isArray(reference.scenes) && reference.scenes.length);
}

/** Short, storage-friendly summary of the reference for the project record. */
export function referenceSummary(reference: ReferenceBreakdownSnapshot) {
  return {
    id: reference.meta.id,
    title: reference.meta.title,
    sceneCount: reference.scenes.length,
    highlights: reference.meta.highlights || '',
    snapshotHash: reference.snapshotHash || null,
    copiedAt: new Date().toISOString(),
  };
}

export const referenceShiftRelations = ['match', 'merge', 'split', 'insert', 'drop'] as const;

/** Validate that every planned scene maps back to the reference breakdown.
 *  Hard failures (no referenceShift, unknown relation, merge/split/insert/drop
 *  without a reason) block the plan; soft warnings (references to scene ids
 *  that do not exist, or reference scenes never accounted for) are returned
 *  for the review page. */
export function validateReferenceShifts(plan: any, reference: ReferenceBreakdownSnapshot) {
  const known = new Set((reference.scenes || []).map((scene: any) => String(scene.id)));
  const scenes = Array.isArray(plan?.scenes) ? plan.scenes : [];
  const problems: string[] = [];
  for (const scene of scenes) {
    const shift = scene?.referenceShift;
    const id = scene?.id || '(未命名镜头)';
    if (!shift || typeof shift !== 'object' || Array.isArray(shift)) { problems.push(`${id} 缺少 referenceShift（必须说明对应哪个参考镜头）`); continue; }
    if (!Array.isArray(shift.referenceScenes)) { problems.push(`${id} referenceShift.referenceScenes 必须是数组`); continue; }
    const relation = shift.relation;
    if (!referenceShiftRelations.includes(relation)) { problems.push(`${id} referenceShift.relation 无效：${String(relation)}（只能是 ${referenceShiftRelations.join('/')}）`); continue; }
    if (relation === 'match' && shift.referenceScenes.length !== 1) problems.push(`${id} relation=match 时必须且只能对应 1 个参考镜头`);
    if (relation === 'merge' && shift.referenceScenes.length < 2) problems.push(`${id} relation=merge 时必须对应至少 2 个参考镜头`);
    if (relation === 'split' && shift.referenceScenes.length !== 1) problems.push(`${id} relation=split 时必须只对应 1 个参考镜头`);
    if ((relation === 'insert' || relation === 'drop') && shift.referenceScenes.length) problems.push(`${id} relation=${relation} 时 referenceScenes 必须为空数组`);
    if (relation !== 'match' && !String(shift.reason || '').trim()) problems.push(`${id} relation=${relation} 必须写 referenceShift.reason 说明调整原因`);
    for (const refId of shift.referenceScenes) if (!known.has(String(refId))) problems.push(`${id} 引用了不存在的参考镜头：${refId}`);
  }
  const warnings: string[] = [];
  const covered = new Set<string>();
  for (const scene of scenes) for (const refId of scene?.referenceShift?.referenceScenes || []) covered.add(String(refId));
  if (scenes.length && problems.length === 0) {
    const missing = [...known].filter(id => !covered.has(id));
    if (missing.length) warnings.push(`参考镜头 ${missing.join('、')} 在新方案中没有被用到，也没有镜头以 relation=drop 写明原因`);
  }
  return { problems, warnings };
}

/** The review-table rows for 拆片复刻: one row per planned scene with what it
 *  borrows from the reference and what the user's own material will show. */
export function referenceAlignmentRows(plan: any, reference: ReferenceBreakdownSnapshot) {
  const byId = new Map((reference.scenes || []).map((scene: any) => [String(scene.id), scene]));
  return (Array.isArray(plan?.scenes) ? plan.scenes : []).map((scene: any) => {
    const shift = scene?.referenceShift || null;
    const refIds: string[] = Array.isArray(shift?.referenceScenes) ? shift.referenceScenes.map(String) : [];
    return {
      sceneId: scene.id,
      referenceScenes: refIds.map((id: string) => {
        const ref: any = byId.get(id);
        return ref ? { id, start: ref.start, end: ref.end, kind: ref.kind, role: ref.role, point: ref.point, motion: ref.motion, carriers: ref.carriers } : { id };
      }),
      relation: shift?.relation || null,
      reason: shift?.reason || '',
      narration: scene.narration || '',
      durationSeconds: scene.durationSeconds ?? null,
      purpose: scene.purpose || '',
      visual: scene.visual || '',
      assets: scene.assets || [],
      assetRefs: scene.assetRefs || [],
    };
  });
}
