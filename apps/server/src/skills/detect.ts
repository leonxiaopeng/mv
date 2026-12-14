import {access,readFile,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {emptyCapabilities,mergeCapabilities,SKILL_CAPABILITIES} from '../../../../packages/shared/src/skills.ts';
import {skillFingerprint} from '../../../../packages/shared/src/contracts.ts';
import type {SkillCapability,SkillManifest,SkillResource} from '../../../../packages/shared/src/types.ts';

export async function exists(file:string){try{await access(file);return true}catch{return false}}

// Every capability is backed by real paths. A group is an AND-list of
// candidates; an empty group means "any one file is enough". Nothing here
// guesses at files a Skill might have.
export async function detectCapability(root:string,groups:string[][]){
 const sources:string[]=[];
 for(const group of groups){
  const found:string[]=[];
  for(const candidate of group){
   if(await exists(path.join(root,candidate)))found.push(candidate);
  }
  if(!found.length)return {available:false,sources:[],detail:`缺少：${group.join(' 或 ')}`};
  sources.push(...found);
 }
 return {available:sources.length>0,sources:[...new Set(sources)],detail:`${[...new Set(sources)].length} 个实际来源`};
}

export async function globFiles(root:string,dir:string,pattern:RegExp){
 const files:string[]=[];
 const walk=async(relative:string)=>{
  let entries;try{entries=await readdir(path.join(root,relative),{withFileTypes:true})}catch{return}
  for(const entry of entries){
   const child=path.posix.join(relative,entry.name);
   if(entry.isDirectory())await walk(child);
   else if(pattern.test(entry.name))files.push(child);
  }
 };
 await walk(dir);
 return files.sort();
}

export function capability(available:boolean,sources:string[],detail:string,extra:Partial<SkillCapability>={}):SkillCapability{return {available,sources:[...new Set(sources)],detail,...extra}}

export async function newestMtime(files:string[]){let newest=0;for(const file of files){try{newest=Math.max(newest,(await stat(file)).mtimeMs)}catch{}}return newest}

export async function packageVersion(root:string){
 const declared=await readFile(path.join(root,'package.json'),'utf8').catch(()=>'');
 if(declared){try{const parsed=JSON.parse(declared);if(typeof parsed.version==='string'&&parsed.version)return parsed.version}catch{}}
 const skill=await readFile(path.join(root,'SKILL.md'),'utf8').catch(()=>'');
 const frontmatter=skill.match(/^version:\s*(\S+)/m)?.[1];
 if(frontmatter)return frontmatter;
 return '';
}

export async function composeManifest({id,name,root,capabilities,resources,phases,checkpoints,detail}:{id:string;name:string;root:string;capabilities:Record<string,SkillCapability>;resources:SkillResource[];phases:SkillManifest['phases'];checkpoints:SkillManifest['checkpoints'];detail?:string}):Promise<SkillManifest>{
 const capabilityFiles=[...new Set(Object.values(capabilities).flatMap(value=>value.sources))];
 const files=[...new Set([...capabilityFiles,...resources.map(resource=>resource.path),'SKILL.md'])];
 const declared=await packageVersion(root);
 const fingerprint=skillFingerprint(root,files);
 // The version string is the declared package version when there is one; the
 // fingerprint is always content-derived, so an upgrade is visible even when a
 // package forgets to bump its version.
 const version=declared?`${declared}+${fingerprint}`:fingerprint;
 const newest=await newestMtime(files.map(file=>path.join(root,file)));
 return {
  id,name,version,fingerprint,root,
  capabilities:mergeCapabilities(emptyCapabilities(),capabilities),
  resources,phases,checkpoints,
  detail:detail||'',
  checkedAt:new Date().toISOString(),
  sourceUpdatedAt:newest?new Date(newest).toISOString():undefined,
 } as SkillManifest;
}

// Skill upgrades change behaviour; the platform records the manifest version
// used for each project and asks for re-validation when the fingerprint moves.
export function compareManifests(previous:SkillManifest|undefined,next:SkillManifest){
 if(!previous)return next;
 if(previous.fingerprint!==next.fingerprint){return {...next,upgradedFrom:previous.version,requiresRevalidation:true}}
 return {...next,requiresRevalidation:Boolean(previous.requiresRevalidation)}
}

export function checkedCapabilities(manifest:SkillManifest){return SKILL_CAPABILITIES.filter(key=>manifest.capabilities[key]?.available)}
