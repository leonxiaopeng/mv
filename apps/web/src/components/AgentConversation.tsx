import {ConversationWorkspace} from './conversation/ConversationWorkspace';

export function AgentConversation({project, onCancel, onSettings, agents, onApprovePlan, onOpenWorkspace}: {
 project: any;
 onCancel: () => Promise<boolean>;
 onSettings?: (data: any) => Promise<boolean>;
 agents?: any[];
 onApprovePlan?: () => Promise<boolean>;
 onOpenWorkspace?: () => void;
}) {
 return <ConversationWorkspace project={project} onCancel={onCancel} onSettings={onSettings} agents={agents} onApprovePlan={onApprovePlan} onOpenWorkspace={onOpenWorkspace}/>;
}
