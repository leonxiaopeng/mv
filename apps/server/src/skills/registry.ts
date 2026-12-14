import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {SkillManifest} from '../../../../packages/shared/src/types.ts';

// Remembers which Skill version each capability was last verified against.
// A changed fingerprint marks the registration "needs re-validation" instead
// of silently treating the new files as compatible.
export class SkillRegistry{
 file:string;
 skills:Record<string,any>;
 constructor({storeRoot,skills}:{storeRoot:string;skills:Record<string,any>}){
  this.file=path.join(storeRoot,'skill-registry.json');
  this.skills=skills;
  this.entries={};
 }
 entries:Record<string,any>;
 async load(){
  try{this.entries=JSON.parse(await readFile(this.file,'utf8'))}catch{this.entries={}}
  return this.entries;
 }
 async save(){await mkdir(path.dirname(this.file),{recursive:true});await writeFile(this.file,JSON.stringify(this.entries,null,2));return this.entries}
 async refresh(){
  await this.load();
  const results:any={};
  for(const [id,skill] of Object.entries(this.skills)){
   const entry:any=this.entries[id]||{};
   let manifest:SkillManifest|undefined;
   try{
    manifest=typeof (skill as any).describe==='function'?await (skill as any).describe():undefined;
   }catch(e:any){
    results[id]={id,ok:false,error:e.message,previous:entry.manifest||null};
    continue;
   }
   if(!manifest){results[id]={id,ok:true,manifest:null,detail:'适配器未提供能力清单'};continue}
   const previous=entry.manifest;
   const changed=Boolean(previous&&previous.fingerprint!==manifest.fingerprint);
   const next={
    ...entry,
    manifest,
    firstSeen:entry.firstSeen||new Date().toISOString(),
    lastSeen:new Date().toISOString(),
    previousVersion:changed?previous.version:entry.previousVersion,
    requiresRevalidation:changed?true:Boolean(entry.requiresRevalidation),
   };
   if(!changed&&!entry.verifiedAt)next.verifiedAt=new Date().toISOString();
   this.entries[id]=next;
   results[id]={id,ok:true,changed,requiresRevalidation:next.requiresRevalidation,manifest,previousVersion:next.previousVersion};
  }
  await this.save();
  return results;
 }
 async revalidate(id:string){
  await this.load();
  const entry=this.entries[id];if(!entry)throw new Error('Skill 尚未注册：'+id);
  const skill=this.skills[id];if(!skill)throw new Error('Skill 适配器不存在：'+id);
  const manifest:SkillManifest=await skill.describe();
  entry.manifest=manifest;entry.verifiedAt=new Date().toISOString();entry.requiresRevalidation=false;
  this.entries[id]=entry;await this.save();
  return entry;
 }
 async list(){await this.load();return Object.values(this.entries)}
}
