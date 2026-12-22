import {access,readFile,writeFile,mkdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const defaultRegistry=fileURLToPath(new URL('../../../../config/sound-tools.json',import.meta.url));
const expand=(value:string)=>value.startsWith('~/')?path.join(os.homedir(),value.slice(2)):path.resolve(value);
const exists=async(file:string,mode=constants.R_OK)=>{try{await access(file,mode);return true}catch{return false}};

/** Resource discovery is advisory. A broken optional tool never stops production. */
export async function prepareSoundTools(cwd:string,registryFile=process.env.STUDIO_SOUND_TOOLS_REGISTRY||defaultRegistry,libraryIndex:string|null=null){
 const warnings:string[]=[];let config:any={tools:[]};
 try{config=JSON.parse(await readFile(registryFile,'utf8'));if(config.schemaVersion!==1||!Array.isArray(config.tools))throw new Error('格式无效')}
 catch(error:any){warnings.push('音效注册表不可用，继续制作：'+error.message);config={tools:[]}}
 const tools=await Promise.all(config.tools.map(async(tool:any)=>{
  try{
   if(typeof tool.id!=='string'||typeof tool.role!=='string'||typeof tool.root!=='string'||tool.entry!=='SKILL.md')throw new Error('注册项无效');
   const root=expand(process.env[tool.rootEnv]||tool.root);
   const missingFiles:string[]=[];
   for(const file of [tool.entry,...(tool.requiredFiles||[])]){
    if(typeof file!=='string'||path.isAbsolute(file)||file.split(/[\\/]/).includes('..'))throw new Error('资源路径无效');
    if(!await exists(path.join(root,file)))missingFiles.push(file);
   }
   const command=tool.command?expand(process.env[tool.commandEnv]||tool.command):undefined;
   return {...tool,root,available:!missingFiles.length,missingFiles,...(command?{command,commandAvailable:await exists(command,constants.X_OK)}:{}),validation:'not-run'};
  }catch(error:any){warnings.push(`音效工具 ${tool?.id||'?'} 已降级：${error.message}`);return {id:tool?.id,available:false,validation:'not-run',error:error.message}}
 }));
 const dir=path.join(cwd,'skills_producer/context');await mkdir(dir,{recursive:true});
 await writeFile(path.join(dir,'sound-tools.json'),JSON.stringify({
  schemaVersion:1,tools,warnings,libraryIndex,preferences:config.preferences||{},fallback:config.fallback||['reuse-local','omit-optional-sfx','report-unchecked'],
  cueShape:{fps:30,events:[{id:'s01-door',sceneId:'s01',eventId:'contact',plannedFrame:30,description:'关门',file:'audio/door.wav',source:{kind:'library',id:'asset-id',url:'source',license:'license',parameters:{}}}]},
  actualShape:{events:[{id:'contact',sceneId:'s01',localFrame:25}]},
  outputs:['sound-plan.json','motion-events.json','audio/sound-review.json'],resolvedCues:'.runtime/sound/sfx-cues.json',
  rules:[
   '工具角色、偏好与降级策略来自本文件（可由用户修改配置）；工具是否可用以 available 为准，validation 仅为 not-run，不代表通过',
   '平台按 sceneId 与事件帧解析声音事件并合成混音；sound-plan.json 中的事件记录 id、sceneId、source（文件/库/工具与许可）、参数与帧',
   '未执行或无法执行的检查记为未检查，不作为通过；工具的降级与缺失如实记录',
   '只写当前任务目录；工具安装目录只读，输出使用绝对路径',
   '禁止自动上传音频；外部审听或上传需用户明确授权'
  ]
 },null,2));
 return tools.filter(tool=>tool.available).map(tool=>tool.root);
}
