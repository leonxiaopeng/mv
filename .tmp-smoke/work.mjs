import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox','--disable-gpu']});
const page = await browser.newPage();
await page.setViewport({width:1440,height:1000,deviceScaleFactor:1.5});
await page.goto('http://localhost:5173/',{waitUntil:'networkidle0'});
for (const item of await page.$$('.project-nav-item')){const t=await item.evaluate(el=>el.textContent);if(t.includes('协作')&&!t.includes('测试')){await item.click();break;}}
await page.waitForSelector('.conversation-workspace');
await new Promise(r=>setTimeout(r,500));
const tabs=await page.$$('.conversation-tabs button'); await tabs[1].click(); await new Promise(r=>setTimeout(r,1200));
console.log(await page.evaluate(()=>{
 const pick=(sel)=>{const el=document.querySelector(sel); if(!el) return null; const r=el.getBoundingClientRect(); return `${sel} x=${Math.round(r.x)} w=${Math.round(r.width)}`;};
 return ['.project-heading','.conversation-toolbar','.creation-work','.nmt-review','.project-media-collapsed'].map(pick).join('\n');
}));
await page.evaluate(()=>{document.querySelector('.conversation-toolbar')?.scrollIntoView({block:'start'});window.scrollBy(0,-90);});
await new Promise(r=>setTimeout(r,300));
await page.screenshot({path:'/tmp/cw-smoke/work-v4.png'});
await browser.close();
