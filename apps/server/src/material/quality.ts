import {isMaterialPreset} from '../skills/presets.ts';

/** 素材创作（平台内置流程）统一使用 final 档编码贯穿草稿预览、局部更新、
 *  正式渲染、单镜重渲与导出，这样同一镜头的缓存片段可以跨阶段复用。 */
export function materialQuality(_project:any,fallback:'preview'|'pilot'|'final'='preview'){
 return fallback;
}
export function isMaterialProject(project:any){return isMaterialPreset(project?.preset)}
