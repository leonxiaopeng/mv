import {loadRegistry} from '../apps/server/src/config/registry.ts';
// Check every adapter declared in the adapter config so new agents/skills are
// covered without editing this script.
const registry=await loadRegistry(process.env.ADAPTER_CONFIG||'config/adapters.json');
for(const capability of await registry.capabilities()){
 if(capability.ok)console.log('OK',capability.kind,capability.id,JSON.stringify(capability.detail));
 else{console.error('FAIL',capability.kind,capability.id,capability.detail);process.exitCode=1}
}
