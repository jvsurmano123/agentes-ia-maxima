/**
 * Lógica pura do Playground Ao Vivo: Cenários Rápidos, escolha de persona, montagem da
 * requisição `POST /api/chat/simulate`, formatação do Raio-X da Execução, o reducer
 * da execução ao vivo (`POST /api/chat/simulate/stream`) e a reconstrução das
 * Conversas do Playground salvas.
 */
import {
  CANONICAL_AGENT_IDS,
  type EffectiveAgent,
  type Organizacao,
  type PlaygroundChannel,
  type PlaygroundGuardrailEvent,
  type PlaygroundLoadedSkill,
  type PlaygroundPersona,
  type PlaygroundSimulateRequest,
  type PlaygroundSimulateResponse,
  type PlaygroundConversaResumo,
  type PlaygroundStreamEvent,
  type PlaygroundStreamStage,
  type PlaygroundTurnoSalvo,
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
    statusEsperado: "nao_autorizado",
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
  /** "Simular no grupo": `wahaGroupId` do Grupo de Área escolhido (vira o `chatId`). */
  grupoChatId?: string | null;
  /**
   * A Organização tem Grupo de Área configurado: sem grupo escolhido nem grupo da persona, o
   * servidor simula no primeiro grupo configurado.
   */
  orgTemGrupoConfigurado?: boolean;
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

export type VereditoCenario = "conforme" | "divergente";
export interface AvaliacaoCenario { cenarioId: CenarioRapidoId; titulo: string; statusEsperado: StatusSimulacao; statusObtido: StatusSimulacao; veredito: VereditoCenario; rotulo: "Conforme" | "Divergente"; detalhe: string; }
export interface PreRequisitosCenario { cenarioId: CenarioRapidoId; pronto: boolean; pendencias: string[]; }
export interface ResumoConformidade { total: number; conformes: number; divergentes: number; pendentes: number; texto: string; }

export function avaliarCenario(cenarioId: CenarioRapidoId, statusObtido: StatusSimulacao): AvaliacaoCenario {
  const cenario = cenarioPorId(cenarioId);
  const conforme = statusObtido === cenario.statusEsperado;
  const detalhe = `Esperado: ${ROTULOS_STATUS_SIMULACAO[cenario.statusEsperado]} × Obtido: ${ROTULOS_STATUS_SIMULACAO[statusObtido]}`;
  return { cenarioId, titulo: cenario.titulo, statusEsperado: cenario.statusEsperado, statusObtido, veredito: conforme ? "conforme" : "divergente", rotulo: conforme ? "Conforme" : "Divergente", detalhe };
}

export function verificarPrerequisitosCenario(cenarioId: CenarioRapidoId, personas: readonly PlaygroundPersona[], organizacoes: readonly Organizacao[], agentes: readonly Pick<EffectiveAgent, "id" | "status">[]): PreRequisitosCenario {
  const cenario = cenarioPorId(cenarioId);
  const persona = escolherPersonaParaCenario(cenarioId, personas, organizacoes);
  const pendencias: string[] = [];
  if (!persona) pendencias.push("Nenhuma persona disponível com telefone WhatsApp cadastrado.");
  if (persona && cenarioId === "desambiguacao" && persona.carteira.length < 2) pendencias.push("Persona com Carteira de 2 ou mais Organizações.");
  if (persona && cenarioId === "bloqueio-rbac" && persona.grupos.length === 0) pendencias.push("Persona com grupo WhatsApp registrado.");
  if (persona && cenarioId === "bloqueio-rbac" && persona.maxNivelPermissao >= 4) pendencias.push("Persona com Nível de Permissão abaixo de 4 (Nível Master não é bloqueado pelo RBAC).");
  const agente = agentes.find((item) => item.id === cenario.alvo);
  if (agentes.length === 0) pendencias.push("Catálogo de agentes ainda não carregado (é preciso um agente ativo).");
  else if (!agente) pendencias.push(`Agente ${cenario.alvo} não encontrado no catálogo efetivo (é preciso um agente ativo).`);
  else if (agente.status !== "ativo") pendencias.push(`Agente ${cenario.alvo} precisa estar ativo (status atual: ${agente.status}).`);
  return { cenarioId, pronto: pendencias.length === 0, pendencias };
}

export function verificarPrerequisitosDosCenarios(personas: readonly PlaygroundPersona[], organizacoes: readonly Organizacao[], agentes: readonly Pick<EffectiveAgent, "id" | "status">[]): Record<CenarioRapidoId, PreRequisitosCenario> {
  const ids: CenarioRapidoId[] = ["calcular-gmd", "desambiguacao", "bloqueio-rbac", "tela-vermelha"];
  return Object.fromEntries(ids.map((id) => [id, verificarPrerequisitosCenario(id, personas, organizacoes, agentes)])) as Record<CenarioRapidoId, PreRequisitosCenario>;
}

export function resumirConformidade(avaliacoes: readonly AvaliacaoCenario[], total: number = CENARIOS_RAPIDOS.length): ResumoConformidade {
  const conformes = avaliacoes.filter((item) => item.veredito === "conforme").length;
  const divergentes = avaliacoes.filter((item) => item.veredito === "divergente").length;
  const pendentes = Math.max(0, total - conformes - divergentes);
  const partes = [`${conformes} de ${total} conformes`];
  if (divergentes > 0) partes.push(`${divergentes} ${divergentes === 1 ? "divergente" : "divergentes"}`);
  if (pendentes > 0) partes.push(`${pendentes} sem status`);
  return { total, conformes, divergentes, pendentes, texto: partes.join(" · ") };
}

export function identificarCenario(texto: string, canal: PlaygroundChannel, alvo: string): CenarioRapidoId | null {
  const normalizado = texto.trim();
  return CENARIOS_RAPIDOS.find((item) => item.texto === normalizado && item.canal === canal && item.alvo === alvo)?.id ?? null;
}

/** Converte a configuração do Playground no corpo de `POST /api/chat/simulate`. */
export function montarRequisicaoSimulacao(config: ConfiguracaoPlayground): PlaygroundSimulateRequest {
  if (!config.persona) throw new Error("Selecione uma persona para simular a mensagem.");
  const texto = config.texto.trim();
  if (!texto) throw new Error("Digite a mensagem a ser simulada.");
  const emGrupo = config.canal === "whatsapp_group";
  // Grupo escolhido > grupo da persona > (sem chatId) primeiro grupo configurado da Organização.
  const chatIdGrupo = emGrupo ? config.grupoChatId?.trim() || config.persona.grupos[0]?.wahaGroupId : undefined;
  if (emGrupo && !chatIdGrupo && !config.orgTemGrupoConfigurado) {
    throw new Error("A persona selecionada não participa de nenhum grupo WhatsApp e a Organização não tem Grupo de Área configurado.");
  }
  const requisicao: PlaygroundSimulateRequest = {
    senderPhone: config.persona.telefoneWhatsapp,
    senderName: config.persona.nome,
    text: texto,
    channel: config.canal,
    isGroup: emGrupo,
    targetAgentId: config.alvo || ALVO_ORQUESTRADOR,
    deliver: false,
  };
  if (emGrupo) {
    if (chatIdGrupo) requisicao.chatId = chatIdGrupo;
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
  /** Somente na execução ao vivo. */
  estado?: EstadoPasso;
  durationMs?: number | null;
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

// ---------------------------------------------------------------------------
// Execução ao vivo (NDJSON de `POST /api/chat/simulate/stream`)
// ---------------------------------------------------------------------------

export type EstadoPasso = "running" | "ok" | "erro" | "cancelado";
export type FaseExecucao = "executando" | "concluido" | "erro" | "interrompido";

export const ROTULOS_ETAPA: Record<PlaygroundStreamStage, string> = {
  executor: "Executor",
  auditor: "Auditor cross-model",
  aprovacao_humana: "Aprovação Humana",
  finalizacao: "Finalização",
};

export const ORDEM_ETAPAS: readonly PlaygroundStreamStage[] = ["executor", "auditor", "aprovacao_humana", "finalizacao"];

type Roteamento = NonNullable<PlaygroundSimulateResponse["routing"]>;

export type PassoExecucao =
  | { tipo: "roteamento"; chave: string; routing: Roteamento }
  | { tipo: "agente"; chave: string; agentId: string; delegacao: boolean }
  | { tipo: "skill"; chave: string; agentId: string; skills: PlaygroundLoadedSkill[] }
  | {
      tipo: "ferramenta";
      chave: string;
      id: string;
      toolId: string;
      agentId: string;
      tipoFerramenta: "deterministica" | "externa";
      input: unknown;
      output: unknown;
      erro: string | null;
      estado: EstadoPasso;
      durationMs: number | null;
      inicioMs: number;
    }
  | { tipo: "guardrail"; chave: string; guard: string; agentId: string; motivo: string }
  | { tipo: "etapa"; chave: string; stage: PlaygroundStreamStage; estado: EstadoPasso; inicioMs: number; fimMs: number | null };

export interface ResolucaoFerramentasAoVivo {
  agentId: string;
  toolIds: string[];
  missing: string[];
}

export interface ExecucaoAoVivo {
  inicioMs: number;
  /** Momento em que a execução terminou (final, erro ou interrupção). */
  fimMs: number | null;
  fase: FaseExecucao;
  correlationId: string | null;
  targetAgentId: string | null;
  modo: PlaygroundSimulateResponse["mode"] | null;
  modelo: string | null;
  critico: boolean;
  routing: Roteamento | null;
  trilha: string[];
  skills: PlaygroundLoadedSkill[];
  toolResolutions: ResolucaoFerramentasAoVivo[];
  guardrails: PlaygroundGuardrailEvent[];
  passos: PassoExecucao[];
  /** Texto parcial (somente `text-delta`; substituído pela resposta oficial no `final`). */
  texto: string;
  erro: { code: string; message: string } | null;
  /** Contador para chaves estáveis dos passos. */
  seq: number;
}

export function execucaoInicial(inicioMs: number = Date.now(), dados: { targetAgentId?: string | null } = {}): ExecucaoAoVivo {
  return {
    inicioMs,
    fimMs: null,
    fase: "executando",
    correlationId: null,
    targetAgentId: dados.targetAgentId ?? null,
    modo: null,
    modelo: null,
    critico: false,
    routing: null,
    trilha: [],
    skills: [],
    toolResolutions: [],
    guardrails: [],
    passos: [],
    texto: "",
    erro: null,
    seq: 0,
  };
}

function comPasso(estado: ExecucaoAoVivo, criar: (chave: string) => PassoExecucao): ExecucaoAoVivo {
  const seq = estado.seq + 1;
  return { ...estado, seq, passos: [...estado.passos, criar(`p${seq}`)] };
}

/** Fecha passos pendentes: `ok` quando a execução terminou bem, `cancelado` caso contrário. */
function fecharPendentes(passos: PassoExecucao[], destino: EstadoPasso, agora: number): PassoExecucao[] {
  return passos.map((passo) => {
    if (passo.tipo === "ferramenta" && passo.estado === "running") {
      return { ...passo, estado: destino, durationMs: passo.durationMs ?? Math.max(0, agora - passo.inicioMs) };
    }
    if (passo.tipo === "etapa" && passo.estado === "running") {
      return { ...passo, estado: destino, fimMs: agora };
    }
    return passo;
  });
}

/**
 * Reducer puro da execução ao vivo: aplica um evento NDJSON e devolve o novo estado.
 * Eventos chegando após o fim da execução são ignorados (exceto `final`, idempotente).
 */
export function aplicarEventoStream(
  estado: ExecucaoAoVivo,
  evento: PlaygroundStreamEvent,
  agora: number = Date.now(),
): ExecucaoAoVivo {
  if (estado.fase !== "executando" && evento.type !== "final") return estado;
  switch (evento.type) {
    case "ping":
      return estado;
    case "start":
      return {
        ...estado,
        correlationId: evento.correlationId,
        targetAgentId: evento.targetAgentId,
        modo: evento.mode,
        modelo: evento.modelUsed ?? estado.modelo,
        critico: evento.critico ?? estado.critico,
      };
    case "routing":
      return comPasso({ ...estado, routing: evento.routing }, (chave) => ({
        tipo: "roteamento",
        chave,
        routing: evento.routing,
      }));
    case "agent": {
      // O fim da parte do agente interessa só ao Escritório 3D; aqui a trilha mostra quem começou.
      if (evento.fase === "fim" || estado.trilha[estado.trilha.length - 1] === evento.agentId) return estado;
      const delegacao = estado.trilha.length > 0;
      return comPasso({ ...estado, trilha: [...estado.trilha, evento.agentId] }, (chave) => ({
        tipo: "agente",
        chave,
        agentId: evento.agentId,
        delegacao,
      }));
    }
    case "skills": {
      if (evento.skills.length === 0) return estado;
      const novas = evento.skills.filter(
        (skill) =>
          !estado.skills.some(
            (atual) => atual.agentId === skill.agentId && atual.name === skill.name && atual.version === skill.version,
          ),
      );
      if (novas.length === 0) return estado;
      return comPasso({ ...estado, skills: [...estado.skills, ...novas] }, (chave) => ({
        tipo: "skill",
        chave,
        agentId: evento.agentId,
        skills: novas,
      }));
    }
    case "tool-resolution":
      return {
        ...estado,
        toolResolutions: [
          ...estado.toolResolutions.filter((item) => item.agentId !== evento.agentId),
          { agentId: evento.agentId, toolIds: [...evento.toolIds], missing: [...evento.missing] },
        ],
      };
    case "tool-start":
      if (estado.passos.some((passo) => passo.tipo === "ferramenta" && passo.id === evento.id)) return estado;
      return comPasso(estado, (chave) => ({
        tipo: "ferramenta",
        chave,
        id: evento.id,
        toolId: evento.toolId,
        agentId: evento.agentId,
        tipoFerramenta: evento.kind,
        input: evento.input,
        output: undefined,
        erro: null,
        estado: "running",
        durationMs: null,
        inicioMs: agora,
      }));
    case "tool-end":
      return {
        ...estado,
        passos: estado.passos.map((passo) =>
          passo.tipo === "ferramenta" && passo.id === evento.id
            ? {
                ...passo,
                output: evento.output,
                erro: evento.error ?? null,
                estado: evento.error ? "erro" : "ok",
                durationMs: evento.durationMs,
              }
            : passo,
        ),
      };
    case "guardrail":
      return comPasso(
        { ...estado, guardrails: [...estado.guardrails, { guard: evento.guard, agentId: evento.agentId, motivo: evento.motivo }] },
        (chave) => ({ tipo: "guardrail", chave, guard: evento.guard, agentId: evento.agentId, motivo: evento.motivo }),
      );
    case "stage": {
      const critico = true;
      const existente = [...estado.passos]
        .reverse()
        .find((passo) => passo.tipo === "etapa" && passo.stage === evento.stage && passo.estado === "running");
      if (evento.state === "done") {
        if (!existente) {
          return comPasso({ ...estado, critico }, (chave) => ({
            tipo: "etapa",
            chave,
            stage: evento.stage,
            estado: "ok",
            inicioMs: agora,
            fimMs: agora,
          }));
        }
        return {
          ...estado,
          critico,
          passos: estado.passos.map((passo) =>
            passo === existente && passo.tipo === "etapa" ? { ...passo, estado: "ok", fimMs: agora } : passo,
          ),
        };
      }
      if (existente) return { ...estado, critico };
      return comPasso({ ...estado, critico }, (chave) => ({
        tipo: "etapa",
        chave,
        stage: evento.stage,
        estado: "running",
        inicioMs: agora,
        fimMs: null,
      }));
    }
    case "text-delta":
      return { ...estado, texto: estado.texto + evento.delta };
    case "final": {
      const resposta = evento.response;
      const fimMs = estado.fimMs ?? agora;
      return {
        ...estado,
        fase: "concluido",
        fimMs,
        correlationId: resposta.correlationId,
        targetAgentId: resposta.targetAgentId,
        modo: resposta.mode,
        modelo: resposta.modelUsed ?? estado.modelo,
        routing: resposta.routing ?? estado.routing,
        trilha: resposta.trail.length > 0 ? [...resposta.trail] : estado.trilha,
        texto: resposta.resposta,
        erro: null,
        passos: fecharPendentes(estado.passos, "ok", fimMs),
      };
    }
    case "error":
      return {
        ...estado,
        fase: "erro",
        fimMs: agora,
        erro: { code: evento.code, message: evento.message },
        passos: fecharPendentes(estado.passos, "cancelado", agora),
      };
    default:
      return estado;
  }
}

/** Encerra a execução do lado do cliente (falha de rede, stream incompleto ou "Parar"). */
export function encerrarExecucao(
  estado: ExecucaoAoVivo,
  fase: Exclude<FaseExecucao, "executando" | "concluido">,
  agora: number = Date.now(),
  erro?: { code: string; message: string },
): ExecucaoAoVivo {
  if (estado.fase !== "executando") return estado;
  return {
    ...estado,
    fase,
    fimMs: agora,
    erro: erro ?? estado.erro,
    passos: fecharPendentes(estado.passos, "cancelado", agora),
  };
}

export function duracaoExecucaoMs(estado: ExecucaoAoVivo, agora: number = Date.now()): number {
  return Math.max(0, (estado.fimMs ?? agora) - estado.inicioMs);
}

/** "4,2 s" com uma casa (cronômetro do cabeçalho de passos). */
export function formatarDuracaoCurta(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
}

export function rotuloPassos(total: number): string {
  return total === 1 ? "1 passo" : `${total} passos`;
}

/** Etapa do Workflow Crítico em andamento (para o texto "Auditando resposta…"). */
export function etapaAtual(estado: ExecucaoAoVivo): PlaygroundStreamStage | null {
  for (let indice = estado.passos.length - 1; indice >= 0; indice -= 1) {
    const passo = estado.passos[indice];
    if (passo?.tipo === "etapa" && passo.estado === "running") return passo.stage;
  }
  return null;
}

export interface EtapaRaioX {
  stage: PlaygroundStreamStage;
  rotulo: string;
  estado: EstadoPasso | "pendente";
}

export interface RaioXParcial {
  modo: PlaygroundSimulateResponse["mode"] | null;
  targetAgentId: string | null;
  trilha: string[];
  roteamento: Roteamento | null;
  skills: PlaygroundLoadedSkill[];
  ferramentasDeterministicas: ChamadaFerramentaXRay[];
  ferramentasExternas: ChamadaFerramentaXRay[];
  capacidadesFaltantes: CapacidadeFaltante[];
  guardrails: PlaygroundGuardrailEvent[];
  modelo: string | null;
  correlationId: string | null;
  critico: boolean;
  etapas: EtapaRaioX[];
  fase: FaseExecucao;
}

/** O que o Raio-X consegue mostrar enquanto a execução ainda está em andamento. */
export function raioXParcial(estado: ExecucaoAoVivo): RaioXParcial {
  const chamadas: ChamadaFerramentaXRay[] = [];
  for (const passo of estado.passos) {
    if (passo.tipo !== "ferramenta") continue;
    chamadas.push({
      chave: passo.chave,
      agentId: passo.agentId,
      toolId: passo.toolId,
      tipo: passo.tipoFerramenta,
      input: passo.input,
      output: passo.output,
      erro: passo.erro,
      at: null,
      estado: passo.estado,
      durationMs: passo.durationMs,
    });
  }
  const capacidadesFaltantes: CapacidadeFaltante[] = [];
  for (const resolucao of estado.toolResolutions) {
    for (const capacidade of resolucao.missing) {
      if (!capacidadesFaltantes.some((item) => item.agentId === resolucao.agentId && item.capacidade === capacidade)) {
        capacidadesFaltantes.push({ agentId: resolucao.agentId, capacidade });
      }
    }
  }
  const etapas: EtapaRaioX[] = estado.critico
    ? ORDEM_ETAPAS.map((stage) => {
        const passo = [...estado.passos].reverse().find((item) => item.tipo === "etapa" && item.stage === stage);
        return {
          stage,
          rotulo: ROTULOS_ETAPA[stage],
          estado: passo && passo.tipo === "etapa" ? passo.estado : "pendente",
        };
      })
    : [];
  const trilha =
    estado.trilha.length > 0 ? [...estado.trilha] : estado.targetAgentId ? [estado.targetAgentId] : [];
  return {
    modo: estado.modo,
    targetAgentId: estado.targetAgentId,
    trilha,
    roteamento: estado.routing,
    skills: estado.skills,
    ferramentasDeterministicas: chamadas.filter((chamada) => chamada.tipo === "deterministica"),
    ferramentasExternas: chamadas.filter((chamada) => chamada.tipo === "externa"),
    capacidadesFaltantes,
    guardrails: estado.guardrails,
    modelo: estado.modelo,
    correlationId: estado.correlationId,
    critico: estado.critico,
    etapas,
    fase: estado.fase,
  };
}

// ---------------------------------------------------------------------------
// Conversas do Playground salvas (`/api/chat/conversas`)
// ---------------------------------------------------------------------------

/** Id de conversa = `sessionThreadId`: sempre um UUID v4 (o servidor só grava UUID). */
export function novoIdConversa(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Reconstrói a timeline de um turno salvo reaplicando os eventos gravados no mesmo
 * reducer da execução ao vivo (os instantes relativos viram o `agora` de cada evento).
 */
export function reconstruirExecucao(turno: PlaygroundTurnoSalvo): ExecucaoAoVivo {
  const inicio = Date.parse(turno.enviadoEm);
  const base = Number.isNaN(inicio) ? 0 : inicio;
  let estado = execucaoInicial(base, { targetAgentId: turno.alvo });
  let ultimoT = 0;
  for (const { t, evento } of turno.eventos) {
    ultimoT = Math.max(ultimoT, t);
    estado = aplicarEventoStream(estado, evento, base + t);
  }
  const fim = base + Math.max(turno.duracaoMs ?? 0, ultimoT);
  if (turno.estado === "ok" && turno.resposta) {
    return aplicarEventoStream(estado, { type: "final", response: turno.resposta }, fim);
  }
  return encerrarExecucao(
    estado,
    turno.estado === "interrompido" ? "interrompido" : "erro",
    fim,
    turno.erro ?? undefined,
  );
}

/** "agora", "há 5 min", "há 3 h", "ontem", "12/12" — rótulo curto da lista de conversas. */
export function rotuloQuando(iso: string, agora: number = Date.now()): string {
  const quando = Date.parse(iso);
  if (Number.isNaN(quando)) return "";
  const minutos = Math.floor((agora - quando) / 60_000);
  if (minutos < 1) return "agora";
  if (minutos < 60) return `há ${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `há ${horas} h`;
  if (horas < 48) return "ontem";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(quando);
}

/** Atualização otimista da lista após um turno: sobe a conversa e conta o turno. */
export function tocarConversaNaLista(
  lista: readonly PlaygroundConversaResumo[],
  conversa: PlaygroundConversaResumo,
): PlaygroundConversaResumo[] {
  return [conversa, ...lista.filter((item) => item.id !== conversa.id)];
}
