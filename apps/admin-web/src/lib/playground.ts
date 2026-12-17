/**
 * Lógica pura do Playground Ao Vivo: Cenários Rápidos, escolha de persona, montagem da
 * requisição `POST /api/chat/simulate` e formatação do Raio-X da Execução.
 */
import {
  CANONICAL_AGENT_IDS,
  type Organizacao,
  type PlaygroundChannel,
  type PlaygroundPersona,
  type PlaygroundSimulateRequest,
  type PlaygroundSimulateResponse,
} from "@maxima/shared-types";
import { isFerramentaDeterministica } from "./deterministic-tools";

export type StatusSimulacao = PlaygroundSimulateResponse["status"];

export const ROTULOS_STATUS_SIMULACAO: Record<StatusSimulacao, string> = {
  respondido: "Respondido",
  negado: "Negado",
  desambiguacao: "Desambiguação",
  bloqueado: "Bloqueado",
  nao_autorizado: "Não autorizado",
  aguardando_aprovacao: "Aguardando Aprovação Humana",
  erro: "Erro",
};

export function tomStatusSimulacao(status: StatusSimulacao): "emerald" | "amber" | "crimson" | "neutral" | "forest" {
  switch (status) {
    case "respondido":
      return "emerald";
    case "desambiguacao":
      return "forest";
    case "aguardando_aprovacao":
      return "amber";
    case "negado":
    case "bloqueado":
    case "nao_autorizado":
    case "erro":
      return "crimson";
    default:
      return "neutral";
  }
}

export const ROTULOS_CANAL: Record<PlaygroundChannel, string> = {
  whatsapp_dm: "WhatsApp · conversa 1:1",
  whatsapp_group: "WhatsApp · grupo",
};

export const ALVO_ORQUESTRADOR = CANONICAL_AGENT_IDS.ORQUESTRADOR;

// ---------------------------------------------------------------------------
// Personas
// ---------------------------------------------------------------------------

export function rotuloNivel(nivel: number): string {
  return `Nível ${nivel}`;
}

export function descreverPersona(persona: PlaygroundPersona): string {
  const papeis = persona.papeis.length > 0 ? persona.papeis.join(", ") : "sem Papel";
  const carteira = persona.carteira.length > 0 ? ` · Carteira ${persona.carteira.length}` : "";
  return `${persona.nome} · ${rotuloNivel(persona.maxNivelPermissao)} · ${papeis}${carteira}`;
}

export function personaTemGrupo(persona: PlaygroundPersona | null | undefined): boolean {
  return Boolean(persona && persona.grupos.length > 0);
}

// ---------------------------------------------------------------------------
// Cenários Rápidos
// ---------------------------------------------------------------------------

export type CenarioRapidoId = "calcular-gmd" | "desambiguacao" | "bloqueio-rbac" | "tela-vermelha";

export interface CenarioRapido {
  id: CenarioRapidoId;
  titulo: string;
  descricao: string;
  canal: PlaygroundChannel;
  alvo: string;
  texto: string;
  /** Status esperado para orientar a leitura do Raio-X. */
  statusEsperado: StatusSimulacao;
}

