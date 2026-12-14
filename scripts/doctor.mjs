import {CodexAdapter} from '../apps/server/src/agents/codex-runner.ts';
import {TalkcraftAdapter} from '../apps/server/src/skills/talkcraft.ts';
import {RemotionRenderer} from '../packages/remotion/src/renderer.ts';
for(const adapter of [new CodexAdapter(),new TalkcraftAdapter(),new RemotionRenderer()]){try{console.log('OK',await adapter.check())}catch(e){console.error('FAIL',adapter.id,e.message);process.exitCode=1}}
