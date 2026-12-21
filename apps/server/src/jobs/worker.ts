export function startWorker(workflow:any){const timer=setInterval(()=>workflow.tick().catch(console.error),500);timer.unref();return ()=>clearInterval(timer)}

export async function drainWorker(stop:()=>void,isBusy:()=>boolean,pollMs=250){
 stop();
 while(isBusy())await new Promise(resolve=>setTimeout(resolve,pollMs));
}