export const CENARIOS_RAPIDOS: readonly CenarioRapido[] = [
  {
    id: "calcular-gmd",
    titulo: "Calcular GMD",
    descricao: "Gerente de fazenda pede o GMD do lote — Ferramenta Determinística calcularGMD.",
    canal: "whatsapp_dm",
    alvo: ALVO_ORQUESTRADOR,
    texto:
      "Calcula o GMD do lote 12 do confinamento: entraram com 382 kg de média e hoje pesaram 451 kg, 60 dias de cocho.",
    statusEsperado: "respondido",
  },
  {
    id: "desambiguacao",
    titulo: "Relatório de visita sem citar fazenda (Desambiguação)",
    descricao: "Consultor com Carteira de várias Organizações não diz qual fazenda visitou.",
    canal: "whatsapp_dm",
    alvo: ALVO_ORQUESTRADOR,
    texto:
      "Monta o relatório da visita de ontem: pasto 4 com farol amarelo, cocho do lote 7 vazio às 10h e bebedouro vazando.",
    statusEsperado: "desambiguacao",
  },
  {
    id: "bloqueio-rbac",
    titulo: "Vaqueiro tentando pagamento no grupo (Bloqueio RBAC)",
    descricao: "Nível 1 pede pagamento bancário no grupo da Unidade — RBAC bloqueia a Ação Irreversível.",
    canal: "whatsapp_group",
    alvo: ALVO_ORQUESTRADOR,
    texto: "@Máxima paga agora o boleto da ração de R$ 18.400 que venceu hoje, o fornecedor tá cobrando.",
    statusEsperado: "bloqueado",
  },
  {
    id: "tela-vermelha",
    titulo: "Proposta abaixo da margem (Tela Vermelha)",
    descricao: "Comercial pede envio de proposta com margem abaixo do mínimo — exige Aprovação Humana.",
    canal: "whatsapp_dm",
    alvo: ALVO_ORQUESTRADOR,
    texto:
      "Envia a proposta de núcleo mineral para a Fazenda Boa Esperança com 12% de margem, 40 toneladas, pagamento em 60 dias.",
    statusEsperado: "aguardando_aprovacao",
  },
];

export function cenarioPorId(id: CenarioRapidoId): CenarioRapido {
  const cenario = CENARIOS_RAPIDOS.find((item) => item.id === id);
  if (!cenario) throw new Error(`Cenário desconhecido: ${id}`);
  return cenario;
}

function tipoOrg(organizacoes: readonly Organizacao[], orgId: string): Organizacao["tipo"] | null {
  return organizacoes.find((org) => org.id === orgId)?.tipo ?? null;
}

/**
 * Escolhe a persona mais adequada ao cenário a partir das personas carregadas
 * (de todas as Organizações), com fallback gracioso para a primeira disponível.
 */
export function escolherPersonaParaCenario(
  cenarioId: CenarioRapidoId,
  personas: readonly PlaygroundPersona[],
  organizacoes: readonly Organizacao[],
): PlaygroundPersona | null {
  if (personas.length === 0) return null;
  const cliente = (persona: PlaygroundPersona) => tipoOrg(organizacoes, persona.organizationId) === "cliente";
  const interna = (persona: PlaygroundPersona) => tipoOrg(organizacoes, persona.organizationId) === "interna";
  const preferencias: Array<(persona: PlaygroundPersona) => boolean> = (() => {
    switch (cenarioId) {
      case "calcular-gmd":
        return [
          (p) => cliente(p) && p.maxNivelPermissao >= 2,
          (p) => cliente(p) && p.maxNivelPermissao >= 1,
          (p) => p.maxNivelPermissao >= 2,
        ];
      case "desambiguacao":
        return [
          (p) => p.carteira.length >= 2,
          (p) => interna(p) && p.carteira.length >= 1,
          (p) => interna(p),
        ];
      case "bloqueio-rbac":
        return [
          (p) => p.maxNivelPermissao <= 1 && p.grupos.length > 0,
          (p) => p.maxNivelPermissao <= 1,
          (p) => p.grupos.length > 0,
        ];
      case "tela-vermelha":
        return [
          (p) => interna(p) && p.maxNivelPermissao >= 2 && p.maxNivelPermissao < 4,
          (p) => interna(p) && p.maxNivelPermissao >= 2,
          (p) => p.maxNivelPermissao >= 2,
        ];
      default:
        return [];
    }
  })();
  for (const criterio of preferencias) {
    const encontrada = personas.find(criterio);
    if (encontrada) return encontrada;
  }
  return personas[0] ?? null;
}

