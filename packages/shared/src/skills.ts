// Skill capability vocabulary. The platform never assumes a Skill is a
// "complete video generator": every capability below is backed by files and
// tools that were actually found on disk when the manifest was built.
export const SKILL_CAPABILITIES=['workflow','visual_design','storyboard','asset_guidance','motion_recipes','sound_design','sound_sourcing','native_editor'];
export const capabilityLabels={workflow:'流程规范',visual_design:'视觉设计',storyboard:'分镜规范',asset_guidance:'素材指导',motion_recipes:'动效配方',sound_design:'声音设计',sound_sourcing:'音效选材工具',native_editor:'原生编辑器'};
export function emptyCapabilities(){return Object.fromEntries(SKILL_CAPABILITIES.map(key=>[key,{available:false,sources:[],detail:'未检测'}]))}
export function mergeCapabilities(base:any,extra:any){const result:any={...emptyCapabilities(),...base};for(const [key,value] of Object.entries(extra||{}))result[key]={...(result[key]||{available:false,sources:[],detail:''}),...(value as any)};return result}
export function validateSkillManifest(manifest:any){
 const fail=(message:string)=>{throw new Error(message)};
 if(!manifest||typeof manifest!=='object')fail('Skill 能力清单缺失');
 if(typeof manifest.id!=='string'||!manifest.id)fail('Skill 能力清单缺少 id');
 if(typeof manifest.version!=='string'||!manifest.version)fail('Skill 能力清单缺少来源版本');
 if(!manifest.capabilities)manifest.capabilities=emptyCapabilities();
 for(const key of SKILL_CAPABILITIES){const value=manifest.capabilities[key];if(!value)fail('Skill 能力清单缺少能力：'+key);if(typeof value.available!=='boolean')fail('Skill 能力可用性必须是布尔值：'+key);if(!Array.isArray(value.sources))fail('Skill 能力必须列出实际来源文件：'+key)}
 if(!Array.isArray(manifest.resources))manifest.resources=[];
 if(!Array.isArray(manifest.phases))manifest.phases=[];
 if(!Array.isArray(manifest.checkpoints))manifest.checkpoints=[];
 return manifest;
}
export function availableCapabilities(manifest:any){return SKILL_CAPABILITIES.filter(key=>manifest?.capabilities?.[key]?.available)}
