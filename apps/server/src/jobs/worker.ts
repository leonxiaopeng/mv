export function startWorker(workflow:any){const timer=setInterval(()=>workflow.tick().catch(console.error),500);timer.unref();return ()=>clearInterval(timer)}
