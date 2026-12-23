import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox','--disable-gpu']});
const page = await browser.newPage();
await page.setViewport({width:1440,height:1000,deviceScaleFactor:1.5});
await page.goto('http://localhost:5173/',{waitUntil:'networkidle0'});
for (const item of await page.$$('.project-nav-item')){const t=await item.evaluate(el=>el.textContent);if(t.includes('测试项目')){await item.click();break;}}
await page.waitForSelector('.conversation-workspace');
await new Promise(r=>setTimeout(r,900));
const info = await page.evaluate(()=>{
  const pick=(sel)=>{const el=document.querySelector(sel); if(!el) return null; const r=el.getBoundingClientRect(); return `${sel} x=${Math.round(r.x)} w=${Math.round(r.width)} y=${Math.round(r.y)} h=${Math.round(r.height)}`;};
  return ['.project-heading','.conversation-toolbar','.conversation-workspace','.queued-messages','.queued-message','.composer','.composer-hint','.project-media-collapsed'].map(pick);
});
console.log(info.join('\n'));
await page.evaluate(()=>document.querySelector('.conversation-toolbar')?.scrollIntoView({block:'start'}));
await new Promise(r=>setTimeout(r,300));
await page.screenshot({path:'/tmp/cw-smoke/queue.png'});
const wb = await page.$('.conversation-workspace');
const box = await wb.boundingBox();
await page.screenshot({path:'/tmp/cw-smoke/queue-panel.png',clip:{x:box.x,y:box.y,width:box.width,height:Math.min(box.height,700)}});
await browser.close();
