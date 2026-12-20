/**
 * Lógica pura do Máxima Agent Studio (sem DOM): organograma a partir dos agentes
 * efetivos, rascunho/diff de edição, editores de treinamento, guardas de exclusão,
 * aviso de independência cross-model e composição de POPs (`SKILL.md`).
 */
import {
  AcaoIrreversivelTipoSchema,
  CANONICAL_AGENT_IDS,
  STUDIO_MODEL_OPTIONS,
  isCrossModelIndependent,
  isStructuralAgentId,
  lerModeloDeConexao,
  modelFamilyOf,
  type AcaoIrreversivelTipo,
  type AgentFront,
  type AgentSource,
  type AgentStatus,
  type AgentTrainingConfig,
  type CreateAgentRequest,
  type DiretoriaAgente,
  type EffectiveAgent,
  type Equipe,
  type FewShotExample,
  type NivelPermissao,
  type SkillCatalogEntry,
  type SkillPopFrontmatter,
  type StudioModelosResponse,
  type UpdateAgentRequest,
} from "@maxima/shared-types";

// ---------------------------------------------------------------------------
// Rótulos
// ---------------------------------------------------------------------------

export const ROTULOS_STATUS_AGENTE: Record<AgentStatus, string> = {
  ativo: "Ativo",
  sandbox: "Sandbox",
  inativo: "Inativo",
};

export function tomStatusAgente(status: AgentStatus): "emerald" | "amber" | "neutral" {
  if (status === "ativo") return "emerald";
  if (status === "sandbox") return "amber";
  return "neutral";
}

export const ROTULOS_ORIGEM_AGENTE: Record<AgentSource, string> = {
  canonical: "Canônico",
  canonical_override: "Override",
  modelo_override: "Modelo",
  custom: "Customizado",
  architect_sandbox: "Arquiteto",
};

export const DESCRICOES_ORIGEM_AGENTE: Record<AgentSource, string> = {
  canonical: "Template canônico versionado no Git, sem alteração nesta Organização.",
  canonical_override: "Template canônico com ajuste gravado nesta camada.",
  modelo_override: "Agente criado no Modelo Fazenda, com ajuste gravado nesta fazenda.",
  custom: "Agente customizado criado no Studio para esta Organização.",
  architect_sandbox: "Agente proposto pelo Arquiteto de Agentes.",
};

export function tomOrigemAgente(source: AgentSource): "forest" | "amber" | "emerald" | "neutral" {
  if (source === "canonical") return "neutral";
  if (source === "canonical_override") return "forest";
  if (source === "custom") return "emerald";
  return "amber";
}

/**
 * Rótulo de um valor de modelo: `conexao:<id>/<modelo>` vira "modelo · conexão" (ou só o modelo,
 * sem a lista da Central de IA); ids conhecidos do Model Router viram o nome comercial.
 */
export function rotuloModelo(modelId: string | undefined | null, modelos?: StudioModelosResponse | null): string {
  if (!modelId) return "—";
  const ref = lerModeloDeConexao(modelId);
  if (ref) {
    const opcao = modelos?.opcoes.find((item) => item.valor === modelId);
    return opcao ? `${opcao.modelo} · ${opcao.conexaoNome}` : ref.modelo;
  }
  return STUDIO_MODEL_OPTIONS.find((opcao) => opcao.id === modelId)?.label ?? modelId;
}

/** O agente segue o "Padrão da plataforma" (a Função de IA escolhe o modelo)? */
export function segueModeloPadrao(agente: Pick<EffectiveAgent, "defaultModel" | "modeloPadrao">): boolean {
  return Boolean(agente.modeloPadrao) && agente.defaultModel === agente.modeloPadrao;
}

/** Rótulo curto do modelo de um agente nas listas: "Padrão" quando a função decide. */
export function rotuloModeloDoAgente(
  agente: Pick<EffectiveAgent, "defaultModel" | "modeloPadrao">,
  modelos?: StudioModelosResponse | null,
): string {
  return segueModeloPadrao(agente) ? "Padrão" : rotuloModelo(agente.defaultModel, modelos);
}

export type FuncaoIaAgente = NonNullable<EffectiveAgent["funcaoIa"]>;

export const ROTULO_FAMILIA: Record<string, string> = { anthropic: "Anthropic", google: "Google", openai: "OpenAI" };

export interface OpcaoModelo {
  valor: string;
  rotulo: string;
}

export interface OpcoesModeloAgente {
  /** "Padrão da plataforma (…)": o valor que deixa a Função de IA escolher o modelo. */
  padrao: OpcaoModelo | null;
  /** Modelos das conexões ativas da Central de IA, por conexão. */
  grupos: Array<{ rotulo: string; opcoes: OpcaoModelo[] }>;
  /** O valor atual quando ele não está nas opções (modelo antigo, conexão desativada…). */
  atual: OpcaoModelo | null;
  /** A Central de IA respondeu e nenhuma conexão ativa listou modelos (sem conexão ou sem teste aprovado). */
  semConexoes: boolean;
}

/**
 * Opções do seletor de modelo de um agente. Sem a lista da Central de IA (servidor antigo ou
 * fora do ar), cai no catálogo fixo do Model Router.
 */
