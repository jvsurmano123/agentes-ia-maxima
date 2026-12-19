import { AgentInspector } from "@/components/studio/AgentInspector";

export default async function AgentePage({
  params,
  searchParams,
}: {
  params: Promise<{ agentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { agentId } = await params;
  const { escopo } = await searchParams;
  // Camada do Studio (ADR-0012): `?escopo=modelo_fazenda` abre o agente no Modelo Fazenda.
  const camada = escopo === "modelo_fazenda" ? "modelo_fazenda" : "organizacao";
  return <AgentInspector key={`${camada}:${agentId}`} agentId={decodeURIComponent(agentId)} escopo={camada} />;
}
