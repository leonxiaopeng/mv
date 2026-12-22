// Reusable diagnostic script copied into the shared agent context on demand.
const materialCheckModuleUrl=new URL('./check.ts',import.meta.url).href;
export const materialCheckScript=`#!/usr/bin/env node
// 素材创作初稿自检：在项目工作目录直接运行 node skills_producer/context/check-material-draft.mjs
import path from 'node:path';
const {checkMaterialDraft}=await import(${JSON.stringify(materialCheckModuleUrl)});
const cwd=path.resolve(process.argv[2]||process.cwd());
const report=await checkMaterialDraft(cwd);
const {scenes,durationFrames,fps,durationSeconds,narrationFile,sfxEvents,sfxAssets}=report.info;
console.log(report.ok?'[素材校验] 通过':'[素材校验] 未通过');
console.log(\`镜头 \${scenes} 个；总帧 \${durationFrames}；fps \${fps??'未知'}；时长 \${durationSeconds??'未知'}s；音效事件 \${sfxEvents} 个；共享音效 \${sfxAssets} 个\${narrationFile?\`；口播 \${narrationFile}\`:''}\`);
for(const warning of report.warnings)console.log(\`提示：\${warning}\`);
for(const error of report.errors)console.log(\`错误：\${error}\`);
if(!report.ok)process.exitCode=1;
`;
