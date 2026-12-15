import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {themes} from '../../../../packages/themes/src/index.ts';

const execFileAsync=promisify(execFile);

export interface StyleOption {
 id:string;
 name:string;
 description:string;
 tags:string[];
 themeId:string;
 colors:Record<string,string>;
 custom?:boolean;
 referenceImage?:{name:string;relativePath?:string;path?:string};
}

const palette=(base:Record<string,string>,overrides:Record<string,string>={})=>({...base,...overrides});

/** Curated, ready-to-render looks shown during preproduction review. Picking
 *  one applies its tokens to the plan and immediately regenerates platform
 *  static preview frames with the user's real uploaded materials. */
export const recommendedStyles:StyleOption[]=[
 {
  id:'studio-neon',
  name:'深色科技 · 霓虹青橙',
  description:'深蓝黑底配霓虹青与暖橙强调，适合 AI、工具、效率与产品讲解。',
  tags:['科技','夜间','高对比'],
  themeId:'studio',
  colors:palette(themes.studio.colors),
 },
 {
  id:'paper-editorial',
  name:'奶油纸感 · 编辑手账',
  description:'奶油纸底配朱红与墨绿，留白克制，适合知识讲解、手绘拼贴与 IP 叙事。',
  tags:['纸感','知识','拼贴'],
  themeId:'paper',
  colors:palette(themes.paper.colors),
 },
 {
  id:'ink-gold',
  name:'黑金印刷 · 高级质感',
  description:'黑底配香槟金与冷蓝点缀，适合深度评论、品牌片与高质量叙事。',
  tags:['高级','品牌','暗色'],
  themeId:'ink-press',
  colors:palette(themes['ink-press'].colors),
 },
 {
  id:'warm-collage',
  name:'暖橙拼贴 · 活力海报',
  description:'暖橙、深蓝与米白撞色，活泼有节奏，适合 IP 角色、观点输出与短视频。',
  tags:['拼贴','活力','IP'],
  themeId:'paper',
  colors:palette(themes.paper.colors,{background:'#f7efe2',surface:'#fffaf0',text:'#1f2440',muted:'#706a63',accent:'#e8522a',accentAlt:'#1b3a7a',codeBackground:'#eee3d2',codeText:'#2a241d'}),
 },
 {
  id:'mint-fresh',
  name:'清爽薄荷 · 明亮教程',
  description:'浅色留白配薄荷绿与珊瑚橙，干净轻快，适合教程、生活方式与清新口播。',
  tags:['清新','教程','明亮'],
  themeId:'paper',
  colors:palette(themes.paper.colors,{background:'#f4fbf8',surface:'#ffffff',text:'#16302b',muted:'#62736e',accent:'#12a67c',accentAlt:'#ff7a59',codeBackground:'#e8f4ef',codeText:'#1c342e'}),
 },
 {
  id:'midnight-blueprint',
  name:'午夜蓝图 · 技术拆解',
  description:'深蓝图纸配冷白与金色标注，冷静专业，适合技术拆解、架构与数据类内容。',
  tags:['技术','蓝图','冷静'],
  themeId:'studio',
  colors:palette(themes.studio.colors,{background:'#0b1a33',surface:'#12274a',text:'#f4f8ff',muted:'#93a8c7',accent:'#e8c46a',accentAlt:'#5ee0c0',codeBackground:'#071225',codeText:'#dce8f8'}),
 },
];

export function styleOption(id:string){return recommendedStyles.find(option=>option.id===id)}
export function findStyleOption(project:any,id:string):StyleOption|undefined{
 return styleOption(id)||(project?.customStyles||[]).find((option:any)=>option.id===id);
}
export function publicStyleOptions(project?:any){
 const options:StyleOption[]=[...recommendedStyles,...(project?.customStyles||[]).filter((option:any)=>!styleOption(option.id))];
 return options.map(({id,name,description,tags,colors,custom,themeId})=>({
  id,name,description,tags,colors,themeId:custom?'custom':themeId,custom:!!custom,
  previewUrl:project?.id?`/style-option-preview/${project.id}/${encodeURIComponent(id)}`:undefined,
 }));
}