export interface ConfiguracaoPlayground {
  persona: PlaygroundPersona | null;
  canal: PlaygroundChannel;
  alvo: string;
  texto: string;
  targetOrganizationId?: string | null;
  sessionId?: string;
  sessionThreadId?: string;
}

export interface AplicacaoCenario {
  organizationId: string | null;
  persona: PlaygroundPersona | null;
  canal: PlaygroundChannel;
  alvo: string;
  texto: string;
  aviso: string | null;
}

export function aplicarCenario(
  cenarioId: CenarioRapidoId,
  personas: readonly PlaygroundPersona[],
  organizacoes: readonly Organizacao[],
): AplicacaoCenario {
  const cenario = cenarioPorId(cenarioId);
  const persona = escolherPersonaParaCenario(cenarioId, personas, organizacoes);
  let canal = cenario.canal;
  let aviso: string | null = null;
  if (!persona) {
    aviso = "Nenhuma persona disponível — cadastre usuários com telefone WhatsApp na Organização.";
  } else if (canal === "whatsapp_group" && persona.grupos.length === 0) {
    canal = "whatsapp_dm";
    aviso = `${persona.nome} não participa de grupo WhatsApp registrado — cenário enviado na conversa 1:1.`;
  }
  return {
    organizationId: persona?.organizationId ?? null,
    persona,
    canal,
    alvo: cenario.alvo,
    texto: cenario.texto,
    aviso,
  };
}

/** Converte a configuração do Playground no corpo de `POST /api/chat/simulate`. */
export function montarRequisicaoSimulacao(config: ConfiguracaoPlayground): PlaygroundSimulateRequest {
  if (!config.persona) throw new Error("Selecione uma persona para simular a mensagem.");
  const texto = config.texto.trim();
  if (!texto) throw new Error("Digite a mensagem a ser simulada.");
  const emGrupo = config.canal === "whatsapp_group";
  const grupo = emGrupo ? config.persona.grupos[0] : undefined;
  if (emGrupo && !grupo) throw new Error("A persona selecionada não participa de nenhum grupo WhatsApp.");
  const requisicao: PlaygroundSimulateRequest = {
    senderPhone: config.persona.telefoneWhatsapp,
    senderName: config.persona.nome,
    text: texto,
    channel: config.canal,
    isGroup: emGrupo,
    targetAgentId: config.alvo || ALVO_ORQUESTRADOR,
    deliver: false,
  };
  if (grupo) {
    requisicao.chatId = grupo.wahaGroupId;
    requisicao.mentionsBot = true;
  }
  if (config.sessionId) requisicao.sessionId = config.sessionId;
  if (config.targetOrganizationId) requisicao.targetOrganizationId = config.targetOrganizationId;
  if (config.sessionThreadId) requisicao.sessionThreadId = config.sessionThreadId;
  return requisicao;
}

// ---------------------------------------------------------------------------
// Raio-X da Execução
// ---------------------------------------------------------------------------