export function opcoesModeloAgente(params: {
  valor: string;
  modelos: StudioModelosResponse | null;
  padrao?: { valor: string; funcao: FuncaoIaAgente } | null;
}): OpcoesModeloAgente {
  const { valor, modelos, padrao } = params;
  const opcaoPadrao: OpcaoModelo | null = padrao
    ? {
        valor: padrao.valor,
        rotulo: modelos ? `Padrão da plataforma (${modelos.padrao[padrao.funcao].rotulo})` : "Padrão da plataforma",
      }
    : null;
  const grupos = new Map<string, OpcaoModelo[]>();
  const incluir = (grupo: string, opcao: OpcaoModelo) => {
    if (opcaoPadrao && opcao.valor === opcaoPadrao.valor) return;
    grupos.set(grupo, [...(grupos.get(grupo) ?? []), opcao]);
  };
  if (modelos) {
    for (const opcao of modelos.opcoes) incluir(opcao.conexaoNome, { valor: opcao.valor, rotulo: opcao.modelo });
  } else {
    for (const opcao of STUDIO_MODEL_OPTIONS) incluir(ROTULO_FAMILIA[opcao.family] ?? opcao.family, { valor: opcao.id, rotulo: opcao.label });
  }
  const lista = [...grupos].map(([rotulo, opcoes]) => ({ rotulo, opcoes }));
  const conhecido = (opcaoPadrao?.valor === valor) || lista.some((g) => g.opcoes.some((o) => o.valor === valor));
  return {
    padrao: opcaoPadrao,
    grupos: lista,
    atual: valor && !conhecido ? { valor, rotulo: `${rotuloModelo(valor, modelos)} (atual)` } : null,
    semConexoes: Boolean(modelos) && lista.length === 0,
  };
}

/** Famílias que as funções usam agora (Central de IA), para a regra Cross-Model na tela. */
export type FamiliasDaPlataforma = Record<FuncaoIaAgente, string>;

export function familiasDaPlataforma(modelos: StudioModelosResponse | null | undefined): FamiliasDaPlataforma | null {
  return modelos
    ? { roteador: modelos.padrao.roteador.familia, executor: modelos.padrao.executor.familia, auditor: modelos.padrao.auditor.familia }
    : null;
}

// ---------------------------------------------------------------------------
// Organograma (Nível 0 / 1 / 2) a partir dos agentes efetivos
// ---------------------------------------------------------------------------

export interface RamoDiretor {
  diretor: EffectiveAgent;
  subordinados: EffectiveAgent[];
}

export interface Organograma {
  estruturais: EffectiveAgent[];
  diretores: RamoDiretor[];
  /** Nível 2 cujo `parentDirectorId` não aponta para um Diretor efetivo. */
  orfaos: EffectiveAgent[];
  total: number;
}

/**
 * Monta o organograma em 3 níveis. Os subordinados de cada Diretor são derivados de
 * `parentDirectorId` dos agentes efetivos (não de `subordinateIds`), refletindo na hora
 * um Nível 2 recém-criado.
 */
export function construirOrganograma(agentes: readonly EffectiveAgent[]): Organograma {
  const estruturais = agentes.filter((agente) => agente.tier === 0);
  const diretoresLista = agentes.filter((agente) => agente.tier === 1);
  const idsDiretores = new Set(diretoresLista.map((diretor) => diretor.id));
  const especialistas = agentes.filter((agente) => agente.tier === 2);
  const diretores = diretoresLista.map((diretor) => ({
    diretor,
    subordinados: especialistas.filter((agente) => agente.parentDirectorId === diretor.id),
  }));
  const orfaos = especialistas.filter(
    (agente) => !agente.parentDirectorId || !idsDiretores.has(agente.parentDirectorId),
  );
  return { estruturais, diretores, orfaos, total: agentes.length };
}

export interface FiltroAgentes {
  busca: string;
  status: AgentStatus | "todos";
  origem: AgentSource | "todas";
  frente: AgentFront | "todas";
  /** Segmento por Diretoria do catálogo exibido (ADR-0012). Ausente = todas. */
  diretoria?: DiretoriaAgente | "todas";
}

export const FILTRO_AGENTES_PADRAO: FiltroAgentes = {
  busca: "",
  status: "todos",
  origem: "todas",
  frente: "todas",
};