function hex(value:number){return Math.max(0,Math.min(255,Math.round(value))).toString(16).padStart(2,'0')}
function rgbHex(r:number,g:number,b:number){return `#${hex(r)}${hex(g)}${hex(b)}`}
function parseHex(value:string){
 const clean=value.replace('#','');
 return [parseInt(clean.slice(0,2),16),parseInt(clean.slice(2,4),16),parseInt(clean.slice(4,6),16)];
}
function luminance(r:number,g:number,b:number){return (0.299*r+0.587*g+0.114*b)/255}
function saturation(r:number,g:number,b:number){const max=Math.max(r,g,b),min=Math.min(r,g,b);return max===0?0:(max-min)/max}
function mix(a:number[],b:number[],t:number){return a.map((v,i)=>v+(b[i]-v)*t)}

async function sampleImage(file:string){
 const tmp=`/tmp/studio-style-sample-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.rgb`;
 try{
  await execFileAsync('ffmpeg',['-y','-loglevel','error','-i',file,'-vf','scale=8:8:force_original_aspect_ratio=increase,crop=8:8','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24',tmp],{maxBuffer:1024*1024});
  const {readFile}=await import('node:fs/promises');
  const data=await readFile(tmp);
  const pixels:number[][]=[];
  for(let i=0;i+2<data.length;i+=3)pixels.push([data[i],data[i+1],data[i+2]]);
  return pixels;
 }catch{return []}finally{
  const {rm}=await import('node:fs/promises');
  await rm(tmp,{force:true}).catch(()=>{});
 }
}

/** Derive a usable colour palette from a user-uploaded reference image. The
 *  image stays attached as the reference board; this only extracts a starting
 *  colour direction so previews can render immediately without another LLM call. */
export async function referenceStyleFromImage({id,name='参考图风格',relativePath='',path}:{id?:string;name?:string;relativePath?:string;path:string}):Promise<StyleOption>{
 const hash=createHash('sha1').update(`${relativePath}:${name}`).digest('hex').slice(0,8);
 const styleId=id||`ref-${hash}`;
 const pixels=await sampleImage(path);
 if(!pixels.length)return {id:styleId,name,description:'根据上传参考图生成的风格方向；预览使用你的真实素材，可继续上传更清晰的参考图。',tags:['参考图','自定义'],themeId:'paper',colors:palette(themes.paper.colors),custom:true,referenceImage:{name,relativePath,path}};
 const sorted=[...pixels].sort((a,b)=>saturation(...(a as [number,number,number]))-saturation(...(b as [number,number,number])));
 const accent=sorted[Math.max(0,sorted.length-2)]||[232,82,42];
 const altCandidates=sorted.filter(p=>Math.abs(luminance(...(p as [number,number,number]))-luminance(...(accent as [number,number,number])))>0.18);
 const accentAlt=altCandidates[Math.max(0,altCandidates.length-2)]||[27,58,122];
 const avg=pixels.reduce((acc,p)=>[acc[0]+p[0],acc[1]+p[1],acc[2]+p[2]],[0,0,0]).map(v=>v/pixels.length);
 const light=luminance(...(avg as [number,number,number]))>0.52;
 const base=light?mix(avg,[255,255,255],0.9):mix(avg,[7,12,22],0.78);
 const surface=light?mix(avg,[255,255,255],0.97):mix(avg,[28,38,56],0.55);
 const text=light?mix(avg,[22,26,38],0.88):mix(avg,[255,255,255],0.94);
 const muted=light?mix(avg,[92,92,100],0.6):mix(avg,[170,180,200],0.55);
 const colors={
  background:rgbHex(base[0],base[1],base[2]),
  surface:rgbHex(surface[0],surface[1],surface[2]),
  text:rgbHex(text[0],text[1],text[2]),
  muted:rgbHex(muted[0],muted[1],muted[2]),
  accent:rgbHex(accent[0],accent[1],accent[2]),
  accentAlt:rgbHex(accentAlt[0],accentAlt[1],accentAlt[2]),
  codeBackground:rgbHex(surface[0]*0.94,surface[1]*0.94,surface[2]*0.94),
  codeText:rgbHex(text[0],text[1],text[2]),
 };
 return {
  id:styleId,name:'参考图风格',description:'根据你上传的参考图提取配色，并叠加真实素材生成风格关键帧预览。',
  tags:['参考图','自定义'],themeId:light?'paper':'studio',colors:palette(themes[light?'paper':'studio'].colors,colors),
  custom:true,referenceImage:{name,relativePath,path},
 };
}
