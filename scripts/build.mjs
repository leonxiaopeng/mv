import './link-runtime.mjs';
const {build}=await import('vite');
await build({root:'apps/web',build:{outDir:'dist',emptyOutDir:true}});