function normalizarBusca(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function agenteCorrespondeFiltro(agente: EffectiveAgent, filtro: FiltroAgentes): boolean {
  if (filtro.status !== "todos" && agente.status !== filtro.status) return false;
  if (filtro.origem !== "todas" && agente.source !== filtro.origem) return false;
  if (filtro.frente !== "todas" && agente.front !== filtro.frente) return false;
  if (filtro.diretoria && filtro.diretoria !== "todas" && agente.diretoria !== filtro.diretoria) return false;
  const termo = normalizarBusca(filtro.busca);
  if (!termo) return true;
  const alvo = normalizarBusca(
    [agente.id, agente.nome, agente.descricao, ...agente.deterministicToolIds, ...agente.requiredExternalCapabilities].join(" "),
  );
  return alvo.includes(termo);
}

export function filtroAtivo(filtro: FiltroAgentes): boolean {
  return (
    filtro.busca.trim().length > 0 ||
    filtro.status !== "todos" ||
    filtro.origem !== "todas" ||
    filtro.frente !== "todas" ||
    (filtro.diretoria !== undefined && filtro.diretoria !== "todas")
  );
}

/**
 * Aplica o filtro preservando o contexto hierárquico: um Diretor aparece quando ele ou
 * algum subordinado corresponde; neste caso só os subordinados correspondentes são exibidos
 * (ou todos, quando o próprio Diretor corresponde).
 */
export function filtrarOrganograma(organograma: Organograma, filtro: FiltroAgentes): Organograma {
  if (!filtroAtivo(filtro)) return organograma;
  const estruturais = organograma.estruturais.filter((agente) => agenteCorrespondeFiltro(agente, filtro));
  const diretores: RamoDiretor[] = [];
  for (const ramo of organograma.diretores) {
    const diretorOk = agenteCorrespondeFiltro(ramo.diretor, filtro);
    const subordinados = ramo.subordinados.filter((agente) => agenteCorrespondeFiltro(agente, filtro));
    if (diretorOk || subordinados.length > 0) {
      diretores.push({ diretor: ramo.diretor, subordinados: subordinados.length > 0 || !diretorOk ? subordinados : ramo.subordinados });
    }
  }
  const orfaos = organograma.orfaos.filter((agente) => agenteCorrespondeFiltro(agente, filtro));
  const total =
    estruturais.length + diretores.reduce((soma, ramo) => soma + 1 + ramo.subordinados.length, 0) + orfaos.length;
  return { estruturais, diretores, orfaos, total };
}

export function contarPorStatus(agentes: readonly EffectiveAgent[]): Record<AgentStatus, number> {
  const contagem: Record<AgentStatus, number> = { ativo: 0, sandbox: 0, inativo: 0 };
  for (const agente of agentes) contagem[agente.status] += 1;
  return contagem;
}

// ---------------------------------------------------------------------------
// Rascunho de edição e diff (somente campos alterados no PUT)
// ---------------------------------------------------------------------------

export interface AgenteRascunho {
  nome: string;
  descricao: string;
  front: AgentFront;
  parentDirectorId: string | null;
  minNivelPermissao: NivelPermissao;
  defaultModel: string;
  auditorModel: string;
  deterministicToolIds: string[];
  requiredExternalCapabilities: string[];
  requiresCrossModelAudit: boolean;
  hasIrreversibleActions: boolean;
  status: AgentStatus;
  trainingConfig: AgentTrainingConfig;
}

export function clonarTreinamento(config: AgentTrainingConfig): AgentTrainingConfig {
  return {
    systemInstructions: config.systemInstructions,
    toneRules: [...config.toneRules],
    antiOverflowRules: [...config.antiOverflowRules],
    fewShotExamples: config.fewShotExamples.map((exemplo) => ({ ...exemplo })),
    customParameters: JSON.parse(JSON.stringify(config.customParameters ?? {})) as Record<string, unknown>,
  };
}

export function rascunhoDoAgente(agente: EffectiveAgent): AgenteRascunho {
  return {
    nome: agente.nome,
    descricao: agente.descricao,
    front: agente.front,
    parentDirectorId: agente.parentDirectorId,
    minNivelPermissao: agente.minNivelPermissao,
    defaultModel: agente.defaultModel,
    auditorModel: agente.auditorModel ?? "",
    deterministicToolIds: [...agente.deterministicToolIds],
    requiredExternalCapabilities: [...agente.requiredExternalCapabilities],
    requiresCrossModelAudit: agente.requiresCrossModelAudit,
    hasIrreversibleActions: agente.hasIrreversibleActions,
    status: agente.status,
    trainingConfig: clonarTreinamento(agente.trainingConfig),
  };
}

/** Igualdade estrutural estável (ordem de chaves de objetos irrelevante). */
export function igualProfundo(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, indice) => igualProfundo(item, b[indice]));
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const chavesA = Object.keys(ra).filter((chave) => ra[chave] !== undefined);
  const chavesB = Object.keys(rb).filter((chave) => rb[chave] !== undefined);
  if (chavesA.length !== chavesB.length) return false;
  return chavesA.every((chave) => igualProfundo(ra[chave], rb[chave]));
}

function listaLimpa(itens: readonly string[]): string[] {
  return itens.map((item) => item.trim()).filter((item) => item.length > 0);
}

/** Normaliza o treinamento antes de enviar (remove linhas vazias, apara espaços). */
export function normalizarTreinamento(config: AgentTrainingConfig): AgentTrainingConfig {
  return {
    systemInstructions: config.systemInstructions.trim(),
    toneRules: listaLimpa(config.toneRules),
    antiOverflowRules: listaLimpa(config.antiOverflowRules),
    fewShotExamples: config.fewShotExamples
      .map((exemplo) => ({
        userMessage: exemplo.userMessage.trim(),
        expectedBehavior: exemplo.expectedBehavior.trim(),
        idealResponse: exemplo.idealResponse.trim(),
      }))
      .filter((exemplo) => exemplo.userMessage || exemplo.expectedBehavior || exemplo.idealResponse),
    customParameters: config.customParameters,
  };
}

/**
 * Calcula o corpo do `PUT /agentes/:agentId` apenas com os campos alterados.
 * `trainingConfig` é enviado inteiro quando qualquer parte muda.
 */
