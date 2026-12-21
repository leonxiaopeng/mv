import {access,readFile,writeFile,mkdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const defaultRegistry=fileURLToPath(new URL('../../../../config/sound-tools.json',import.meta.url));
const expand=(value:string)=>value.startsWith('~/')?path.join(os.homedir(),value.slice(2)):path.resolve(value);
const exists=async(file:string,mode=constants.R_OK)=>{try{await access(file,mode);return true}catch{return false}};

/** Resource discovery is advisory. A broken optional tool never stops production. */
export async function prepareSoundTools(cwd:string,registryFile=process.env.STUDIO_SOUND_TOOLS_REGISTRY||defaultRegistry){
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
 let library:any={entries:[]};try{library=JSON.parse(await readFile(path.join(dir,'library-index.json'),'utf8'))}catch{}
 const entries=(library.entries||[]).filter((e:any)=>['sfx','audio','music'].includes(e.kind));
 await writeFile(path.join(dir,'sound-library.json'),JSON.stringify({schemaVersion:1,entries,searchTool:'asset-finder.mjs',note:'先检索共享库及已安装工具的音效目录，选中后复制/取得任务内文件；仅无合适候选时生成，记录查询、候选及不采用原因'},null,2));
 await writeFile(path.join(dir,'sound-tools.json'),JSON.stringify({
  schemaVersion:1,tools,warnings,preferences:config.preferences||{},fallback:config.fallback||['reuse-local','omit-optional-sfx','report-unchecked'],
  cueShape:{fps:30,events:[{id:'s01-door',sceneId:'s01',eventId:'contact',plannedFrame:30,description:'关门',file:'audio/door.wav',source:{kind:'library',id:'asset-id',url:'source',license:'license',parameters:{}}}]},
  actualShape:{events:[{id:'contact',sceneId:'s01',localFrame:25}]},
  outputs:['sound-plan.json','motion-events.json','audio/sound-review.json'],resolvedCues:'.runtime/sound/sfx-cues.json',
  rules:[
   '脚本/分镜阶段可提前规划音效意图；真实画面完成后用实际事件时间修正，未确认事件不凭规划帧直接混音',
   '先检索 sound-library.json、共享素材库与工具内置目录；只有无合适音效时生成，保留查询、候选及不采用原因',
   '工具角色和优先级均来自注册表，可按项目修改，不将任何 Skill 名称写成流程必需条件',
   '保留稳定音效 ID、sceneId、源文件/URL/许可、生成参数、触发帧与对齐方式；仅更新本次变更镜头的音效，其他事件及源文件保留',
   '工具不可用时复用已有音效、换可用工具或省略可选音效继续制作；报告降级和未检查项，不得冒充检查通过',
   '只写当前任务目录；工具安装目录只读，输出传绝对路径',
   '交片检查同步、真实感与混音；检查不等于用户批准；禁止自动上传音频，外部审听服务另需用户授权'
  ]
 },null,2));
 return tools.filter(tool=>tool.available).map(tool=>tool.root);
}
