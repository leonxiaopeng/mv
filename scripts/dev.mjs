import './link-runtime.mjs';
const {build}=await import('vite');
import {spawn} from 'node:child_process';
await build({root:'apps/web',build:{outDir:'dist',emptyOutDir:true}});
const child=spawn(process.execPath,['apps/server/src/index.ts'],{stdio:'inherit'});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
child.on('exit',code=>process.exit(code||0));