export function calcularPatchAgente(original: EffectiveAgent, rascunho: AgenteRascunho): UpdateAgentRequest {
  const base = rascunhoDoAgente(original);
  const patch: UpdateAgentRequest = {};
  if (rascunho.nome.trim() !== base.nome) patch.nome = rascunho.nome.trim();
  if (rascunho.descricao.trim() !== base.descricao) patch.descricao = rascunho.descricao.trim();
  if (rascunho.front !== base.front) patch.front = rascunho.front;
  if ((rascunho.parentDirectorId ?? null) !== (base.parentDirectorId ?? null)) {
    patch.parentDirectorId = rascunho.parentDirectorId ?? null;
  }
  if (rascunho.minNivelPermissao !== base.minNivelPermissao) patch.minNivelPermissao = rascunho.minNivelPermissao;
  if (rascunho.defaultModel !== base.defaultModel) patch.defaultModel = rascunho.defaultModel;
  if (rascunho.auditorModel.trim() !== base.auditorModel && rascunho.auditorModel.trim().length > 0) {
    patch.auditorModel = rascunho.auditorModel.trim();
  }
  if (!igualProfundo([...rascunho.deterministicToolIds].sort(), [...base.deterministicToolIds].sort())) {
    patch.deterministicToolIds = [...rascunho.deterministicToolIds];
  }
  const capacidades = listaLimpa(rascunho.requiredExternalCapabilities);
  if (!igualProfundo(capacidades, base.requiredExternalCapabilities)) {
    patch.requiredExternalCapabilities = capacidades;
  }
  if (rascunho.requiresCrossModelAudit !== base.requiresCrossModelAudit) {
    patch.requiresCrossModelAudit = rascunho.requiresCrossModelAudit;
  }
  if (rascunho.hasIrreversibleActions !== base.hasIrreversibleActions) {
    patch.hasIrreversibleActions = rascunho.hasIrreversibleActions;
  }
  if (rascunho.status !== base.status) patch.status = rascunho.status;
  const treinoNovo = normalizarTreinamento(rascunho.trainingConfig);
  const treinoBase = normalizarTreinamento(base.trainingConfig);
  if (!igualProfundo(treinoNovo, treinoBase)) patch.trainingConfig = treinoNovo;
  return patch;
}

export function camposAlterados(patch: UpdateAgentRequest): string[] {
  return Object.keys(patch).filter((chave) => chave !== "ator");
}

export function rascunhoSujo(original: EffectiveAgent, rascunho: AgenteRascunho): boolean {
  return camposAlterados(calcularPatchAgente(original, rascunho)).length > 0;
}

export const ROTULOS_CAMPOS_AGENTE: Record<string, string> = {
  nome: "Nome",
  descricao: "Descrição",
  front: "Frente",
  parentDirectorId: "Diretor Pai",
  minNivelPermissao: "Nível de Permissão mínimo",
  defaultModel: "Modelo de IA",
  auditorModel: "Modelo auditor",
  deterministicToolIds: "Ferramentas Determinísticas",
  requiredExternalCapabilities: "Capacidades Externas",
  requiresCrossModelAudit: "Auditoria Cross-Model",
  hasIrreversibleActions: "Ação Irreversível",
  skillIds: "POPs vinculados",
  status: "Status",
  trainingConfig: "Treinamento",
};

// ---------------------------------------------------------------------------
// Editores de treinamento (reducers puros)
// ---------------------------------------------------------------------------

export type AcaoLista =
  | { tipo: "adicionar"; valor?: string }
  | { tipo: "editar"; indice: number; valor: string }
  | { tipo: "remover"; indice: number }
  | { tipo: "mover"; indice: number; direcao: -1 | 1 };

export function listaReducer(estado: readonly string[], acao: AcaoLista): string[] {
  switch (acao.tipo) {
    case "adicionar":
      return [...estado, acao.valor ?? ""];
    case "editar":
      return estado.map((item, indice) => (indice === acao.indice ? acao.valor : item));
    case "remover":
      return estado.filter((_, indice) => indice !== acao.indice);
    case "mover":
      return moverItem(estado, acao.indice, acao.direcao);
    default:
      return [...estado];
  }
}

function moverItem<T>(estado: readonly T[], indice: number, direcao: -1 | 1): T[] {
  const destino = indice + direcao;
  if (indice < 0 || indice >= estado.length || destino < 0 || destino >= estado.length) return [...estado];
  const copia = [...estado];
  const [item] = copia.splice(indice, 1);
  copia.splice(destino, 0, item as T);
  return copia;
}

export type AcaoFewShot =
  | { tipo: "adicionar"; exemplo?: Partial<FewShotExample> }
  | { tipo: "editar"; indice: number; campo: keyof FewShotExample; valor: string }
  | { tipo: "remover"; indice: number }
  | { tipo: "mover"; indice: number; direcao: -1 | 1 };

export function fewShotReducer(estado: readonly FewShotExample[], acao: AcaoFewShot): FewShotExample[] {
  switch (acao.tipo) {
    case "adicionar":
      return [
        ...estado,
        {
          userMessage: acao.exemplo?.userMessage ?? "",
          expectedBehavior: acao.exemplo?.expectedBehavior ?? "",
          idealResponse: acao.exemplo?.idealResponse ?? "",
        },
      ];
    case "editar":
      return estado.map((exemplo, indice) =>
        indice === acao.indice ? { ...exemplo, [acao.campo]: acao.valor } : exemplo,
      );
    case "remover":
      return estado.filter((_, indice) => indice !== acao.indice);
    case "mover":
      return moverItem(estado, acao.indice, acao.direcao);
    default:
      return [...estado];
  }
}

export interface ProblemaTreinamento {
  campo: string;
  mensagem: string;
}

export function validarTreinamento(config: AgentTrainingConfig): ProblemaTreinamento[] {
  const problemas: ProblemaTreinamento[] = [];
  config.fewShotExamples.forEach((exemplo, indice) => {
    const preenchidos = [exemplo.userMessage, exemplo.expectedBehavior, exemplo.idealResponse].filter(
      (valor) => valor.trim().length > 0,
    ).length;
    if (preenchidos > 0 && preenchidos < 3) {
      problemas.push({
        campo: `fewShotExamples.${indice}`,
        mensagem: `Exemplo Few-Shot ${indice + 1}: preencha Pergunta, Comportamento Esperado e Resposta Padrão-Ouro.`,
      });
    }
  });
  return problemas;
}

