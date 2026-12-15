import fs from 'node:fs';

// Static check for the shared timeline engine: the bundler and renderer must
// resolve from the configured runtime, Chromium must be found, and the bundle
// cache must be writable. `npm run check` fails early instead of failing at the
// first render.
export async function checkEngine(){
 const engine=await import('../../../renderer/src/engine.ts');
 engine.runtimeRequire('@remotion/bundler');
 engine.runtimeRequire('@remotion/renderer');
 const browser=engine.browserPath();
 const cache=engine.defaultCacheDir();
 fs.mkdirSync(cache,{recursive:true});
 return {id:'timeline-engine',available:true,browser,cache,entry:engine.engineEntry,runtime:engine.runtimeModules};
}
