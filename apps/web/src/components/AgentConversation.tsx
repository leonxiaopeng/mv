import {ConversationWorkspace} from './conversation/ConversationWorkspace';

export function AgentConversation({project, onCancel, onSettings, agents}: {
 project: any;
 onCancel: () => Promise<boolean>;
 onSettings?: (data: any) => Promise<boolean>;
 agents?: any[];
}) {
 return <ConversationWorkspace project={project} onCancel={onCancel} onSettings={onSettings} agents={agents}/>;
}
