import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {assert} from '../../../../packages/shared/src/contracts.ts';
export async function loadRegistry(filename:string){
 const config=JSON.parse(await readFile(filename,'utf8'));
 const load=async(spec:any)=>{assert(spec.module&&spec.export,'适配器缺少 module/export');const module=await import(pathToFileURL(path.resolve(path.dirname(filename),spec.module)).href);const instance=new module[spec.export](spec.options||{});if(spec.id)assert(instance.id===spec.id,'适配器 ID 与配置不匹配');return instance};
 const agents:any={},skills:any={},artifacts:any={},editors:any={};for(const [specs,target] of [[config.agents,agents],[config.skills,skills],[config.artifacts||[],artifacts],[config.editors||[],editors]])for(const spec of specs){assert(!target[spec.id],'重复的适配器 ID');const adapter=await load(spec);assert(typeof adapter.check==='function','适配器缺少能力检测');target[spec.id]=adapter}
 const renderer=await load(config.renderer);
 const capabilities=async()=>Promise.all([...Object.values(agents).map((a:any)=>[a,'agent']),...Object.values(skills).map((a:any)=>[a,'skill']),...Object.values(artifacts).map((a:any)=>[a,'artifact']),...Object.values(editors).map((a:any)=>[a,'editor']),[renderer,'renderer']].map(async([a,kind]:any)=>{try{return {id:a.id,kind,ok:true,detail:await a.check()}}catch(e){return {id:a.id,kind,ok:false,detail:e.message}}}));
 return {agents,skills,artifacts,editors,renderer,defaults:config.defaults,capabilities};
}