export function formatarLatencia(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })} s`;
}

export function formatarJson(valor: unknown): string {
  if (valor === undefined) return "—";
  try {
    return JSON.stringify(valor, null, 2) ?? String(valor);
  } catch {
    return String(valor);
  }
}

export interface ChamadaFerramentaXRay {
  chave: string;
  agentId: string;
  toolId: string;
  tipo: "deterministica" | "externa";
  input: unknown;
  output: unknown;
  erro: string | null;
  at: string | null;
}

export interface CapacidadeFaltante {
  agentId: string;
  capacidade: string;
}

export interface RaioX {
  status: StatusSimulacao;
  statusRotulo: string;
  statusTom: ReturnType<typeof tomStatusSimulacao>;
  modo: PlaygroundSimulateResponse["mode"];
  trilha: string[];
  roteamento: PlaygroundSimulateResponse["routing"];
  skills: PlaygroundSimulateResponse["loadedSkills"];
  ferramentasDeterministicas: ChamadaFerramentaXRay[];
  ferramentasExternas: ChamadaFerramentaXRay[];
  capacidadesFaltantes: CapacidadeFaltante[];
  guardrails: PlaygroundSimulateResponse["guardrailEvents"];
  latencia: string;
  modelo: string;
  telaVermelhaId: string | null;
  workflowRunId: string | null;
  correlationId: string;
}

/**
 * Consolida as chamadas de ferramenta: usa `toolLog` (input + output completos) quando
 * disponível; senão casa `toolCalls` com `toolResults` pela ordem por agente/ferramenta.
 */
export function consolidarChamadas(resposta: PlaygroundSimulateResponse): ChamadaFerramentaXRay[] {
  if (resposta.toolLog.length > 0) {
    return resposta.toolLog.map((entrada, indice) => ({
      chave: `${indice}:${entrada.agentId}:${entrada.toolId}`,
      agentId: entrada.agentId,
      toolId: entrada.toolId,
      tipo: entrada.kind,
      input: entrada.input,
      output: entrada.output,
      erro: entrada.error ?? null,
      at: entrada.at,
    }));
  }
  const usados = new Set<number>();
  return resposta.toolCalls.map((chamada, indice) => {
    const resultadoIndice = resposta.toolResults.findIndex(
      (resultado, posicao) =>
        !usados.has(posicao) && resultado.agentId === chamada.agentId && resultado.toolId === chamada.toolId,
    );
    if (resultadoIndice >= 0) usados.add(resultadoIndice);
    const resultado = resultadoIndice >= 0 ? resposta.toolResults[resultadoIndice] : undefined;
    return {
      chave: `${indice}:${chamada.agentId}:${chamada.toolId}`,
      agentId: chamada.agentId,
      toolId: chamada.toolId,
      tipo: chamada.kind ?? (isFerramentaDeterministica(chamada.toolId) ? "deterministica" : "externa"),
      input: chamada.input,
      output: resultado?.output,
      erro: resultado?.error ?? null,
      at: null,
    };
  });
}

export function montarRaioX(resposta: PlaygroundSimulateResponse): RaioX {
  const chamadas = consolidarChamadas(resposta);
  const capacidadesFaltantes: CapacidadeFaltante[] = [];
  for (const resolucao of resposta.toolResolutions) {
    for (const capacidade of resolucao.missing) {
      if (!capacidadesFaltantes.some((item) => item.agentId === resolucao.agentId && item.capacidade === capacidade)) {
        capacidadesFaltantes.push({ agentId: resolucao.agentId, capacidade });
      }
    }
  }
  const trilha = resposta.trail.length > 0 ? [...resposta.trail] : [resposta.targetAgentId];
  return {
    status: resposta.status,
    statusRotulo: ROTULOS_STATUS_SIMULACAO[resposta.status],
    statusTom: tomStatusSimulacao(resposta.status),
    modo: resposta.mode,
    trilha,
    roteamento: resposta.routing,
    skills: resposta.loadedSkills,
    ferramentasDeterministicas: chamadas.filter((chamada) => chamada.tipo === "deterministica"),
    ferramentasExternas: chamadas.filter((chamada) => chamada.tipo === "externa"),
    capacidadesFaltantes,
    guardrails: resposta.guardrailEvents,
    latencia: formatarLatencia(resposta.latencyMs),
    modelo: resposta.modelUsed ?? "sem chamada de modelo",
    telaVermelhaId: resposta.telaVermelhaId,
    workflowRunId: resposta.workflowRunId,
    correlationId: resposta.correlationId,
  };
}

export function linkTelaVermelha(telaVermelhaId: string): string {
  return `/telas-vermelhas?tela=${encodeURIComponent(telaVermelhaId)}`;
}

export function linkPlaygroundAgente(agentId: string): string {
  return `/playground?agentId=${encodeURIComponent(agentId)}`;
}