export type ResultadoJson =
  | { ok: true; valor: Record<string, unknown> }
  | { ok: false; erro: string };

/** Valida o editor JSON de `customParameters` (precisa ser um objeto JSON). */
export function parseParametrosCustomizados(texto: string): ResultadoJson {
  const limpo = texto.trim();
  if (limpo.length === 0) return { ok: true, valor: {} };
  let valor: unknown;
  try {
    valor = JSON.parse(limpo);
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : "erro de sintaxe";
    return { ok: false, erro: `JSON inválido: ${detalhe}` };
  }
  if (typeof valor !== "object" || valor === null || Array.isArray(valor)) {
    return { ok: false, erro: "Os parâmetros customizados precisam ser um objeto JSON ({ … })." };
  }
  return { ok: true, valor: valor as Record<string, unknown> };
}

export function formatarParametrosCustomizados(valor: Record<string, unknown>): string {
  return Object.keys(valor).length === 0 ? "{}" : JSON.stringify(valor, null, 2);
}

// ---------------------------------------------------------------------------
// Independência cross-model (ADR-0007)
// ---------------------------------------------------------------------------

export function familiaModelo(modelId: string): string {
  return modelId.trim().length === 0 ? "" : modelFamilyOf(modelId);
}

/**
 * Aviso inline quando executor e auditor compartilham família de modelo. Para o próprio
 * `auditor-cross-model`, verifica todos os agentes efetivos com auditoria obrigatória.
 *
 * Agente no "Padrão da plataforma" usa a família da função na Central de IA (`plataforma`):
 * o Executor para quem executa, o Auditor para o `auditor-cross-model`. Espelha o servidor.
 */
