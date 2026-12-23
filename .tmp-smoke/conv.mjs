import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,pipe:true,args:['--no-sandbox','--disable-gpu']});
const page = await browser.newPage();
await page.setViewport({width:1440,height:1000,deviceScaleFactor:1.5});
await page.goto('http://localhost:5173/',{waitUntil:'networkidle0'});
for (const item of await page.$$('.project-nav-item')){const t=await item.evaluate(el=>el.textContent);if(t.includes('测试项目')){await item.click();break;}}
await page.waitForSelector('.conversation-workspace');
await new Promise(r=>setTimeout(r,900));
await page.screenshot({path:'/tmp/cw-smoke/conv-v2.png'});
await browser.close();
