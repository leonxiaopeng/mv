export function parseRenderProgress(log:string){
 let total=0,done=0,workers=0,resumed=0,elapsed=0;
 const samples:Array<{done:number;elapsed:number}>=[];
 for(const raw of String(log||'').split(/\r?\n/)){
  const line=raw.trim();
  const recovery=line.match(/^\[渲染恢复\] 已找到 (\d+) 张完整帧/);
  if(recovery){resumed=Number(recovery[1]);done=resumed;continue}
  const header=line.match(/^(\d+) frames on (\d+) workers?\b/i);
  if(header){total=Number(header[1]);workers=Number(header[2]);done=Math.min(resumed,total);samples.length=0;elapsed=0;continue}
  const progress=line.match(/^(\d+)\/(\d+)\s+(\d+)s$/);
  if(progress){
   const count=Number(progress[1]),expected=Number(progress[2]),seconds=Number(progress[3]);
   if(total!==expected){total=expected;samples.length=0}
   done=Math.min(count,total);elapsed=seconds;samples.push({done,elapsed});continue;
  }
  const rendered=line.match(/^(\d+) frames, \d+ captures/);
  if(rendered){total=Number(rendered[1]);done=total}
 }
 if(!total)return null;
 const activeSamples=samples.filter(sample=>elapsed-sample.elapsed<=180);
 const first=activeSamples[0]||samples[0];
 const rate=first&&elapsed>first.elapsed?(done-first.done)/(elapsed-first.elapsed):elapsed>0&&done>resumed?(done-resumed)/elapsed:0;
 return {done,total,workers,percent:Math.round(done/total*1000)/10,remainingMinutes:rate>0&&done<total?Math.ceil((total-done)/rate/60):null};
}
