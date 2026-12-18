import {copyFile, mkdir, readdir, readFile, stat, writeFile} from 'node:fs/promises';
import {existsSync,readdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 风格库（Style library）：整片视觉风格参考，比如 Lemo-Opuscar 的 99 种影片风格。
// 和「Skill 自己的动效资源」不同：这里读的是独立安装的本机风格库目录，每套库
// 用 styles/<slug>/style.json + poster.jpg + STYLE.md 描述一种整片风格。
// 平台只做展示、记录选择和把风格摘要注入给 Agent；原始 STYLE.md 不会复制进
// 项目目录，也不会整体转交（Lemo-Opuscar 的文档是 CC BY-NC，只允许拿来给自己
// 做片子）。

export interface StyleLibraryEntry {
  id: string;
  library: string;
  libraryTitle: string;
  name: string;
  nameCn: string;
  category: string;
  categoryEn: string;
  film: string;
  filmCn: string;
  line: string;
  lineCn: string;
  uses: string[];
  poster: boolean;
}

export interface StyleLibraryInfo {
  id: string;
  title: string;
  description: string;
  root: string;
  attribution: string;
  license: string;
  url: string;
  note: string;
  recommendedModel?: string;
  count: number;
}

interface LibrarySpec {
  id: string;
  title: string;
  description: string;
  // Directories checked in order; first one whose styles contain <slug>/style.json wins.
  candidates: () => string[];
  env: string;
  attribution: string;
  license: string;
  url: string;
  note: string;
  recommendedModel?: string;
}

const home = (...parts: string[]) => path.join(os.homedir(), ...parts);

const LIBRARIES: LibrarySpec[] = [{
  id: 'lemo-opuscar',
  title: 'Lemo-Opuscar 风格库',
  description: '99 种整片影片风格（纸质立体书、水彩、印刷版画、立体微缩、仪表仪器、剪辑纪实等），每种带风格描述与样片海报。',
  // 依次检查：环境变量指定的库根目录（仓库根或 styles 目录都行）、skill 安装时
  // 下载的 ~/lemo-opuscar、Claude Code 插件市场里的 lemolab 目录。
  candidates: () => [process.env.STYLE_LIBRARY_ROOT || '', home('lemo-opuscar'), home('.claude', 'plugins', 'marketplaces', 'lemolab'), home('.claude', 'plugins', 'cache', 'lemolab')].filter(Boolean),
  env: 'STYLE_LIBRARY_ROOT',
  attribution: 'Lemo-Opuscar by Lemomo (LemoLab) · https://github.com/lemomo-ai/lemo-opuscar',
  license: '风格文档 CC BY-NC 4.0（署名的非商用）；样片海报 CC BY 4.0',
  url: 'https://lemomo-ai.github.io/lemo-opuscar/',
  note: '原库说明：这些风格是为 Claude 模型调校的（Claude Fable / Opus / Sonnet，建议 high effort）；其他模型可能复现得不够好。风格文档非商用授权，用风格做的成片归你所有。',
  recommendedModel: 'claude',
}];

const hasStyleJson = (dir: string) => {
  try { return readdirSync(dir).some(name => existsSync(path.join(dir, name, 'style.json'))) } catch { return false }
};

async function resolveLibraryRoot(spec: LibrarySpec) {
  for (const candidate of spec.candidates()) {
    try {
      if (!(await stat(candidate)).isDirectory()) continue;
      // The style directory itself, or a clone/install root with styles/ inside it.
      if (hasStyleJson(candidate) && existsSync(path.join(candidate, 'README.md'))) return candidate;
      const nested = path.join(candidate, 'styles');
      if (hasStyleJson(nested)) return nested;
      if (hasStyleJson(candidate)) return candidate;
    } catch {}
  }
  return null;
}

async function readLibrary(spec: LibrarySpec) {
  const root = await resolveLibraryRoot(spec);
  if (!root) return { info: null as StyleLibraryInfo | null, entries: [] as StyleLibraryEntry[] };
  let names: string[] = [];
  try { names = await readdir(root, {withFileTypes: true}).then(entries => entries.filter(entry => entry.isDirectory()).map(entry => entry.name)) } catch { return { info: null, entries: [] } }
  const entries: StyleLibraryEntry[] = [];
  for (const name of names.sort()) {
    if (name.startsWith('_') || name.startsWith('.')) continue;
    let raw: any;
    try { raw = JSON.parse(await readFile(path.join(root, name, 'style.json'), 'utf8')) } catch { continue }
    // `my-style` 是「做成自己的风格」的教学模板，不是可选风格。
    if (!raw?.slug || raw.slug === 'my-style' || /[^a-z0-9-]/.test(raw.slug)) continue;
    entries.push({
      id: name, library: spec.id, libraryTitle: spec.title,
      name: String(raw.en || raw.slug), nameCn: String(raw.cn || ''), category: String(raw.category_cn || raw.category_en || '未分类'), categoryEn: String(raw.category_en || ''),
      film: String(raw.film || ''), filmCn: String(raw.film_cn || ''),
      line: String(raw.line || ''), lineCn: String(raw.line_cn || ''),
      uses: Array.isArray(raw.uses) ? raw.uses.map(String).slice(0, 8) : [],
      poster: existsSync(path.join(root, name, 'poster.jpg')),
    });
  }
  const info: StyleLibraryInfo = {id: spec.id, title: spec.title, description: spec.description, root, attribution: spec.attribution, license: spec.license, url: spec.url, note: spec.note, recommendedModel: spec.recommendedModel, count: entries.length};
  return {info, entries};
}

export async function listStyleLibraries() {
  const libraries: StyleLibraryInfo[] = [];
  const styles: StyleLibraryEntry[] = [];
  for (const spec of LIBRARIES) {
    const {info, entries} = await readLibrary(spec);
    if (info && entries.length) { libraries.push(info); styles.push(...entries) }
  }
  return {libraries, styles};
}

/** Resolve one style by library + id, used to validate the create form and to
 *  render its poster. */
export async function findStyle(libraryId: string, styleId: string) {
  const spec = LIBRARIES.find(item => item.id === libraryId);
  if (!spec || !/^[a-z0-9-]+$/.test(styleId)) return null;
  const root = await resolveLibraryRoot(spec);
  if (!root) return null;
  const dir = path.join(root, styleId);
  try { await readFile(path.join(dir, 'style.json'), 'utf8') } catch { return null }
  const { entries } = await readLibrary(spec);
  const entry = entries.find(item => item.id === styleId) || null;
  // The poster lives in the style's own directory, next to its style.json.
  return entry ? {...entry, dir} : null;
}

/** The summary stored on the project and the prompt block handed to the agent.
 *  The raw STYLE.md text is not copied: the library's licence lets a film use
 *  the style but not redistribute the docs. */
export function styleSnapshot(entry: StyleLibraryEntry) {
  return {library: entry.library, libraryTitle: entry.libraryTitle, styleId: entry.id, name: entry.name, nameCn: entry.nameCn, category: entry.category, film: entry.film, filmCn: entry.filmCn, line: entry.line, lineCn: entry.lineCn, uses: entry.uses, attribution: 'Lemo-Opuscar by Lemomo (LemoLab) · https://github.com/lemomo-ai/lemo-opuscar'};
}

export function styleLibraryNote(style: any) {
  if (!style?.styleId) return '';
  const label = [style.nameCn, style.name].filter(Boolean).join(' · ');
  const hasRules = style._hasStyleDoc !== false;
  const hasPoster = style._hasPoster !== false;
  return `\n【整片风格参考 · 风格库】用户从风格库「${style.libraryTitle || style.library}」选择了整片视觉风格：${label}（${style.category || ''}；样片《${style.film || style.filmCn || '—'}》）。风格描述：${style.lineCn || ''}${style.line ? ' / ' + style.line : ''}。适用题材：${(style.uses || []).join('、') || '未注明'}。
${hasRules ? '本风格的完整规则文档已放在工作目录 skills_producer/context/style/STYLE.md（只读）：动手前和做分镜/关键帧时必须完整读一遍，按其材质、配色、字体、运动、镜头语法与常见坑执行，并在方案和分镜的 design 里写明如何落实（至少写出配色、字体、运动各一条）。\n' : ''}${hasPoster ? '风格样片海报：skills_producer/context/style/poster.jpg（只读，可打开查看画面气质，不要当作成片素材插入）。\n' : ''}用法：把整片画面的材质、配色、字形、运动质感和镜头语法统一到这个风格，同时继续遵守所选 Skill 的流程与用户的素材/口播；风格是视觉外衣，不改变镜头内容与事实。不要照搬示例样片里的人物、logo、文字或情节。规则文档只供本项目使用，不要把它复制进交付物或原样转发。
要求（署名）：如果成片或交付文件里引用了这个风格库，请在交付说明或片尾注记中写明「${style.attribution || ''}」（协议：风格文档 CC BY-NC 4.0，样片海报 CC BY 4.0）。`;
}

/** Write the selected style's full rule document (STYLE.md) and poster into
 *  the task workspace as read-only context. The raw rules are copied into the
 *  project workspace for the agent to read, never stored in the project record
 *  or uploaded anywhere. Returns which files were written. */
export async function injectStyleContext(cwd: string, style: any) {
  if (!style?.styleId) return null;
  const spec = LIBRARIES.find(item => item.id === style.library);
  if (!spec) return null;
  const root = await resolveLibraryRoot(spec);
  if (!root) return null;
  const dir = path.join(cwd, 'skills_producer', 'context', 'style');
  await mkdir(dir, {recursive: true});
  const result = {dir, rules: false, poster: false};
  for (const name of ['STYLE.md', 'style.json']) {
    try {
      const source = path.join(root, String(style.styleId), name);
      const target = path.join(dir, name === 'STYLE.md' ? 'STYLE.md' : 'style.json');
      await mkdir(path.dirname(target), {recursive: true});
      await writeFile(target, await readFile(source, 'utf8'));
      if (name === 'STYLE.md') result.rules = true;
    } catch {}
  }
  try {
    const poster = path.join(root, String(style.styleId), 'poster.jpg');
    await copyFile(poster, path.join(dir, 'poster.jpg'));
    result.poster = true;
  } catch {}
  return result;
}
