import {assert} from '../../../../../packages/shared/src/contracts.ts';
import type {AssetRecord,ProviderCandidate} from '../../../../../packages/shared/src/types.ts';

export class AssetProviderRegistry{
 providers:Record<string,any>={};
 constructor(providers:any[]=[]){for(const provider of providers)this.register(provider)}
 register(provider:any){assert(provider?.id&&typeof provider.search==='function','素材来源必须实现 search');this.providers[provider.id]=provider}
 get(id:string){return this.providers[id]}
 list(){return Object.values(this.providers) as any[]}
 async describe(){
  return Promise.all(this.list().map(async (provider:any)=>({
   id:provider.id,title:provider.title,description:provider.description,capabilities:provider.capabilities,
   ...await provider.available().catch((e:any)=>({ok:false,detail:e.message})),
  })));
 }
 // Candidates are only presented with their validation result; a candidate
 // whose license cannot be confirmed is still shown, clearly marked.
 async search({provider,q,kind,scene,needId,limit,projectId}:{provider:string;q:string;kind?:string;scene?:string;needId?:string;limit?:number;projectId?:string}){
  const instance=this.providers[provider];assert(instance,'未知素材来源：'+provider);
  const candidates=await instance.search({q,kind,scene,needId,limit,projectId});
  return Promise.all(candidates.map(async(candidate:ProviderCandidate)=>({...candidate,validation:await instance.validate(candidate).catch((e:any)=>({ok:false,detail:e.message}))})));
 }
 async preview({provider,candidate,projectId}:{provider:string;candidate:ProviderCandidate;projectId?:string}){
  const instance=this.providers[provider];assert(instance,'未知素材来源：'+provider);
  return instance.preview(candidate,{projectId});
 }
 async acquire({provider,candidate,projectId,project,needId,uploadsRoot}:{provider:string;candidate:ProviderCandidate;projectId:string;project?:any;needId?:string;uploadsRoot:string}):Promise<AssetRecord>{
  const instance=this.providers[provider];assert(instance,'未知素材来源：'+provider);
  const validation=await instance.validate(candidate);
  assert(validation.ok,'素材未通过校验：'+validation.detail);
  return instance.acquire(candidate,{projectId,project:project||{id:projectId},needId,uploadsRoot});
 }
}
