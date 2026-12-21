#!/usr/bin/env node
// Platform page-capture helper (Shotcraft pipeline stage 4). Runs a real
// headless browser against a page the user supplied and writes:
//   <out>.png        full-page or viewport screenshot at device scale factor
//   <out>.layout.json  element bounding boxes (CSS px, page coordinates)
//   <out>.<name>.png   element-level cutouts for --selectors
// Only public http/https pages or explicitly allowed local addresses are
// reachable. The output is a real capture; nothing here fabricates pixels.
import {mkdir,writeFile,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const flagsToObj=(argv)=>{const positional=[],flags={};for(let i=0;i<argv.length;i++){const arg=argv[i];if(arg.startsWith('--')){const key=arg.slice(2);const next=argv[i+1];if(next===undefined||next.startsWith('--'))flags[key]=true;else{flags[key]=next;i++}}else positional.push(arg)}return {positional,flags}};
const isPrivateHost=(hostname)=>{const host=String(hostname||'').toLowerCase();if(!host||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local'))return true;if(/^\d+\.\d+\.\d+\.\d+$/.test(host)){const p=host.split('.').map(Number);return p[0]===10||p[0]===127||p[0]===0||(p[0]===169&&p[1]===254)||(p[0]===192&&p[1]===168)||(p[0]===172&&p[1]>=16&&p[1]<=31)}if(host==='::1'||host==='[::1]')return true;return false};
export function assertPageUrl(value,{allowLocal=false}={}){
 let parsed;try{parsed=new URL(String(value||''))}catch{throw new Error('无效 URL：'+value)}
 if(!['http:','https:'].includes(parsed.protocol))throw new Error('只允许 http/https 地址');
 if(isPrivateHost(parsed.hostname)&&!allowLocal)throw new Error('不允许访问本机或内网地址：'+parsed.hostname+'（用户明确提供的本机 dev server 地址请加 --allow-local）');
 return parsed;
}
const findChrome=()=>[process.env.CHROME_PATH,process.env.REMOTION_CHROME_EXECUTABLE,process.env.ASSET_CAPTURE_CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium'].find(file=>file&&existsSync(file))||null;
const loadPuppeteer=async()=>{
 const bases=[import.meta.url,path.join(process.cwd(),'package.json'),...String(process.env.NODE_PATH||'').split(path.delimiter).filter(Boolean).map(dir=>path.join(dir,'package.json'))];
 for(const name of ['puppeteer-core','puppeteer']){
  for(const base of bases){
   try{const mod=createRequire(base)(name);return {name,mod}}catch{}
  }
 }
 throw new Error('未安装 puppeteer-core / puppeteer（已检查项目与 NODE_PATH 共享路径）');
};
const usage=`page-capture.mjs — 用真实无头浏览器采集页面素材（Shotcraft 流程阶段 4/模板路线）

用法：
  node skills_producer/context/page-capture.mjs --url <页面地址> --out <输出目录> [选项]

选项：
  --out <目录>          输出目录（相对工作目录，默认 public/assets/captures）
  --name <名称>         文件名前缀（默认用主机名 + 路径）
  --width <px>          视口宽（默认 1920）
  --height <px>         视口高（默认 1080）
  --scale <倍>          设备像素比（默认 2，全页截图得到 2x 纹理）
  --full                截取整页（默认只截首屏）
  --selectors "a,.b"    按 CSS 选择器逐元素截图，产出透明底/原背景 PNG 与坐标
  --selector-bg transparent|page  元素切片背景（默认 transparent）
  --layout <文件名>     坐标表文件名（默认 layout.json，写在输出目录）
  --allow-local         允许访问 localhost/内网（仅用户自己运行的本地 dev server）
  --wait <ms>           页面加载后额外等待（默认 800）
  --timeout <ms>        导航超时（默认 45000）
  --ignore-https-errors 忽略自签名证书错误（仅本地开发服务器）

输出：<out>/<name>.png、<out>/<layout>、<out>/<name>.<selector>.png；终端打印 JSON 汇总（含真实尺寸与元素坐标）。`;

export async function capture(argv=process.argv.slice(2),{cwd=process.cwd()}={}){
 const {flags}=flagsToObj(argv);
 if(!flags.url)throw new Error('缺少 --url');
 const url=assertPageUrl(flags.url,{allowLocal:Boolean(flags['allow-local'])});
 const chrome=findChrome();
 if(!chrome)throw new Error('本机没有 Chrome/Chromium（设置 CHROME_PATH），不能生成真实页面截图');
 const {name:moduleName,mod}=await loadPuppeteer();
 const puppeteer=mod.default||mod;
 const width=Number(flags.width||1920),height=Number(flags.height||1080),scale=Number(flags.scale||2);
 const full=Boolean(flags.full);
 const outDir=path.resolve(cwd,String(flags.out||'public/assets/captures'));
 if(!outDir.startsWith(path.resolve(cwd)+path.sep))throw new Error('输出目录必须是工作目录内的路径');
 await mkdir(outDir,{recursive:true});
 const slug=String(flags.name||(url.hostname+url.pathname).replace(/[^\w.-]+/g,'_').replace(/^_+|_+$/g,'')||'page').slice(0,48);
 const browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--no-sandbox','--hide-scrollbars','--disable-gpu',...(flags['ignore-https-errors']?['--ignore-certificate-errors']:[])]});
 try{
  const page=await browser.newPage();
  await page.setViewport({width,height,deviceScaleFactor:scale});
  const timeout=Number(flags.timeout||45000);
  await page.goto(url.href,{waitUntil:'networkidle2',timeout});
  await new Promise(resolve=>setTimeout(resolve,Number(flags.wait||800)));
  const dims=await page.evaluate(()=>({scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight}));
  const shot=path.join(outDir,slug+'.png');
  await page.screenshot({path:shot,fullPage:full,captureBeyondViewport:full});
  const selectors=String(flags.selectors||'').split(',').map(item=>item.trim()).filter(Boolean);
  const elementBgs=String(flags['selector-bg']||'transparent')==='page';
  const elements=[];
  for(const [index,selector] of selectors.entries()){
   let handles=[];try{handles=await page.$$(selector)}catch{continue}
   for(const [ordinal,handle] of handles.entries()){
    const box=await handle.evaluate((node)=>{const r=node.getBoundingClientRect();return {x:r.left+window.scrollX,y:r.top+window.scrollY,w:r.width,h:r.height,text:(node.innerText||node.textContent||'').trim().slice(0,120)}}).catch(()=>null);
    if(!box||box.w<2||box.h<2)continue;
    const safe=selector.replace(/[^\w-]+/g,'_').replace(/^_+|_+$/g,'').slice(0,32)||'el';
    const file=`${slug}.${safe}${handles.length>1?'-'+(ordinal+1):''}.png`;
    await handle.screenshot({path:path.join(outDir,file),omitBackground:!elementBgs}).catch(()=>{});
    elements.push({selector,index:ordinal+1,x:Math.round(box.x),y:Math.round(box.y),w:Math.round(box.w),h:Math.round(box.h),file,text:box.text});
   }
  }
  const layout={url:url.href,capturedAt:new Date().toISOString(),viewport:{width,height,scale},page:{width:dims.scrollWidth,height:dims.scrollHeight},screenshot:{file:slug+'.png',full,width:Math.round((full?dims.scrollWidth:width)*scale),height:Math.round((full?dims.scrollHeight:height)*scale)},elements};
  const layoutFile=path.join(outDir,String(flags.layout||'layout.json'));
  await writeFile(layoutFile,JSON.stringify(layout,null,2));
  let st={};try{st=await (await import('node:fs/promises')).stat(shot)}catch{}
  return {ok:true,tool:moduleName,url:url.href,screenshot:path.relative(cwd,shot),layout:path.relative(cwd,layoutFile),page:layout.page,elements:elements.length,bytes:st.size||0};
 }finally{await browser.close()}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const argv=process.argv.slice(2);
 if(!argv.length||argv.includes('--help')||argv.includes('-h')){console.log(usage);process.exit(0)}
 capture(argv).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error('页面截图失败：'+error.message);process.exit(1)});
}