export function avisoCrossModel(params: {
  agentId: string;
  defaultModel: string;
  auditorModel?: string | null;
  requiresCrossModelAudit: boolean;
  agentes: readonly EffectiveAgent[];
  /** Valor de "Padrão da plataforma" deste agente. */
  modeloPadrao?: string;
  /** Famílias das funções agora; sem elas, vale a família do próprio valor. */
  plataforma?: FamiliasDaPlataforma | null;
}): string | null {
  const { agentId, defaultModel, auditorModel, requiresCrossModelAudit, agentes, modeloPadrao, plataforma } = params;
  if (!defaultModel.trim()) return null;
  const noPadrao = (valor: string, padrao: string | undefined) => Boolean(padrao) && valor === padrao;
  const familiaDe = (valor: string, padrao: string | undefined, funcao: "executor" | "auditor") =>
    plataforma && noPadrao(valor, padrao) ? plataforma[funcao] : familiaModelo(valor);
  const rotuloDe = (valor: string, padrao: string | undefined) =>
    noPadrao(valor, padrao) ? "padrão da plataforma" : rotuloModelo(valor);

  if (agentId === CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL) {
    const familiaAuditor = familiaDe(defaultModel, modeloPadrao, "auditor");
    const conflitos = agentes.filter(
      (agente) =>
        agente.id !== agentId &&
        agente.requiresCrossModelAudit &&
        familiaDe(agente.defaultModel, agente.modeloPadrao, "executor") === familiaAuditor,
    );
    if (conflitos.length === 0) return null;
    const nomes = conflitos.slice(0, 3).map((agente) => agente.id).join(", ");
    const extra = conflitos.length > 3 ? ` e mais ${conflitos.length - 3}` : "";
    return `Independência cross-model violada: ${nomes}${extra} usa(m) a mesma família (${familiaAuditor}) do Auditor Cross-Model. O servidor recusará com INDEPENDENCIA_CROSS_MODEL.`;
  }
  if (!requiresCrossModelAudit) return null;
  const familiaExecutor = familiaDe(defaultModel, modeloPadrao, "executor");
  const auditorEfetivo = agentes.find((agente) => agente.id === CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL);
  const candidatos: Array<{ rotulo: string; familia: string }> = [];
  if (auditorModel?.trim()) {
    candidatos.push({
      rotulo: rotuloDe(auditorModel, auditorEfetivo?.modeloPadrao),
      familia: familiaDe(auditorModel, auditorEfetivo?.modeloPadrao, "auditor"),
    });
  }
  if (auditorEfetivo?.defaultModel.trim()) {
    candidatos.push({
      rotulo: rotuloDe(auditorEfetivo.defaultModel, auditorEfetivo.modeloPadrao),
      familia: familiaDe(auditorEfetivo.defaultModel, auditorEfetivo.modeloPadrao, "auditor"),
    });
  }
  for (const candidato of candidatos) {
    if (candidato.familia === familiaExecutor) {
      return `Executor (${rotuloDe(defaultModel, modeloPadrao)}) e auditor (${candidato.rotulo}) pertencem à mesma família "${candidato.familia}". A Auditoria Cross-Model exige famílias diferentes — o servidor recusará com INDEPENDENCIA_CROSS_MODEL.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Guarda de exclusão
// ---------------------------------------------------------------------------

export interface GuardaExclusao {
  permitido: boolean;
  modo: "hard_delete" | "tombstone" | null;
  motivo: string;
}

/** Textos de ocultar/apagar por equipe (ADR-0012): o que some e para quem. */
const MOTIVO_EXCLUSAO_POR_EQUIPE: Record<Equipe, { tombstone: string; hard_delete: string }> = {
  maxima: {
    tombstone: "Herdado do repositório: será ocultado na Máxima. Dá para restaurar depois no painel de agentes ocultos.",
    hard_delete: "Agente criado na Máxima: a exclusão é definitiva.",
  },
  modelo_fazenda: {
    tombstone:
      "Herdado do repositório: será ocultado no Modelo Fazenda e some de todas as fazendas. Dá para restaurar depois no painel de agentes ocultos.",
    hard_delete:
      "Agente criado no Modelo Fazenda: a exclusão é definitiva e vale para todas as fazendas (os ajustes delas para ele também saem).",
  },
  fazenda: {
    tombstone:
      "Herdado do Modelo Fazenda: será ocultado só nesta fazenda. O Modelo e as outras fazendas continuam com ele; dá para restaurar depois.",
    hard_delete: "Agente exclusivo desta fazenda: a exclusão é definitiva.",
  },
};

/** Rótulo do botão de ocultar por equipe. */
export function rotuloOcultar(equipe: Equipe | undefined): string {
  if (equipe === "fazenda") return "Ocultar nesta fazenda";
  if (equipe === "modelo_fazenda") return "Ocultar no Modelo";
  if (equipe === "maxima") return "Ocultar na Máxima";
  return "Ocultar nesta Organização";
}

export function guardaExclusaoAgente(
  agente: Pick<EffectiveAgent, "id" | "tier" | "source" | "deletable" | "isStructural" | "heranca">,
  subordinadosVigentes = 0,
  equipe?: Equipe,
): GuardaExclusao {
  if (agente.isStructural || isStructuralAgentId(agente.id) || agente.tier === 0) {
    return {
      permitido: false,
      modo: null,
      motivo:
        "Agente estrutural de Nível 0 (orquestrador, auditor-cross-model e arquiteto-agentes) nunca pode ser apagado — apenas o treinamento é editável.",
    };
  }
  if (agente.tier === 1 && subordinadosVigentes > 0) {
    return {
      permitido: false,
      modo: null,
      motivo: `Diretor com ${subordinadosVigentes} subordinado(s) vigente(s). Reatribua ou apague os Subagentes antes de apagar o Diretor.`,
    };
  }
  if (!agente.deletable) {
    return {
      permitido: false,
      modo: null,
      motivo:
        agente.tier === 1
          ? "Diretor com Subagentes vigentes nesta Organização. Reatribua ou apague os Subagentes antes de apagar o Diretor."
          : "O servidor marcou este agente como não apagável nesta Organização.",
    };
  }
  // Com herança (ADR-0012): só o que nasceu nesta camada é apagado; o herdado é ocultado.
  const herdado = agente.heranca
    ? agente.heranca.estado !== "exclusivo"
    : agente.source === "canonical" || agente.source === "canonical_override" || agente.source === "modelo_override";
  if (equipe) {
    const modo = herdado ? "tombstone" : "hard_delete";
    return { permitido: true, modo, motivo: MOTIVO_EXCLUSAO_POR_EQUIPE[equipe][modo] };
  }
  if (herdado) {
    return {
      permitido: true,
      modo: "tombstone",
      motivo:
        "Template canônico: será ocultado nesta Organização (tombstone). Outras Organizações continuam usando o template do Git.",
    };
  }
  return {
    permitido: true,
    modo: "hard_delete",
    motivo: "Agente customizado: a exclusão é definitiva nesta Organização.",
  };
}

export function confirmacaoExclusaoValida(digitado: string, agentId: string): boolean {
  return digitado.trim() === agentId;
}

// ---------------------------------------------------------------------------
// Criação manual
// ---------------------------------------------------------------------------

export interface NovoAgenteForm {
  id: string;
  nome: string;
  descricao: string;
  tier: 1 | 2;
  parentDirectorId: string;
  front: Exclude<AgentFront, "estrutural">;
  defaultModel: string;
  auditorModel: string;
  minNivelPermissao: NivelPermissao;
  deterministicToolIds: string[];
  requiredExternalCapabilities: string[];
  requiresCrossModelAudit: boolean;
  hasIrreversibleActions: boolean;
  status: AgentStatus;
  incluirTreinamento: boolean;
  trainingConfig: AgentTrainingConfig;
}

export function novoAgenteFormPadrao(): NovoAgenteForm {
  return {
    id: "",
    nome: "",
    descricao: "",
    tier: 2,
    parentDirectorId: "",
    front: "interna",
    defaultModel: STUDIO_MODEL_OPTIONS[0].id,
    auditorModel: "",
    minNivelPermissao: 1,
    deterministicToolIds: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    hasIrreversibleActions: false,
    status: "sandbox",
    incluirTreinamento: false,
    trainingConfig: {
      systemInstructions: "",
      toneRules: [],
      antiOverflowRules: [],
      fewShotExamples: [],
      customParameters: {},
    },
  };
}

export const SLUG_AGENTE_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function sugerirSlug(nome: string): string {
  return normalizarBusca(nome)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function validarNovoAgente(
  form: NovoAgenteForm,
  agentesExistentes: readonly Pick<EffectiveAgent, "id" | "tier">[],
): Record<string, string> {
  const erros: Record<string, string> = {};
  const id = form.id.trim();
  if (id.length < 3 || id.length > 64 || !SLUG_AGENTE_REGEX.test(id)) {
    erros.id = "Use de 3 a 64 caracteres: letras minúsculas, números e hífens (ex.: fazenda-sanidade-lote).";
  } else if (agentesExistentes.some((agente) => agente.id === id)) {
    erros.id = "Já existe um agente efetivo com este id nesta Organização.";
  }
  if (form.nome.trim().length < 2) erros.nome = "Informe o nome do agente (mínimo 2 caracteres).";
  if (form.descricao.trim().length < 5) erros.descricao = "Descreva a responsabilidade do agente (mínimo 5 caracteres).";
  if (form.tier === 2) {
    if (!form.parentDirectorId) {
      erros.parentDirectorId = "Subagente de Nível 2 exige um Diretor Pai.";
    } else if (!agentesExistentes.some((agente) => agente.id === form.parentDirectorId && agente.tier === 1)) {
      erros.parentDirectorId = "O Diretor Pai precisa ser um Diretor de Nível 1 efetivo.";
    }
  }
  if (form.requiresCrossModelAudit && form.auditorModel && !isCrossModelIndependent(form.defaultModel, form.auditorModel)) {
    erros.auditorModel = "Executor e auditor precisam ser de famílias de modelo diferentes.";
  }
  if (form.incluirTreinamento) {
    const problemas = validarTreinamento(form.trainingConfig);
    if (problemas.length > 0) erros.trainingConfig = problemas[0]?.mensagem ?? "Treinamento incompleto.";
  }
  return erros;
}

export function montarCreateAgentRequest(form: NovoAgenteForm): CreateAgentRequest {
  const requisicao: CreateAgentRequest = {
    id: form.id.trim(),
    nome: form.nome.trim(),
    descricao: form.descricao.trim(),
    tier: form.tier,
    front: form.front,
    parentDirectorId: form.tier === 2 ? form.parentDirectorId || null : null,
    minNivelPermissao: form.minNivelPermissao,
    defaultModel: form.defaultModel,
    deterministicToolIds: [...form.deterministicToolIds],
    requiredExternalCapabilities: listaLimpa(form.requiredExternalCapabilities),
    requiresCrossModelAudit: form.requiresCrossModelAudit,
    hasIrreversibleActions: form.hasIrreversibleActions,
    status: form.status,
  };
  if (form.auditorModel.trim()) requisicao.auditorModel = form.auditorModel.trim();
  if (form.incluirTreinamento) requisicao.trainingConfig = normalizarTreinamento(form.trainingConfig);
  return requisicao;
}

/** Adiciona tags (separadas por vírgula/Enter) sem duplicar. */
export function adicionarTags(atuais: readonly string[], entrada: string): string[] {
  const novas = entrada
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const resultado = [...atuais];
  for (const tag of novas) if (!resultado.includes(tag)) resultado.push(tag);
  return resultado;
}

// ---------------------------------------------------------------------------
// POPs / Skills (`SKILL.md`)
// ---------------------------------------------------------------------------

export const ROTULOS_ORIGEM_SKILL: Record<SkillCatalogEntry["source"], string> = {
  canonical_git: "Canônico · Git",
  modelo_fazenda: "Modelo Fazenda",
  organization_override: "Override da Organização",
  custom: "Customizado",
};

export function tomOrigemSkill(source: SkillCatalogEntry["source"]): "neutral" | "forest" | "emerald" {
  if (source === "canonical_git") return "neutral";
  if (source === "organization_override") return "forest";
  return "emerald";
}

export interface GuardaExclusaoSkill {
  permitido: boolean;
  motivo: string;
}

export function guardaExclusaoSkill(
  entry: Pick<SkillCatalogEntry, "source" | "hasOverride" | "deletable">,
  equipe?: Equipe,
): GuardaExclusaoSkill {
  if (entry.source === "canonical_git" && !entry.hasOverride) {
    return {
      permitido: false,
      motivo:
        "POP canônico versionado no Git (sops/…/SKILL.md): não pode ser apagado pela Organização. Edite-o para criar um override.",
    };
  }
  if (entry.source === "modelo_fazenda") {
    return {
      permitido: false,
      motivo:
        "POP do Modelo Fazenda: edite-o para criar uma versão só desta fazenda. Para mudar em todas as fazendas, edite no Modelo.",
    };
  }
  if (!entry.deletable) {
    return { permitido: false, motivo: "O servidor marcou este POP como não apagável." };
  }
  if (entry.source === "organization_override" || entry.hasOverride) {
    if (equipe === "fazenda") return { permitido: true, motivo: "Apagar a versão desta fazenda volta a valer o POP do Modelo Fazenda." };
    if (equipe === "modelo_fazenda") {
      return {
        permitido: true,
        motivo: "Apagar a versão do Modelo volta a valer o POP do repositório em todas as fazendas sem versão própria.",
      };
    }
    return {
      permitido: true,
      motivo: "Apagar o override restaura o POP canônico do Git nesta Organização.",
    };
  }
  return { permitido: true, motivo: "POP criado nesta camada: todas as versões dele serão removidas." };
}

/** Sugestões de capacidades externas derivadas do catálogo efetivo carregado (sem lista fixa). */
export function capacidadesExternasCanonicas(
  agentes: readonly Pick<EffectiveAgent, "requiredExternalCapabilities">[],
): string[] {
  const nomes = new Set<string>();
  for (const agente of agentes) {
    for (const capacidade of agente.requiredExternalCapabilities) {
      const limpa = capacidade.trim();
      if (limpa) nomes.add(limpa);
    }
  }
  return [...nomes].sort();
}

/** Capacidades exigidas fora do catálogo canônico carregado (para avisar na tela). */
export function capacidadesForaDoCatalogo(capacidades: readonly string[], canonicas: readonly string[]): string[] {
  if (canonicas.length === 0) return [];
  const permitidas = new Set(canonicas);
  return [
    ...new Set(
      capacidades
        .map((capacidade) => capacidade.trim())
        .filter((capacidade) => capacidade.length > 0 && !permitidas.has(capacidade)),
    ),
  ];
}

export function frontmatterPadraoSkill(
  agente: Pick<
    EffectiveAgent,
    | "id"
    | "parentDirectorId"
    | "front"
    | "minNivelPermissao"
    | "deterministicToolIds"
    | "requiredExternalCapabilities"
    | "requiresCrossModelAudit"
    | "hasIrreversibleActions"
    | "irreversibleActions"
    | "tier"
  >,
): SkillPopFrontmatter {
  let acaoIrreversivel: AcaoIrreversivelTipo | null = null;
  for (const acao of agente.irreversibleActions ?? []) {
    const valida = AcaoIrreversivelTipoSchema.safeParse(acao);
    if (valida.success) {
      acaoIrreversivel = valida.data;
      break;
    }
  }
  return {
    name: `pop-${agente.id}-novo`,
    description: "",
    agentId: agente.id,
    directorId: agente.tier === 2 ? (agente.parentDirectorId ?? "estrutural") : agente.tier === 1 ? agente.id : "estrutural",
    front: agente.front,
    minNivelPermissao: agente.minNivelPermissao,
    triggers: [],
    requiredDeterministicTools: [...agente.deterministicToolIds],
    requiredExternalCapabilities: [...agente.requiredExternalCapabilities],
    requiresCrossModelAudit: agente.requiresCrossModelAudit,
    requiresHitl: acaoIrreversivel !== null,
    irreversibleAction: acaoIrreversivel,
    version: "1.0.0",
  };
}

function yamlLista(itens: readonly string[]): string {
  return `[${itens.map((item) => JSON.stringify(item)).join(", ")}]`;
}

/** Compõe o `SKILL.md` bruto (frontmatter YAML + corpo Markdown). */
export function montarSkillMarkdown(frontmatter: SkillPopFrontmatter, instructions: string): string {
  const linhas = [
    "---",
    `name: ${frontmatter.name}`,
    `description: ${JSON.stringify(frontmatter.description)}`,
    `agentId: ${frontmatter.agentId}`,
    `directorId: ${frontmatter.directorId}`,
    `front: ${frontmatter.front}`,
    `minNivelPermissao: ${frontmatter.minNivelPermissao}`,
    `triggers: ${yamlLista(frontmatter.triggers)}`,
    `requiredDeterministicTools: ${yamlLista(frontmatter.requiredDeterministicTools)}`,
    `requiredExternalCapabilities: ${yamlLista(frontmatter.requiredExternalCapabilities)}`,
    `requiresCrossModelAudit: ${frontmatter.requiresCrossModelAudit}`,
    `requiresHitl: ${frontmatter.requiresHitl}`,
    `irreversibleAction: ${frontmatter.irreversibleAction ?? "null"}`,
    `version: ${JSON.stringify(frontmatter.version)}`,
    "---",
    "",
    instructions.trim(),
    "",
  ];
  return linhas.join("\n");
}

export function validarSkillEstruturada(frontmatter: SkillPopFrontmatter, instructions: string): Record<string, string> {
  const erros: Record<string, string> = {};
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(frontmatter.name) || frontmatter.name.length < 2) {
    erros.name = "Nome do POP em slug (letras minúsculas, números e hífens).";
  }
  if (frontmatter.description.trim().length < 10) erros.description = "Descrição com pelo menos 10 caracteres.";
  if (instructions.trim().length < 20) erros.instructions = "Corpo Markdown com pelo menos 20 caracteres.";
  if (frontmatter.version.trim().length === 0) erros.version = "Informe a versão semântica (ex.: 1.1.0).";
  return erros;
}

export function validarSkillMarkdownBruto(markdown: string): string | null {
  const texto = markdown.trim();
  if (texto.length < 20) return "O SKILL.md precisa ter pelo menos 20 caracteres.";
  if (!texto.startsWith("---")) return "O SKILL.md precisa começar com o frontmatter YAML delimitado por ---.";
  const fim = texto.indexOf("\n---", 3);
  if (fim < 0) return "Frontmatter sem delimitador de fechamento (---).";
  return null;
}

/** Incrementa o patch da versão semântica (`1.2.3` → `1.2.4`). */
export function proximaVersaoSemantica(versao: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(versao.trim());
  if (!match) return versao;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export interface LinhaDiff {
  tipo: "igual" | "add" | "del";
  texto: string;
}

/**
 * Diff por linhas (LCS) entre duas versões de um `SKILL.md` — usado no
 * Histórico de Versões para destacar o que entrou/saiu em cada versão.
 */
export function diffLinhas(anterior: string, atual: string): LinhaDiff[] {
  const a = anterior.split("\n");
  const b = atual.split("\n");
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const resultado: LinhaDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      resultado.push({ tipo: "igual", texto: a[i]! });
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      resultado.push({ tipo: "del", texto: a[i]! });
      i += 1;
    } else {
      resultado.push({ tipo: "add", texto: b[j]! });
      j += 1;
    }
  }
  while (i < n) resultado.push({ tipo: "del", texto: a[i++]! });
  while (j < m) resultado.push({ tipo: "add", texto: b[j++]! });
  return resultado;
}
