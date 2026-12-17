import { AgentInspector } from "@/components/studio/AgentInspector";

export default async function AgentePage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  return <AgentInspector key={agentId} agentId={decodeURIComponent(agentId)} />;
}
