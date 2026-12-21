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
  width?: number;
  height?: number;
  aspect?: string;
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
  const videoInfo = record.videoInfo && typeof record.videoInfo === 'object' ? record.videoInfo : null;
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
      width: Number.isFinite(Number(videoInfo?.width)) && Number(videoInfo?.width) > 0 ? Number(videoInfo.width) : undefined,
      height: Number.isFinite(Number(videoInfo?.height)) && Number(videoInfo?.height) > 0 ? Number(videoInfo.height) : undefined,
      aspect: typeof videoInfo?.aspect === 'string' ? videoInfo.aspect : undefined,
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
    ...(meta.width && meta.height ? {width: meta.width, height: meta.height} : {}),
    ...(meta.aspect ? {aspect: meta.aspect} : {}),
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


/** The platform prompt block that tells the agent how to use the study context. */
export function referenceBreakdownNote(reference: ReferenceBreakdownSnapshot | null | undefined) {
  if (!hasReferenceBreakdown(reference)) return '';
  const meta = reference.meta || ({} as ReferenceBreakdownMeta);
  const scenes = reference.scenes || [];
  const frame = meta.width && meta.height ? `原片 ${meta.width}×${meta.height}${meta.aspect ? `（约 ${meta.aspect}）` : ''}；` : '';
  return `\n【拆片复刻 · 只读参考】用户选用了「${meta.title}」（${scenes.length} 镜）。${frame}拆片逐镜摘要与统计见 skills_producer/context/reference-breakdown/镜头表.json、镜头表.md、统计.md、总结.md。先以用户素材设计叙事，借鉴结构与节奏，可重排、合并、拆分、删减或新增镜头，不要求逐镜复刻；禁止在成片中使用原片的画面、文字和声音；新片文字依据用户素材和创作要求；已有口播时与实际口播匹配，未提供口播或音频时由 Skill 规划新配音、配乐或无口播方案，交用户审核。成片画面比例按项目设置（task.aspect），参考原片比例只作结构依据。方案 scenes[].referenceShift 登记参考镜头、relation（match/merge/split/insert/drop）及非 match 的原因。\n`;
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
