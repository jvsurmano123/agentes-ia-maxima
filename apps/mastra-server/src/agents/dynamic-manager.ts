/**
 * `DynamicAgentManager` — coração do Máxima Agent Studio (CRUD em tempo real, ZERO restart).
 *
 * Equipes por tipo de Organização e Modelo Fazenda (ADR-0012). Cada catálogo é a soma de camadas:
 * - **Máxima** (Organização interna): canônico da equipe da Máxima (Max, Auditor, Arquiteto e as
 *   Diretorias de Operações e Expansão) ⊕ registros da própria Máxima;
 * - **Modelo Fazenda** (registros `escopo = modelo_fazenda` da Organização interna): canônico da
 *   equipe das fazendas (Max, Auditor, áreas da Fazenda e Ponte B2B) ⊕ registros do Modelo;
 * - **Fazenda** (Organização cliente): Modelo efetivo ⊕ registros da fazenda.
 *
 * Herança por campo: um ajuste grava só o que difere da camada de cima (campos da definição,
 * seções do treinamento e, se mudar, o status — `null` = herda). POP é sobrescrito inteiro (a
 * versão ativa mais próxima vence). Agentes criados numa camada são exclusivos dela; ocultar um
 * agente herdado grava um tombstone na camada (a de cima fica intacta) e pode ser desfeito.
 *
 * Os `subordinateIds` dos Diretores são recalculados a partir do `parentDirectorId` efetivo.
 * Para cada catálogo executável (Máxima e fazendas) o manager mantém o grafo Mastra em cache,
 * invalidado por escrita do Studio ou quando a impressão digital das camadas muda (escritas por
 * outros caminhos/réplicas; uma mudança no Modelo muda a impressão digital de todas as fazendas).
 *
 * Governança (ADR-0012): toda escrita registra o operador logado no Admin (`x-operator-id`),
 * que precisa ser da equipe Máxima com Nível 4 na camada. O ator automático Nível 4 só existe
 * fora de produção (desenvolvimento e testes).
 */
import type { Agent } from "@mastra/core/agent";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import {
  GovernanceError,
  isUuid,
  type AgenteDinamicoRecord,
  type AprovadorRef,
  type EscopoNivel,
  type GovernanceStore,
  type OrganizacaoRecord,
  type SkillDinamicaRecord,
  type StatusDinamico,
} from "@maxima/governance-db";
import {
  AgentDefinitionSchema,
  AgentTrainingConfigSchema,
  CAMPOS_AJUSTAVEIS,
  CANONICAL_AGENT_IDS,
  EffectiveAgentSchema,
  ImpactoModeloSchema,
  NIVEL_MINIMO_STUDIO,
  SECOES_TREINAMENTO,
  SkillCatalogEntrySchema,
  SkillPopFrontmatterSchema,
  SkillVersionRecordSchema,
  SkillVersionsResponseSchema,
  agenteNaEquipe,
  aplicarAjusteTreinamento,
  camposDoAjuste,
  diffDefinicao,
  diffTreinamento,
  ehOrigemDeAjuste,
  emptyTrainingConfig,
  equipeDe,
  frentesEditaveis,
  isCanonicalAgentId,
  isStructuralAgentId,
  modelFamilyOf,
  secoesDoAjuste,
  tipoDaEquipe,
  treinamentoLegadoVazio,
  type AcaoIrreversivelTipo,
  type AgentDefinition,
  type AgentTrainingConfig,
  type AgenteOculto,
  type AtorRef,
  type CamadaOrigem,
  type CampoAjustavel,
  type CloneAgentRequestSchema,
  type CreateAgentRequestSchema,
  type DeleteAgentResult,
  type DiretoriaAgente,
  type EffectiveAgent,
  type Equipe,
  type EscopoRegistro,
  type EstadoHeranca,
  type FazendaImpactada,
  type HerancaAgente,
  type ImpactoModelo,
  type ListaAgentesEfetivosResponse,
  type NivelPermissao,
  type OrganizacaoTipo,
  type PlaygroundPersona,
  type SecaoTreinamento,
  type SkillCatalogEntry,
  type SkillPopDocument,
  type SkillPopFrontmatter,
  type SkillVersionRecord,
  type SkillVersionsResponse,
  type UpdateAgentRequestSchema,
  type UpsertSkillRequestSchema,
  type VoltarAoPadraoRequestSchema,
} from "@maxima/shared-types";
import { parseSkillMarkdown, serializeSkillMarkdown, SkillParseError, validateSkillPopDocument, type ValidationIssue } from "@maxima/sop-engine";
import type { z } from "zod";
import { auditarDecisaoNivel } from "../admin/require-nivel.js";
import { DEFAULT_EXECUTOR_MODEL, type MaximaServerConfig } from "../config.js";
import { getAgentDefinition, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { defaultTrainingConfigFor } from "../hierarchy/default-training.js";
import { resolverDiretorias } from "../hierarchy/diretoria.js";
import { catalogoCanonicoDaEquipe } from "../hierarchy/equipes.js";
import { IDENTIDADES } from "../hierarchy/identidades.js";
import { requiresClientOrganization } from "../hierarchy/router.js";
import { funcaoDoPapel, roleForAgent, type ModelDescription, type ModelRole } from "../models/model-resolver.js";
import {
  createHierarchyAgents,
  selectActiveOrgSkills,
  type AgentFactoryDeps,
  type HierarchyAgents,
} from "./factory.js";

type CreateAgentInput = z.output<typeof CreateAgentRequestSchema>;
type UpdateAgentInput = z.output<typeof UpdateAgentRequestSchema>;
type CloneAgentInput = z.output<typeof CloneAgentRequestSchema>;
type UpsertSkillInput = z.output<typeof UpsertSkillRequestSchema>;
type VoltarAoPadraoInput = z.output<typeof VoltarAoPadraoRequestSchema>;

/** Erro de validação de POP com a lista de problemas (vira `400 ENTRADA_INVALIDA` com `issues`). */
export class SkillValidationError extends GovernanceError {
  readonly issues: ValidationIssue[];
  readonly warnings: ValidationIssue[];
  constructor(message: string, issues: ValidationIssue[], warnings: ValidationIssue[] = []) {
    super("ENTRADA_INVALIDA", message);
    this.name = "SkillValidationError";
    this.issues = issues;
    this.warnings = warnings;
  }
}

// ---------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------
/** Camada pedida pelo Studio: a própria Organização (padrão) ou o Modelo Fazenda (só na interna). */
export interface OpcoesCamada {
  escopo?: EscopoRegistro;
}

/** Escritas do Studio: além da camada, quem opera (cabeçalho `x-operator-id` do Admin). */
export interface OpcoesEscrita extends OpcoesCamada {
  /** `authUserId` do Supabase; `local` (Admin sem login) ou ausente só valem fora de produção. */
  operador?: string | null;
}

export interface EffectiveCatalog {
  organizationId: string;
  escopo: EscopoRegistro;
  equipe: Equipe;
  /** Tipo de Organização cuja equipe o catálogo descreve (o Modelo descreve a das fazendas). */
  tipoEquipe: OrganizacaoTipo;
  /** Impressão digital das camadas usadas na montagem. */
  fingerprint: string;
  /** Definições efetivas em ordem estável (Nível 0, Diretores, Especialistas canônicos, criados nas camadas). */
  definitions: MaximaAgentDefinition[];
  byId: ReadonlyMap<string, MaximaAgentDefinition>;
  training: ReadonlyMap<string, AgentTrainingConfig>;
  /** Modelo explícito por agente (override/customizado com `defaultModel` ≠ canônico). */
  explicitModels: ReadonlyMap<string, string>;
  /** Registros VIGENTES desta camada (ajustes e agentes criados nela). */
  records: ReadonlyMap<string, AgenteDinamicoRecord>;
  /** Camada onde cada agente nasceu (`padrao` = Git). */
  origem: ReadonlyMap<string, CamadaOrigem>;
  /** Definição e treinamento herdados da camada de cima — base dos ajustes desta camada. */
  herdado: {
    byId: ReadonlyMap<string, MaximaAgentDefinition>;
    training: ReadonlyMap<string, AgentTrainingConfig>;
  };
  /** Ids ocultos neste catálogo (nesta camada ou, na fazenda, no Modelo). */
  hidden: string[];
  ocultosDetalhe: AgenteOculto[];
  /** Versão vigente (`ativo`) de cada POP nas camadas (a mais próxima vence) — sobrepõe o Git. */
  orgSkills: SkillPopDocument[];
  /** Visões `EffectiveAgent` prontas para a API. */
  views: EffectiveAgent[];
}

export interface OrgAgentGraph extends HierarchyAgents {
  catalog: EffectiveCatalog;
}

export interface DynamicAgentManagerDeps {
  store: GovernanceStore;
  factoryDeps: AgentFactoryDeps;
  config: MaximaServerConfig;
  canonicalSkills: readonly SkillPopDocument[];
  /** Organizações conhecidas pelo runtime (para achar a Organização interna na resolução do ator). */
  listOrganizationIds: () => string[];
  /** Liga cada agente construído ao Mastra (logger/observabilidade). */
  attach?: (agent: Agent) => void;
}

/** Operador do Studio: usuário da equipe Máxima ou o modo de desenvolvimento (sem login). */
export type OperadorStudio =
  | { tipo: "dev" }
  | { tipo: "equipe"; ref: AprovadorRef; nome: string; nivelInterno: NivelPermissao | 0 };

/** Resultado de "Promover para o Modelo". */
export interface PromocaoResultado {
  agentes: string[];
  pops: string[];
  agente: EffectiveAgent;
}

/** Um ajuste avaliado pela normalização (script `normalizar-overrides`). */
export interface NormalizacaoAjuste {
  organizationId: string;
  organizacao: string;
  escopo: EscopoRegistro;
  agentId: string;
  /** O que continua como ajuste: difere da camada de cima. */
  mantidos: { campos: string[]; secoes: string[]; status: StatusDinamico | null };
  /** Chaves gravadas que saem do registro (iguais ao herdado, fora do ajuste ou pedidas em `voltar`). */
  descartados: { campos: string[]; secoes: string[]; status: boolean };
  /** Não sobra nada: o registro é apagado e o agente volta a herdar tudo. */
  apagar: boolean;
  /** Já estava normalizado. */
  inalterado: boolean;
  /** Por que não foi gravado (ex.: status `ativo` sem aprovador conhecido). */
  pendencia?: string;
}

/** Opções da normalização de ajustes. */
export interface OpcoesNormalizacao {
  /** Sem `aplicar`, só calcula (prévia). */
  aplicar: boolean;
  /** Só esta Organização. */
  organizationId?: string;
  /** Partes a descartar além das iguais ao herdado, por agente: campo, seção do treinamento ou `status`. */
  voltar?: ReadonlyMap<string, readonly string[]>;
}

// ---------------------------------------------------------------------------
// Helpers puros
// ---------------------------------------------------------------------------
const AGENT_DEF_KEYS = Object.keys(AgentDefinitionSchema.shape) as Array<keyof AgentDefinition>;
const OPERADOR_LOCAL = "local";

/** Recorta somente os campos de `AgentDefinition` (sem metadados de runtime). */
export function toAgentDefinition(def: AgentDefinition): AgentDefinition {
  return AgentDefinitionSchema.parse(Object.fromEntries(AGENT_DEF_KEYS.filter((k) => k in def).map((k) => [k, def[k]])));
}

/**
 * Valor de `defaultModel` que significa "Padrão da plataforma": o modelo canônico do agente
 * (ou o do executor, para agentes criados no Studio). Com ele, a Função de IA decide o modelo.
 */
export function modeloPadraoDoAgente(id: string): string {
  return getAgentDefinition(id)?.defaultModel ?? DEFAULT_EXECUTOR_MODEL;
}

/** Modelo explícito: `defaultModel` diferente do "Padrão da plataforma" do agente. */
export function explicitModelOf(def: Pick<AgentDefinition, "id" | "defaultModel">): string | null {
  return def.defaultModel && def.defaultModel !== modeloPadraoDoAgente(def.id) ? def.defaultModel : null;
}

function normalizeKeyword(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

function iguais(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

const ID_PREFIXES = /^(fazenda|max|ponte|dir)-/;

function skillDocFromRecord(r: SkillDinamicaRecord): SkillPopDocument {
  return { frontmatter: r.frontmatter, instructions: r.instructions, references: r.referencesJson ?? {}, source: "organization_override" };
}

/** Nome da camada de um escopo de registros. */
function camadaDoEscopo(escopo: EscopoRegistro): CamadaOrigem {
  return escopo === "modelo_fazenda" ? "modelo_fazenda" : "organizacao";
}

/** Campos que um ajuste pode mudar neste agente (Nível 0: sem frente/posição; Diretor: sem Diretor pai). */
function camposAplicaveis(def: Pick<AgentDefinition, "id" | "tier">): CampoAjustavel[] {
  return CAMPOS_AJUSTAVEIS.filter((campo) => {
    if (campo === "front") return def.tier !== 0 && !isStructuralAgentId(def.id);
    if (campo === "parentDirectorId") return def.tier === 2;
    return true;
  });
}

/** Salvaguardas imutáveis de um agente canônico (ADR-0017): piso de nível, cross-model e Ações Irreversíveis. */
interface SalvaguardasCanonicas {
  minNivelPermissao: NivelPermissao;
  requiresCrossModelAudit: boolean;
  irreversibleActions: AcaoIrreversivelTipo[];
  popNames: string[];
}

function salvaguardasCanonicasDoAgente(agentId: string, canonicalSkills: readonly SkillPopDocument[]): SalvaguardasCanonicas | null {
  const canonical = getAgentDefinition(agentId);
  if (!canonical) return null;
  const pops = canonicalSkills.filter((s) => s.frontmatter.agentId === agentId || canonical.skillIds.includes(s.frontmatter.name));
  const acoesPop = pops.map((p) => p.frontmatter.irreversibleAction).filter((a): a is AcaoIrreversivelTipo => a !== null);
  return {
    minNivelPermissao: Math.max(canonical.minNivelPermissao, ...pops.map((p) => p.frontmatter.minNivelPermissao)) as NivelPermissao,
    requiresCrossModelAudit: canonical.requiresCrossModelAudit || pops.some((p) => p.frontmatter.requiresCrossModelAudit === true),
    irreversibleActions: [...new Set([...canonical.irreversibleActions, ...acoesPop])],
    popNames: pops.map((p) => p.frontmatter.name),
  };
}

/** Aplica um ajuste (campos presentes + status quando ajustado) sobre a definição herdada. */
function aplicarAjusteDefinicao(
  base: MaximaAgentDefinition,
  rec: AgenteDinamicoRecord,
  salvaguardas: SalvaguardasCanonicas | null,
): MaximaAgentDefinition {
  const ajuste = rec.definition as Record<string, unknown>;
  const out: MaximaAgentDefinition = { ...base, subordinateIds: [] };
  for (const campo of camposAplicaveis(base)) {
    const valor = ajuste[campo];
    if (valor !== undefined) (out as unknown as Record<string, unknown>)[campo] = valor;
  }
  if (isStructuralAgentId(base.id)) out.status = "ativo";
  else if (rec.status !== null) out.status = rec.status;
  // Salvaguardas canônicas (ADR-0017): nem um ajuste legado gravado abaixo do piso reduz a trava.
  if (salvaguardas) {
    out.minNivelPermissao = Math.max(salvaguardas.minNivelPermissao, out.minNivelPermissao) as NivelPermissao;
    out.requiresCrossModelAudit = salvaguardas.requiresCrossModelAudit || out.requiresCrossModelAudit === true;
    out.irreversibleActions = [...new Set([...salvaguardas.irreversibleActions, ...out.irreversibleActions])];
  }
  // Ações Irreversíveis vêm do código/POP: um ajuste nunca remove a trava HITL.
  out.hasIrreversibleActions = out.irreversibleActions.length > 0 || out.hasIrreversibleActions;
  return out;
}

/** Definição completa de um agente criado numa camada (custom/arquiteto). */
function definicaoNascida(rec: AgenteDinamicoRecord): MaximaAgentDefinition {
  const d = rec.definition;
  const tier = d.tier ?? rec.tier;
  return {
    id: rec.agentId,
    nome: d.nome ?? rec.nome,
    tier,
    front: d.front ?? rec.front,
    parentDirectorId: tier === 1 ? null : (d.parentDirectorId ?? rec.parentDirectorId),
    subordinateIds: [],
    descricao: d.descricao ?? rec.nome,
    minNivelPermissao: d.minNivelPermissao ?? 0,
    defaultModel: d.defaultModel ?? DEFAULT_EXECUTOR_MODEL,
    ...(d.auditorModel ? { auditorModel: d.auditorModel } : {}),
    deterministicToolIds: d.deterministicToolIds ?? [],
    requiredExternalCapabilities: d.requiredExternalCapabilities ?? [],
    skillIds: d.skillIds ?? [],
    requiresCrossModelAudit: d.requiresCrossModelAudit ?? false,
    hasIrreversibleActions: d.hasIrreversibleActions ?? false,
    status: rec.status ?? "sandbox",
    irreversibleActions: [],
    requiresDualApproval: false,
    routingKeywords: [],
  };
}

/** Treinamento completo gravado num agente criado na camada. */
function treinoCompleto(rec: AgenteDinamicoRecord): AgentTrainingConfig {
  const parsed = AgentTrainingConfigSchema.safeParse(rec.trainingConfig ?? {});
  return parsed.success ? parsed.data : emptyTrainingConfig();
}

/** Seções efetivamente ajustadas (o treinamento legado "todo vazio" não conta). */
function secoesAjustadas(cfg: Partial<AgentTrainingConfig> | null | undefined): SecaoTreinamento[] {
  return treinamentoLegadoVazio(cfg) ? [] : secoesDoAjuste(cfg);
}

/** Registros de uma camada (Organização + escopo). */
interface CamadaLida {
  organizationId: string;
  escopo: EscopoRegistro;
  registros: AgenteDinamicoRecord[];
  ocultos: string[];
  skills: SkillDinamicaRecord[];
}

function fingerprintOf(equipe: Equipe, camadas: readonly CamadaLida[]): string {
  return JSON.stringify([
    equipe,
    ...camadas.map((c) => [
      c.organizationId,
      c.escopo,
      c.registros.map((r) => [r.id, r.agentId, r.status, r.atualizadoEm, r.deletedAt]).sort(),
      [...c.ocultos].sort(),
      c.skills.map((s) => [s.id, s.status, s.versao, s.deletedAt]).sort(),
    ]),
  ]);
}

/** Partes de um agente alteradas entre duas versões efetivas (prévia de impacto e "aplicar em todas"). */
interface PartesAlteradas {
  campos: CampoAjustavel[];
  secoes: SecaoTreinamento[];
  status: boolean;
}

function partesAlteradas(
  antes: MaximaAgentDefinition,
  treinoAntes: AgentTrainingConfig,
  depois: AgentDefinition,
  treinoDepois: AgentTrainingConfig,
): PartesAlteradas {
  return {
    campos: camposAplicaveis(antes).filter((c) => !iguais(antes[c], depois[c])),
    secoes: SECOES_TREINAMENTO.filter((s) => !iguais(treinoAntes[s], treinoDepois[s])),
    status: !isStructuralAgentId(antes.id) && antes.status !== depois.status,
  };
}

const chave = (organizationId: string, escopo: EscopoRegistro) => `${organizationId}:${escopo}`;

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------
interface CacheEntry {
  catalog: EffectiveCatalog;
  graph: OrgAgentGraph | null;
}

/** Revalida a Organização dona do Modelo a cada minuto (Organizações são criadas raramente). */
const TTL_DONO_MODELO_MS = 60_000;
/** Operador do Admin resolvido (usuário, Organização e Nível) vale por 30 s. */
const TTL_OPERADOR_MS = 30_000;

export class DynamicAgentManager {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly toolIds: ReadonlySet<string>;
  /** `tipo` é imutável: cache por processo. */
  private readonly tipos = new Map<string, OrganizacaoTipo>();
  private donoModelo: { id: string; em: number } | null = null;
  private readonly operadores = new Map<string, { operador: OperadorStudio; em: number }>();

  constructor(private readonly deps: DynamicAgentManagerDeps) {
    this.toolIds = new Set(Object.keys(deps.factoryDeps.deterministicTools ?? ALL_DETERMINISTIC_TOOLS));
  }

  // -------------------------------------------------------------------------
  // Cache
  // -------------------------------------------------------------------------
  /** Invalida o cache da Organização (todas as camadas) ou de todas. Próxima requisição reconstrói. */
  invalidate(organizationId?: string): void {
    if (!organizationId) {
      this.cache.clear();
      this.donoModelo = null;
      this.operadores.clear();
      return;
    }
    for (const key of [...this.cache.keys()]) if (key.startsWith(`${organizationId}:`)) this.cache.delete(key);
  }

  /** Organizações com grafo construído em cache (diagnóstico). */
  cachedOrganizations(): string[] {
    return [...new Set([...this.cache.entries()].filter(([, e]) => e.graph !== null).map(([, e]) => e.catalog.organizationId))];
  }

  private async organizacao(organizationId: string): Promise<OrganizacaoRecord> {
    const org = await this.deps.store.getOrganizacao(organizationId);
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    this.tipos.set(org.id, org.tipo);
    return org;
  }

  private async tipoDe(organizationId: string): Promise<OrganizacaoTipo> {
    return this.tipos.get(organizationId) ?? (await this.organizacao(organizationId)).tipo;
  }

  /**
   * Organização interna dona do Modelo Fazenda: a interna mais antiga (ativa primeiro). Produção
   * tem uma só; bancos de teste podem ter várias.
   */
  async donoDoModelo(): Promise<string | null> {
    const agora = Date.now();
    if (this.donoModelo && agora - this.donoModelo.em < TTL_DONO_MODELO_MS) return this.donoModelo.id;
    const internas = (await this.deps.store.listAllOrganizacoes())
      .filter((o) => o.tipo === "interna")
      .sort((a, b) => Number(b.ativa) - Number(a.ativa) || a.criadoEm.localeCompare(b.criadoEm) || a.id.localeCompare(b.id));
    for (const o of internas) this.tipos.set(o.id, o.tipo);
    const id = internas[0]?.id ?? null;
    this.donoModelo = id ? { id, em: agora } : null;
    return id;
  }

  private async assertDonoDoModelo(organizationId: string, tipo: OrganizacaoTipo): Promise<void> {
    if (tipo !== "interna") {
      throw new GovernanceError("ENTRADA_INVALIDA", "O Modelo Fazenda pertence à Organização interna da Máxima.");
    }
    if ((await this.donoDoModelo()) !== organizationId) {
      throw new GovernanceError("ENTRADA_INVALIDA", "O Modelo Fazenda é mantido na Organização interna principal da Máxima.");
    }
  }

  /** Fazendas (Organizações cliente). `ativas` = só as ativas (prévia de impacto). */
  private async fazendas(ativas = false): Promise<OrganizacaoRecord[]> {
    const orgs = (await this.deps.store.listAllOrganizacoes()).filter((o) => o.tipo === "cliente" && (!ativas || o.ativa));
    for (const o of orgs) this.tipos.set(o.id, o.tipo);
    return orgs.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }

  private async lerCamada(organizationId: string, escopo: EscopoRegistro): Promise<CamadaLida> {
    const [efetivos, skills] = await Promise.all([
      this.deps.store.listAgentesEfetivos(organizationId, { escopo }),
      this.deps.store.listSkillsDinamicas(organizationId, { escopo }),
    ]);
    return { organizationId, escopo, registros: efetivos.registros, ocultos: efetivos.ocultos, skills };
  }

  /** Catálogo EFETIVO de uma camada (padrão: o da própria Organização). */
  async getCatalog(organizationId: string, opts: OpcoesCamada = {}): Promise<EffectiveCatalog> {
    const escopo = opts.escopo ?? "organizacao";
    const tipo = await this.tipoDe(organizationId);
    if (escopo === "modelo_fazenda") await this.assertDonoDoModelo(organizationId, tipo);
    const equipe = equipeDe(tipo, escopo);
    const dono = equipe === "fazenda" ? await this.donoDoModelo() : null;
    const camadas = await Promise.all([
      ...(dono ? [this.lerCamada(dono, "modelo_fazenda")] : []),
      this.lerCamada(organizationId, escopo),
    ]);
    const fingerprint = fingerprintOf(equipe, camadas);
    const key = chave(organizationId, escopo);
    const cached = this.cache.get(key);
    if (cached && cached.catalog.fingerprint === fingerprint) return cached.catalog;
    const catalog = this.buildCatalog(organizationId, escopo, equipe, fingerprint, camadas);
    this.cache.set(key, { catalog, graph: null });
    return catalog;
  }

  /** Grafo Mastra EFETIVO de um catálogo executável (Máxima ou fazenda), em cache. */
  async getGraph(organizationId: string, existingCatalog?: EffectiveCatalog): Promise<OrgAgentGraph> {
    const catalog = existingCatalog ?? (await this.getCatalog(organizationId));
    const key = chave(catalog.organizationId, catalog.escopo);
    const entry = this.cache.get(key);
    if (entry?.graph && entry.catalog.fingerprint === catalog.fingerprint) return entry.graph;
    const agents = createHierarchyAgents(this.deps.factoryDeps, {
      definitions: catalog.definitions,
      training: catalog.training,
      explicitModels: catalog.explicitModels,
      orgSkills: catalog.orgSkills,
    });
    if (this.deps.attach) for (const agent of Object.values(agents.all)) this.deps.attach(agent);
    const graph: OrgAgentGraph = { ...agents, catalog };
    this.cache.set(key, { catalog, graph });
    return graph;
  }

  async getDefinition(organizationId: string, agentId: string): Promise<MaximaAgentDefinition | undefined> {
    return (await this.getCatalog(organizationId)).byId.get(agentId);
  }

  async getAgent(organizationId: string, agentId: string): Promise<Agent> {
    const graph = await this.getGraph(organizationId);
    const agent = graph.all[agentId];
    if (!agent) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta Organização.`);
    return agent;
  }

  /** Modelo efetivo (honra o modelo explícito do agente) — usado no Raio-X e na prova de independência. */
  describeModel(def: MaximaAgentDefinition): ModelDescription {
    const explicit = explicitModelOf(def);
    return this.deps.factoryDeps.modelResolver.describe({
      role: roleForAgent(def),
      agent: def,
      ...(explicit ? { modelId: explicit } : {}),
    });
  }

  // -------------------------------------------------------------------------
  // Montagem do catálogo em camadas
  // -------------------------------------------------------------------------
  private buildCatalog(
    organizationId: string,
    escopo: EscopoRegistro,
    equipe: Equipe,
    fingerprint: string,
    camadas: readonly CamadaLida[],
  ): EffectiveCatalog {
    const tipoEquipe = tipoDaEquipe(equipe);
    const nomeAtual = camadaDoEscopo(escopo);
    const defs = new Map<string, MaximaAgentDefinition>();
    const treinos = new Map<string, AgentTrainingConfig>();
    const origem = new Map<string, CamadaOrigem>();
    const nomes = new Map<string, string>();
    for (const base of catalogoCanonicoDaEquipe(tipoEquipe)) {
      defs.set(base.id, base);
      treinos.set(base.id, defaultTrainingConfigFor(base, tipoEquipe));
      origem.set(base.id, "padrao");
      nomes.set(base.id, base.nome);
    }

    const ocultoEm = new Map<string, EscopoRegistro>();
    const ajustadoNoModelo = new Set<string>();
    // Última mudança que vale no agente efetivo, em qualquer camada (Modelo ou esta Organização).
    const ultimaMudanca = new Map<string, string>();
    const marcarMudanca = (rec: AgenteDinamicoRecord) => {
      const atual = ultimaMudanca.get(rec.agentId);
      if (!atual || rec.atualizadoEm > atual) ultimaMudanca.set(rec.agentId, rec.atualizadoEm);
    };
    let herdadoDefs = new Map(defs);
    let herdadoTreinos = new Map(treinos);
    camadas.forEach((camada, indice) => {
      const atual = indice === camadas.length - 1;
      if (atual) {
        herdadoDefs = new Map(defs);
        herdadoTreinos = new Map(treinos);
      }
      const nomeCamada = camadaDoEscopo(camada.escopo);
      const registros = [...camada.registros].sort(
        (a, b) => a.criadoEm.localeCompare(b.criadoEm) || a.agentId.localeCompare(b.agentId),
      );
      for (const rec of registros) {
        if (ehOrigemDeAjuste(rec.origin)) {
          const base = defs.get(rec.agentId);
          // Ajuste de agente fora da equipe (ou removido na camada de cima): ignorado.
          if (!base) continue;
          defs.set(rec.agentId, aplicarAjusteDefinicao(base, rec, salvaguardasCanonicasDoAgente(rec.agentId, this.deps.canonicalSkills)));
          treinos.set(rec.agentId, aplicarAjusteTreinamento(treinos.get(rec.agentId) ?? emptyTrainingConfig(), rec.trainingConfig));
          nomes.set(rec.agentId, defs.get(rec.agentId)!.nome);
          if (!atual && camada.escopo === "modelo_fazenda") ajustadoNoModelo.add(rec.agentId);
          marcarMudanca(rec);
          continue;
        }
        const def = definicaoNascida(rec);
        // Agente de outra equipe (registro anterior à separação): fora deste catálogo.
        if (!agenteNaEquipe(def, tipoEquipe)) continue;
        if (origem.get(rec.agentId) === "padrao") continue;
        defs.set(rec.agentId, def);
        treinos.set(rec.agentId, treinoCompleto(rec));
        origem.set(rec.agentId, nomeCamada);
        nomes.set(rec.agentId, def.nome);
        ultimaMudanca.delete(rec.agentId);
        marcarMudanca(rec);
      }
      for (const id of camada.ocultos) {
        if (isStructuralAgentId(id) || !defs.has(id)) continue;
        defs.delete(id);
        treinos.delete(id);
        ocultoEm.set(id, camada.escopo);
      }
    });

    // POPs: a versão ativa da camada mais próxima vence (Git < Modelo < Organização).
    const orgSkillsPorNome = new Map<string, SkillPopDocument>();
    for (const camada of camadas) {
      for (const r of selectActiveOrgSkills(camada.skills)) orgSkillsPorNome.set(r.skillName, skillDocFromRecord(r));
    }
    const orgSkills = [...orgSkillsPorNome.values()];
    const popsPorNome = new Map<string, SkillPopDocument>(this.deps.canonicalSkills.map((s) => [s.frontmatter.name, s]));
    for (const [nome, doc] of orgSkillsPorNome) popsPorNome.set(nome, doc);
    const pops = [...popsPorNome.values()];
    const skillsOf = (def: Pick<AgentDefinition, "id" | "skillIds">): SkillPopFrontmatter[] =>
      pops.filter((s) => s.frontmatter.agentId === def.id || def.skillIds.includes(s.frontmatter.name)).map((s) => s.frontmatter);

    const definitions: MaximaAgentDefinition[] = [];
    for (const [id, d] of defs) {
      const treino = treinos.get(id) ?? emptyTrainingConfig();
      const extras = stringArray(treino.customParameters?.routingKeywords);
      if (origem.get(id) === "padrao") {
        const canonical = getAgentDefinition(id);
        definitions.push({
          ...d,
          subordinateIds: [],
          routingKeywords: [...new Set([...(canonical?.routingKeywords ?? d.routingKeywords), ...extras])],
        });
        continue;
      }
      definitions.push(this.derivarDosPops(d, treino, skillsOf));
    }

    // Hierarquia recalculada a partir do `parentDirectorId` efetivo.
    for (const d of definitions) {
      if (d.tier === 1) d.subordinateIds = definitions.filter((s) => s.tier === 2 && s.parentDirectorId === d.id).map((s) => s.id);
    }
    const temArquiteto = definitions.some((d) => d.id === CANONICAL_AGENT_IDS.ARQUITETO_AGENTES);
    const orq = definitions.find((d) => d.id === CANONICAL_AGENT_IDS.ORQUESTRADOR);
    if (orq) {
      orq.subordinateIds = [
        ...definitions.filter((d) => d.tier === 1).map((d) => d.id),
        ...(temArquiteto ? [CANONICAL_AGENT_IDS.ARQUITETO_AGENTES] : []),
      ];
    }

    const byId = new Map(definitions.map((d) => [d.id, d]));
    const explicitModels = new Map<string, string>();
    for (const d of definitions) {
      const m = explicitModelOf(d);
      if (m) explicitModels.set(d.id, m);
    }

    const camadaAtual = camadas[camadas.length - 1];
    const records = new Map<string, AgenteDinamicoRecord>();
    for (const r of camadaAtual?.registros ?? []) records.set(r.agentId, r);

    const diretorias = resolverDiretorias(definitions, IDENTIDADES);
    const views = definitions.map((d) => {
      const rec = records.get(d.id);
      const ajuste = rec && ehOrigemDeAjuste(rec.origin) ? rec : undefined;
      const origemAgente = origem.get(d.id) ?? "padrao";
      const estado: EstadoHeranca = origemAgente === nomeAtual ? "exclusivo" : ajuste ? "ajustado" : "padrao";
      const aplicaveis = camposAplicaveis(d);
      const heranca: HerancaAgente = {
        origem: origemAgente,
        estado,
        camposAjustados: ajuste ? camposDoAjuste(ajuste.definition).filter((c) => aplicaveis.includes(c)) : [],
        secoesAjustadas: ajuste ? secoesAjustadas(ajuste.trainingConfig) : [],
        statusAjustado: ajuste ? ajuste.status !== null && !isStructuralAgentId(d.id) : false,
        ajustadoNoModelo: ajustadoNoModelo.has(d.id),
      };
      return this.toView(
        d,
        rec,
        treinos.get(d.id) ?? emptyTrainingConfig(),
        diretorias.get(d.id) ?? "Outros",
        heranca,
        ultimaMudanca.get(d.id) ?? null,
      );
    });

    const ocultosDetalhe: AgenteOculto[] = [...ocultoEm].map(([agentId, onde]) => ({
      agentId,
      nome: nomes.get(agentId) ?? agentId,
      ocultoEm: onde,
      podeRestaurar: onde === escopo,
    }));

    return {
      organizationId,
      escopo,
      equipe,
      tipoEquipe,
      fingerprint,
      definitions,
      byId,
      training: treinos,
      explicitModels,
      records,
      origem,
      herdado: { byId: herdadoDefs, training: herdadoTreinos },
      hidden: [...ocultoEm.keys()],
      ocultosDetalhe,
      orgSkills,
      views,
    };
  }

  /** Recusa (HTTP 422) tentativa de desligar/remover salvaguarda canônica ou baixar o piso de nível (ADR-0017). */
  private assertCanonicalSafeguards(agentId: string, patch: Partial<AgentDefinition>, rawIrreversibleActions?: unknown): void {
    const guard = salvaguardasCanonicasDoAgente(agentId, this.deps.canonicalSkills);
    if (!guard) return;
    const pops = guard.popNames.length ? guard.popNames.map((n) => `'${n}'`).join(", ") : "canônico";
    const origem = `POP ${pops} + catálogo canônico (AGENT_CATALOG, agente '${agentId}')`;
    const recusar = (motivo: string): never => {
      throw new GovernanceError("SALVAGUARDA_CANONICA_PROTEGIDA", `Salvaguarda canônica: ${motivo} (origem: ${origem}).`);
    };
    if (patch.requiresCrossModelAudit === false && guard.requiresCrossModelAudit) {
      recusar(`'requiresCrossModelAudit' do agente '${agentId}' é obrigatória e não pode ser desligada por ajuste`);
    }
    if (patch.hasIrreversibleActions === false && guard.irreversibleActions.length > 0) {
      recusar(`'hasIrreversibleActions' de '${agentId}' não pode ser desligada; Ações Irreversíveis: ${guard.irreversibleActions.join(", ")}`);
    }
    if (rawIrreversibleActions !== undefined) {
      const lista = Array.isArray(rawIrreversibleActions) ? rawIrreversibleActions.filter((v): v is string => typeof v === "string") : [];
      const removidas = guard.irreversibleActions.filter((a) => !lista.includes(a));
      if (!Array.isArray(rawIrreversibleActions) || removidas.length > 0) {
        recusar(`remover Ações Irreversíveis herdadas (${removidas.join(", ") || guard.irreversibleActions.join(", ")}) de '${agentId}' não é permitido`);
      }
    }
    if (patch.minNivelPermissao !== undefined && patch.minNivelPermissao < guard.minNivelPermissao) {
      recusar(`'minNivelPermissao' de '${agentId}' não pode ficar abaixo do piso canônico ${guard.minNivelPermissao} (recebido: ${patch.minNivelPermissao})`);
    }
  }

  /** Recusa (HTTP 422) POP que tente reduzir salvaguardas do baseline canônico do Git (ADR-0017). */
  private assertCanonicalPopSafeguards(name: string, fm: SkillPopFrontmatter): void {
    const c = this.canonicalSkill(name)?.frontmatter;
    if (!c) return;
    const motivo =
      c.requiresCrossModelAudit && !fm.requiresCrossModelAudit ? "'requiresCrossModelAudit' não pode ser desligada"
      : c.requiresHitl && !fm.requiresHitl ? "'requiresHitl' não pode ser desligada"
      : c.irreversibleAction !== null && fm.irreversibleAction !== c.irreversibleAction ? `'irreversibleAction' canônica '${c.irreversibleAction}' não pode ser removida ou trocada (recebido: ${fm.irreversibleAction ?? "null"})`
      : fm.minNivelPermissao < c.minNivelPermissao ? `'minNivelPermissao' não pode ficar abaixo do piso canônico ${c.minNivelPermissao} (recebido: ${fm.minNivelPermissao})`
      : null;
    if (motivo) throw new GovernanceError("SALVAGUARDA_CANONICA_PROTEGIDA", `Salvaguarda canônica do POP '${name}': ${motivo} (origem: POP canônico no Git).`);
  }

  /** Agente criado numa camada: Ações Irreversíveis e palavras-chave vêm dos POPs e do treinamento. */
  private derivarDosPops(
    def: MaximaAgentDefinition,
    training: AgentTrainingConfig,
    skillsOf: (def: Pick<AgentDefinition, "id" | "skillIds">) => SkillPopFrontmatter[],
  ): MaximaAgentDefinition {
    const skills = skillsOf(def);
    const guard = salvaguardasCanonicasDoAgente(def.id, this.deps.canonicalSkills);
    // POP canônico referenciado via skillIds é piso imutável, mesmo com override relaxado no store.
    const popsCanon = this.deps.canonicalSkills.filter((s) => s.frontmatter.agentId === def.id || def.skillIds.includes(s.frontmatter.name)).map((s) => s.frontmatter);
    const acoes = (lista: readonly SkillPopFrontmatter[]) => lista.map((s) => s.irreversibleAction).filter((a): a is AcaoIrreversivelTipo => a !== null);
    const irreversibleActions = [...new Set([...def.irreversibleActions, ...(guard?.irreversibleActions ?? []), ...acoes(popsCanon), ...acoes(skills)])];
    const minNivelPermissao = Math.max(def.minNivelPermissao, guard?.minNivelPermissao ?? 0, ...popsCanon.map((s) => s.minNivelPermissao)) as NivelPermissao;
    const requiresCrossModelAudit = def.requiresCrossModelAudit || guard?.requiresCrossModelAudit === true || popsCanon.some((s) => s.requiresCrossModelAudit);
    const keywords = [
      normalizeKeyword(def.nome),
      normalizeKeyword(def.id.replace(ID_PREFIXES, "").replace(/-/g, " ")),
      ...skills.flatMap((s) => s.triggers),
      ...stringArray(training.customParameters?.routingKeywords),
    ].filter((k) => k.length >= 3);
    return {
      ...def,
      subordinateIds: [],
      minNivelPermissao,
      requiresCrossModelAudit,
      hasIrreversibleActions: def.hasIrreversibleActions || irreversibleActions.length > 0,
      irreversibleActions,
      requiresDualApproval: irreversibleActions.includes("confirmacao_pedido_b2b"),
      routingKeywords: [...new Set(keywords)],
    };
  }

  private toView(
    def: MaximaAgentDefinition,
    rec: AgenteDinamicoRecord | undefined,
    training: AgentTrainingConfig,
    diretoria: DiretoriaAgente,
    heranca: HerancaAgente,
    /** Última mudança em qualquer camada; `null` = só o template do Git. */
    atualizadoEm: string | null,
  ): EffectiveAgent {
    const isStructural = isStructuralAgentId(def.id);
    return EffectiveAgentSchema.parse({
      ...toAgentDefinition(def),
      subordinateIds: [...def.subordinateIds],
      trainingConfig: training,
      source: rec ? rec.origin : "canonical",
      isStructural,
      deletable: !isStructural && !(def.tier === 1 && def.subordinateIds.length > 0),
      irreversibleActions: [...def.irreversibleActions],
      dynamicRecordId: rec?.id ?? null,
      atualizadoEm,
      diretoria,
      heranca,
      modeloPadrao: modeloPadraoDoAgente(def.id),
      funcaoIa: funcaoDoPapel(roleForAgent(def)),
    });
  }

  // -------------------------------------------------------------------------
  // Operador, ator e aprovador
  // -------------------------------------------------------------------------
  /**
   * Quem opera o Studio (ADR-0012): o usuário da equipe Máxima vinculado ao login do Admin.
   * Sem login (`local`/ausente) só fora de produção — aí vale o ator automático de desenvolvimento.
   */
  async resolverOperador(operador: string | null | undefined): Promise<OperadorStudio> {
    const valor = operador?.trim() ?? "";
    // Sem login do Supabase (`local`, ausente ou identificador de teste): só fora de produção.
    if (!valor || valor === OPERADOR_LOCAL || !isUuid(valor)) {
      if (this.deps.config.env === "production") {
        throw new GovernanceError("NAO_AUTORIZADO", "Operador não identificado: entre no Admin com o seu login da equipe Máxima.");
      }
      return { tipo: "dev" };
    }
    const emCache = this.operadores.get(valor);
    if (emCache && Date.now() - emCache.em < TTL_OPERADOR_MS) return emCache.operador;
    const resolvido = await this.resolverOperadorDaEquipe(valor);
    this.operadores.set(valor, { operador: resolvido, em: Date.now() });
    return resolvido;
  }

  private async resolverOperadorDaEquipe(valor: string): Promise<OperadorStudio> {
    const usuario = await this.deps.store.findUsuarioByAuthUserId(valor);
    if (!usuario || !usuario.ativo) {
      throw new GovernanceError("NAO_AUTORIZADO", "Seu login não está vinculado a um usuário ativo da equipe Máxima.");
    }
    const org = await this.deps.store.getOrganizacao(usuario.organizationId);
    if (!org || org.tipo !== "interna" || !org.ativa) {
      throw new GovernanceError("NAO_AUTORIZADO", "O Admin é exclusivo da equipe Máxima.");
    }
    const ref = { userId: usuario.id, organizationId: org.id };
    const nivelInterno = (await this.deps.store.resolverNivelEfetivo(ref, org.id)) ?? 0;
    return { tipo: "equipe", ref, nome: usuario.nome, nivelInterno };
  }

  /** Nível do operador na Organização da camada: próprio (Máxima), Carteira, ou Nível 4 interno irrestrito. */
  async nivelDoOperador(operador: Extract<OperadorStudio, { tipo: "equipe" }>, organizationId: string, escopo?: EscopoNivel): Promise<number> {
    if (organizationId === operador.ref.organizationId)
      return escopo ? ((await this.deps.store.resolverNivelEfetivo(operador.ref, organizationId, escopo)) ?? 0) : operador.nivelInterno;
    const carteira = (await this.deps.store.resolverNivelEfetivo(operador.ref, organizationId, escopo)) ?? 0;
    return Math.max(carteira, operador.nivelInterno === 4 ? 4 : 0);
  }

  /**
   * Autoriza uma escrita do Studio numa camada. `statusGravado` = status que o registro grava
   * (`ativo` exige Aprovação Humana Nível 4 efetiva na Organização; `null` = herda).
   */
  private async autorizarEscrita(
    camada: { organizationId: string; escopo: EscopoRegistro; equipe: Equipe },
    opts: OpcoesEscrita,
    explicit: AtorRef | undefined,
    statusGravado: StatusDinamico | null,
    acao = "Editar agentes e POPs",
  ): Promise<{ aprovador: AprovadorRef | undefined; atorUserId: string | null }> {
    const operador = await this.resolverOperador(opts.operador);
    if (operador.tipo === "dev") return this.atorFor(camada.organizationId, explicit, statusGravado ?? "inativo");
    const nivel = await this.nivelDoOperador(operador, camada.organizationId);
    const auditar = (nivelEfetivo: number, permitido: boolean, acaoAuditada: string) =>
      auditarDecisaoNivel(this.deps.store, operador, {
        organizationId: camada.organizationId,
        nivelExigido: 4,
        nivelEfetivo,
        permitido,
        acao: acaoAuditada,
      });
    if (nivel < NIVEL_MINIMO_STUDIO) {
      await auditar(nivel, false, acao);
      const onde =
        camada.equipe === "modelo_fazenda" ? "no Modelo Fazenda" : camada.equipe === "maxima" ? "na equipe da Máxima" : "nesta fazenda";
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        `${acao} ${onde} exige Nível de Permissão ${NIVEL_MINIMO_STUDIO} (você tem Nível ${nivel}).`,
      );
    }
    if (statusGravado === "ativo") {
      const efetivo = await this.deps.store.resolverNivelEfetivo(operador.ref, camada.organizationId);
      const permitido = efetivo !== null && efetivo >= 4;
      await auditar(efetivo ?? 0, permitido, "Publicar como 'ativo'");
      if (!permitido) {
        throw new GovernanceError(
          "NIVEL_INSUFICIENTE",
          "Publicar como 'ativo' nesta fazenda exige Nível 4 nela (Carteira Nível 4). Para todas as fazendas, ative no Modelo Fazenda.",
        );
      }
    }
    return { aprovador: statusGravado === "ativo" ? operador.ref : undefined, atorUserId: operador.ref.userId };
  }

  /**
   * Resolve automaticamente um usuário com Nível 4 EFETIVO na Organização (só desenvolvimento e
   * testes): primeiro da própria Organização; para clientes, um usuário da interna com Carteira
   * Nível 4 para ela. `null` = nenhum disponível.
   */
  async resolveAtor(organizationId: string): Promise<AprovadorRef | null> {
    const { store } = this.deps;
    const org = await store.getOrganizacao(organizationId);
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    for (const u of await store.listUsuarios(organizationId)) {
      if (!u.ativo) continue;
      const ref = { userId: u.id, organizationId };
      if ((await store.resolverNivelEfetivo(ref, organizationId)) === 4) return ref;
    }
    if (org.tipo === "cliente") {
      for (const internalId of this.deps.listOrganizationIds()) {
        if (internalId === organizationId) continue;
        const internal = await store.getOrganizacao(internalId);
        if (!internal || internal.tipo !== "interna") continue;
        for (const u of await store.listUsuarios(internalId)) {
          if (!u.ativo) continue;
          const ref = { userId: u.id, organizationId: internalId };
          if ((await store.resolverNivelEfetivo(ref, organizationId)) === 4) return ref;
        }
      }
    }
    return null;
  }

  /**
   * Autoriza uma ação administrativa da equipe Máxima numa Organização (ex.: atender um Pedido de
   * Agente): mesmo Nível das escritas do Studio. Devolve o usuário que fica registrado como ator.
   */
  async autorizarAcaoStudio(
    organizationId: string,
    opts: Pick<OpcoesEscrita, "operador">,
    acao: string,
    explicit?: AtorRef,
  ): Promise<{ atorUserId: string | null }> {
    const tipo = await this.tipoDe(organizationId);
    const camada = { organizationId, escopo: "organizacao" as const, equipe: equipeDe(tipo) };
    const { atorUserId } = await this.autorizarEscrita(camada, opts, explicit, null, acao);
    return { atorUserId };
  }

  /**
   * Fazendas que o operador do Admin enxerga: todas para Nível 4 interno (e no modo de
   * desenvolvimento); senão, só as da Carteira dele.
   */
  async fazendasVisiveis(operador: string | null | undefined): Promise<OrganizacaoRecord[]> {
    const quem = await this.resolverOperador(operador);
    const todas = await this.fazendas();
    if (quem.tipo === "dev" || quem.nivelInterno === 4) return todas;
    const visiveis: OrganizacaoRecord[] = [];
    for (const f of todas) {
      if ((await this.deps.store.resolverNivelEfetivo(quem.ref, f.id)) !== null) visiveis.push(f);
    }
    return visiveis;
  }

  /**
   * Agentes que podem receber Concessão de Ferramenta numa Organização: os da equipe dela e, numa
   * fazenda, também as áreas da Máxima que atendem fazendas pela Carteira (ex.: Consultoria).
   */
  async assertAgenteAtendeOrganizacao(organizationId: string, agentId: string | null | undefined): Promise<void> {
    if (!agentId) return;
    const catalog = await this.getCatalog(organizationId);
    if (catalog.byId.has(agentId)) return;
    if (catalog.equipe === "fazenda") {
      const dono = await this.donoDoModelo();
      const def = dono ? (await this.getCatalog(dono)).byId.get(agentId) : undefined;
      if (def && requiresClientOrganization(def.id, def)) return;
    }
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `O agente '${agentId}' não atende esta Organização: escolha um agente da equipe dela${catalog.equipe === "fazenda" ? " ou da Consultoria da Máxima" : ""}.`,
    );
  }

  /** Localiza a Organização de um usuário (própria ou interna com Carteira para `organizationId`). */
  async resolveUserRef(organizationId: string, userId: string): Promise<AprovadorRef> {
    const { store } = this.deps;
    if (await store.getUsuario(organizationId, userId)) return { userId, organizationId };
    for (const otherId of this.deps.listOrganizationIds()) {
      if (otherId === organizationId) continue;
      const other = await store.getOrganizacao(otherId);
      if (!other || other.tipo !== "interna") continue;
      if (await store.getUsuario(otherId, userId)) return { userId, organizationId: otherId };
    }
    throw new GovernanceError("NAO_ENCONTRADO", "Aprovador não encontrado nesta Organização nem na Organização interna.");
  }

  /**
   * Modo de desenvolvimento: escritas que gravam `ativo` exigem um ator Nível 4 efetivo, informado
   * ou automático. O nível é SEMPRE recalculado (aqui e no GovernanceStore).
   */
  private async atorFor(
    organizationId: string,
    explicit: AtorRef | undefined,
    resultingStatus: string,
  ): Promise<{ aprovador: AprovadorRef | undefined; atorUserId: string | null }> {
    if (explicit) {
      const nivel = await this.deps.store.resolverNivelEfetivo(explicit, organizationId);
      if (resultingStatus === "ativo") {
        if (nivel === null) throw new GovernanceError("NAO_AUTORIZADO", "O ator informado não tem vínculo com esta Organização.");
        if (nivel < 4) {
          throw new GovernanceError("NIVEL_INSUFICIENTE", `Publicar como 'ativo' exige Nível de Permissão 4 (ator tem Nível ${nivel}).`);
        }
      }
      return { aprovador: explicit, atorUserId: explicit.userId };
    }
    if (resultingStatus !== "ativo") {
      const auto = await this.resolveAtor(organizationId).catch(() => null);
      return { aprovador: undefined, atorUserId: auto?.userId ?? null };
    }
    const auto = await this.resolveAtor(organizationId);
    if (!auto) {
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        "Nenhum usuário com Nível de Permissão 4 disponível nesta Organização para publicar como 'ativo'.",
      );
    }
    return { aprovador: auto, atorUserId: auto.userId };
  }

  // -------------------------------------------------------------------------
  // Validações do servidor
  // -------------------------------------------------------------------------
  private assertTools(ids: readonly string[]): void {
    const unknown = ids.filter((id) => !this.toolIds.has(id));
    if (unknown.length > 0) {
      throw new GovernanceError(
        "ENTRADA_INVALIDA",
        `Ferramenta(s) Determinística(s) inexistente(s) em código: ${unknown.join(", ")}. Disponíveis: ${[...this.toolIds].sort().join(", ")}.`,
      );
    }
  }

  /** A frente precisa ser da equipe do catálogo (Máxima: interna; fazendas: cliente/ponte B2B). */
  private assertFrente(catalog: EffectiveCatalog, def: Pick<AgentDefinition, "tier" | "front">): void {
    if (def.tier === 0) return;
    const permitidas = frentesEditaveis(catalog.tipoEquipe);
    if (!permitidas.includes(def.front)) {
      const equipe = catalog.equipe === "maxima" ? "da Máxima" : "das fazendas";
      throw new GovernanceError(
        "ENTRADA_INVALIDA",
        `A frente '${def.front}' não faz parte da equipe ${equipe}. Frentes permitidas: ${permitidas.join(", ")}.`,
      );
    }
  }

  private assertHierarchy(catalog: EffectiveCatalog, def: Pick<AgentDefinition, "id" | "tier" | "parentDirectorId" | "front">): void {
    if (def.tier !== 0 && def.front === "estrutural") {
      throw new GovernanceError("ENTRADA_INVALIDA", "A frente 'estrutural' é exclusiva dos agentes de Nível 0.");
    }
    if (def.tier === 1 && def.parentDirectorId !== null) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Diretores (Nível 1) não têm Diretor superior: use parentDirectorId null.");
    }
    if (def.tier === 2) {
      const parent = def.parentDirectorId ? catalog.byId.get(def.parentDirectorId) : undefined;
      if (!parent || parent.tier !== 1) {
        throw new GovernanceError(
          "ENTRADA_INVALIDA",
          `Especialistas (Nível 2) precisam de um Diretor de Nível 1 efetivo nesta equipe (recebido: ${def.parentDirectorId ?? "null"}).`,
        );
      }
    }
  }

  /** Modelo que a plataforma usa para o papel quando o agente não escolhe um (Central de IA). */
  private modeloDaPlataforma(role: ModelRole, def: Pick<AgentDefinition, "id">): ModelDescription {
    return this.deps.factoryDeps.modelResolver.describe({ role, agent: def as MaximaAgentDefinition });
  }

  /** Executor do agente: o modelo escolhido para ele ou o da função Executor. */
  private executorOf(def: Pick<AgentDefinition, "id" | "defaultModel">): { modelo: string; familia: string } {
    const explicito = explicitModelOf(def);
    if (explicito) return { modelo: explicito, familia: modelFamilyOf(explicito) };
    const d = this.modeloDaPlataforma("especialista", def);
    return { modelo: d.modelId, familia: d.family };
  }

  /** Auditor efetivo: o modelo escolhido para o `auditor-cross-model` ou o da função Auditor. */
  private auditorOf(catalog: EffectiveCatalog, override?: Pick<AgentDefinition, "id" | "defaultModel">): { modelo: string; familia: string } {
    const auditor = override ?? catalog.byId.get("auditor-cross-model");
    const explicito = auditor ? explicitModelOf(auditor) : null;
    if (explicito) return { modelo: explicito, familia: modelFamilyOf(explicito) };
    const d = this.modeloDaPlataforma("auditor", auditor ?? { id: "auditor-cross-model" });
    return { modelo: d.modelId, familia: d.family };
  }

  /**
   * Independência cross-model (ADR-0007): o executor de qualquer agente com
   * `requiresCrossModelAudit` e o `auditor-cross-model` efetivo não podem compartilhar família.
   */
  private assertCrossModel(catalog: EffectiveCatalog, next: AgentDefinition): void {
    const violar = (msg: string): never => {
      throw new GovernanceError("INDEPENDENCIA_CROSS_MODEL", msg);
    };
    if (next.id === "auditor-cross-model") {
      const auditor = this.auditorOf(catalog, next);
      const plataforma = this.modeloDaPlataforma("especialista", next);
      if (auditor.familia === plataforma.family) {
        violar(`O auditor-cross-model (${auditor.modelo}) não pode usar a mesma família do Executor da plataforma (${plataforma.modelId}).`);
      }
      for (const d of catalog.definitions) {
        if (!d.requiresCrossModelAudit) continue;
        const exec = this.executorOf(d);
        if (exec.familia === auditor.familia) {
          violar(`O auditor-cross-model (${auditor.modelo}) teria a mesma família do executor de '${d.id}' (${exec.modelo}).`);
        }
      }
      return;
    }
    if (!next.requiresCrossModelAudit) return;
    const exec = this.executorOf(next);
    const auditor = this.auditorOf(catalog);
    if (exec.familia === auditor.familia) {
      violar(`'${next.id}' exige auditoria cross-model: o executor (${exec.modelo}) não pode ser da mesma família do auditor-cross-model (${auditor.modelo}).`);
    }
    const canonicalAuditor = getAgentDefinition(next.id)?.auditorModel;
    if (next.auditorModel && next.auditorModel !== canonicalAuditor && modelFamilyOf(next.auditorModel) === exec.familia) {
      violar(`'${next.id}': auditorModel (${next.auditorModel}) e executor (${exec.modelo}) não podem ser da mesma família.`);
    }
  }

  /**
   * Um id novo não pode colidir com agente canônico, herdado (inclusive oculto), registro desta
   * camada ou — entre o Modelo e as fazendas — com agente da outra camada.
   */
  private async assertIdLivre(catalog: EffectiveCatalog, agentId: string): Promise<void> {
    const { store } = this.deps;
    if (isCanonicalAgentId(agentId)) {
      throw new GovernanceError("CONFLITO", `'${agentId}' é um id canônico: edite-o em vez de criar.`);
    }
    if (
      catalog.byId.has(agentId) ||
      catalog.hidden.includes(agentId) ||
      (await store.getAgente(catalog.organizationId, agentId, { incluirExcluidos: true, escopo: catalog.escopo }))
    ) {
      throw new GovernanceError("CONFLITO", `Já existe um agente '${agentId}' nesta equipe.`);
    }
    if (catalog.equipe === "fazenda") {
      const dono = await this.donoDoModelo();
      if (dono && (await store.getAgente(dono, agentId, { incluirExcluidos: true, escopo: "modelo_fazenda" }))) {
        throw new GovernanceError("CONFLITO", `Já existe um agente '${agentId}' no Modelo Fazenda.`);
      }
    }
    if (catalog.equipe === "modelo_fazenda") {
      const com: string[] = [];
      for (const f of await this.fazendas()) {
        if (await store.getAgente(f.id, agentId, { incluirExcluidos: true })) com.push(f.nome);
      }
      if (com.length > 0) {
        throw new GovernanceError("CONFLITO", `O id '${agentId}' já é usado por agente exclusivo de: ${com.join(", ")}.`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Agentes — leitura
  // -------------------------------------------------------------------------
  async listEffectiveAgents(organizationId: string, opts: OpcoesCamada = {}): Promise<ListaAgentesEfetivosResponse> {
    const catalog = await this.getCatalog(organizationId, opts);
    return {
      total: catalog.views.length,
      agentes: catalog.views,
      ocultos: [...catalog.hidden],
      ocultosDetalhe: catalog.ocultosDetalhe,
      equipe: catalog.equipe,
    };
  }

  async getEffectiveAgent(organizationId: string, agentId: string, opts: OpcoesCamada = {}): Promise<EffectiveAgent> {
    const catalog = await this.getCatalog(organizationId, opts);
    const view = catalog.views.find((v) => v.id === agentId);
    if (!view) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta equipe.`);
    return view;
  }

  // -------------------------------------------------------------------------
  // Agentes — escrita (toda escrita invalida o cache da Organização)
  // -------------------------------------------------------------------------
  async createAgent(organizationId: string, input: CreateAgentInput, opts: OpcoesEscrita = {}): Promise<EffectiveAgent> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    await this.assertIdLivre(catalog, input.id);
    const definition = AgentDefinitionSchema.parse({
      id: input.id,
      nome: input.nome,
      tier: input.tier,
      front: input.front,
      parentDirectorId: input.tier === 1 ? input.parentDirectorId ?? null : input.parentDirectorId,
      subordinateIds: [],
      descricao: input.descricao,
      minNivelPermissao: input.minNivelPermissao,
      defaultModel: input.defaultModel ?? DEFAULT_EXECUTOR_MODEL,
      ...(input.auditorModel ? { auditorModel: input.auditorModel } : {}),
      deterministicToolIds: input.deterministicToolIds,
      requiredExternalCapabilities: input.requiredExternalCapabilities,
      skillIds: input.skillIds,
      requiresCrossModelAudit: input.requiresCrossModelAudit,
      hasIrreversibleActions: input.hasIrreversibleActions,
      status: input.status,
    });
    this.assertFrente(catalog, definition);
    this.assertHierarchy(catalog, definition);
    this.assertTools(definition.deterministicToolIds);
    this.assertCrossModel(catalog, definition);
    const { aprovador, atorUserId } = await this.autorizarEscrita(catalog, opts, input.ator, definition.status);
    try {
      await this.deps.store.upsertAgente(organizationId, {
        definition,
        trainingConfig: input.trainingConfig ?? emptyTrainingConfig(),
        origin: "custom",
        escopo,
        atorUserId,
        ...(aprovador ? { aprovador } : {}),
      });
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, definition.id, { escopo });
  }

  /** Definição e treinamento pretendidos por um patch (sem gravar) — base do update e da prévia. */
  private proposta(
    catalog: EffectiveCatalog,
    current: MaximaAgentDefinition,
    patch: UpdateAgentInput,
    rawIrreversibleActions?: unknown,
  ): { next: AgentDefinition; treinoNovo: AgentTrainingConfig; defined: Partial<AgentDefinition> } {
    const agentId = current.id;
    const structural = isStructuralAgentId(agentId);
    if (structural) {
      if (patch.front !== undefined && patch.front !== current.front) {
        throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `A frente do agente estrutural '${agentId}' é imutável.`);
      }
      if (patch.parentDirectorId !== undefined && patch.parentDirectorId !== current.parentDirectorId) {
        throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `A posição hierárquica do agente estrutural '${agentId}' é imutável.`);
      }
      if (patch.status !== undefined && patch.status !== "ativo") {
        throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `O agente estrutural '${agentId}' não pode ser desativado.`);
      }
    }
    const { ator: _ator, trainingConfig, aplicarEmTodas: _todas, ...fields } = patch;
    const defined = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<AgentDefinition>;
    this.assertCanonicalSafeguards(agentId, defined, rawIrreversibleActions);
    if (current.tier === 1 && defined.parentDirectorId !== undefined && defined.parentDirectorId !== null) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Diretores (Nível 1) não têm Diretor superior: use parentDirectorId null.");
    }
    const base = toAgentDefinition(current);
    const next = AgentDefinitionSchema.parse({
      ...base,
      ...defined,
      id: current.id,
      tier: current.tier,
      subordinateIds: [],
      parentDirectorId:
        current.tier === 2
          ? defined.parentDirectorId !== undefined
            ? defined.parentDirectorId
            : base.parentDirectorId
          : current.parentDirectorId,
      ...(structural ? { front: current.front, status: "ativo" } : {}),
    });
    if (current.tier !== 0) {
      this.assertFrente(catalog, next);
      this.assertHierarchy(catalog, next);
    }
    if (defined.deterministicToolIds) this.assertTools(defined.deterministicToolIds);
    this.assertCrossModel(catalog, next);
    const treinoNovo = trainingConfig ?? catalog.training.get(agentId) ?? emptyTrainingConfig();
    return { next, treinoNovo, defined };
  }

  /** Ajuste (só a diferença) de um agente herdado contra a camada de cima. */
  private ajusteContraHerdado(
    catalog: EffectiveCatalog,
    agentId: string,
    next: AgentDefinition,
    treinoNovo: AgentTrainingConfig,
    statusPedido: StatusDinamico | undefined,
  ): { definition: Record<string, unknown>; trainingConfig: Partial<AgentTrainingConfig>; status: StatusDinamico | null; vazio: boolean } {
    const herdado = catalog.herdado.byId.get(agentId);
    const treinoHerdado = catalog.herdado.training.get(agentId);
    if (!herdado || !treinoHerdado) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não é herdado nesta camada.`);
    const aplicaveis = camposAplicaveis(herdado);
    const diff = diffDefinicao(herdado, next) as Record<string, unknown>;
    for (const campo of Object.keys(diff)) if (!aplicaveis.includes(campo as CampoAjustavel)) delete diff[campo];
    const record = catalog.records.get(agentId);
    const structural = isStructuralAgentId(agentId);
    const status: StatusDinamico | null = structural
      ? null
      : statusPedido !== undefined
        ? statusPedido === herdado.status
          ? null
          : statusPedido
        : record && ehOrigemDeAjuste(record.origin)
          ? record.status
          : null;
    const trainingConfig = diffTreinamento(treinoHerdado, treinoNovo);
    const vazio = Object.keys(diff).length === 0 && status === null && Object.keys(trainingConfig).length === 0;
    return { definition: { ...diff, id: agentId, ...(status ? { status } : {}) }, trainingConfig, status, vazio };
  }

  async updateAgent(
    organizationId: string,
    agentId: string,
    patch: UpdateAgentInput,
    opts: OpcoesEscrita = {},
    raw?: { irreversibleActions?: unknown },
  ): Promise<EffectiveAgent> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const current = catalog.byId.get(agentId);
    if (!current) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta equipe.`);
    if (patch.aplicarEmTodas && catalog.equipe !== "modelo_fazenda") {
      throw new GovernanceError("ENTRADA_INVALIDA", "'Aplicar também nas fazendas' só vale para mudanças no Modelo Fazenda.");
    }
    const { next, treinoNovo } = this.proposta(catalog, current, patch, raw?.irreversibleActions);
    const record = catalog.records.get(agentId);
    const nascidoAqui = catalog.origem.get(agentId) === camadaDoEscopo(escopo);
    const ajuste = nascidoAqui ? null : this.ajusteContraHerdado(catalog, agentId, next, treinoNovo, patch.status);
    const statusGravado = nascidoAqui ? next.status : ajuste!.status;
    const auth = await this.autorizarEscrita(catalog, opts, patch.ator, statusGravado);

    // "Aplicar também nas fazendas": partes alteradas no Modelo saem dos ajustes das fazendas.
    const partes = partesAlteradas(current, catalog.training.get(agentId) ?? emptyTrainingConfig(), next, treinoNovo);
    const planoFazendas = patch.aplicarEmTodas ? await this.planejarRemocaoNasFazendas(agentId, partes, opts) : [];

    try {
      if (nascidoAqui) {
        const { id: _id, tier: _tier, ...semIdTier } = next;
        await this.deps.store.updateAgente(organizationId, agentId, {
          definition: semIdTier,
          ...(patch.trainingConfig ? { trainingConfig: patch.trainingConfig } : {}),
          status: next.status,
          escopo,
          atorUserId: auth.atorUserId,
          ...(auth.aprovador ? { aprovador: auth.aprovador } : {}),
        });
      } else if (ajuste!.vazio) {
        if (record) await this.deps.store.apagarAjusteAgente(organizationId, agentId, { escopo, atorUserId: auth.atorUserId });
      } else {
        await this.deps.store.upsertAgente(organizationId, {
          definition: ajuste!.definition as AgentDefinition,
          trainingConfig: ajuste!.trainingConfig,
          origin: isCanonicalAgentId(agentId) ? "canonical_override" : "modelo_override",
          identidade: { nome: next.nome, tier: next.tier, front: next.front, parentDirectorId: next.parentDirectorId },
          escopo,
          atorUserId: auth.atorUserId,
          ...(auth.aprovador ? { aprovador: auth.aprovador } : {}),
        });
      }
      if (planoFazendas.length > 0) await this.executarRemocaoNasFazendas(organizationId, agentId, partes, planoFazendas, auth.atorUserId);
    } finally {
      this.invalidate(organizationId);
      for (const p of planoFazendas) this.invalidate(p.fazenda.id);
    }
    return this.getEffectiveAgent(organizationId, agentId, { escopo });
  }

  /** Remove as partes indicadas de um ajuste (definição, seções e/ou status). */
  private reduzirAjuste(
    rec: AgenteDinamicoRecord,
    partes: { campos: readonly string[]; secoes: readonly string[]; status: boolean },
  ): { definition: Record<string, unknown>; trainingConfig: Partial<AgentTrainingConfig>; status: StatusDinamico | null; vazio: boolean; mudou: boolean } {
    const definition = { ...(rec.definition as Record<string, unknown>) };
    let mudou = false;
    for (const campo of partes.campos) {
      if (definition[campo] !== undefined) {
        delete definition[campo];
        mudou = true;
      }
    }
    delete definition.tier;
    const legado = treinamentoLegadoVazio(rec.trainingConfig);
    const trainingConfig: Record<string, unknown> = legado ? {} : { ...(rec.trainingConfig as Record<string, unknown>) };
    for (const secao of partes.secoes) {
      if (trainingConfig[secao] !== undefined) {
        delete trainingConfig[secao];
        mudou = true;
      }
    }
    let status = rec.status;
    if (partes.status && status !== null) {
      status = null;
      mudou = true;
    }
    if (status === null) delete definition.status;
    else definition.status = status;
    const campos = camposDoAjuste(definition as Partial<AgentDefinition>);
    const vazio = campos.length === 0 && status === null && secoesDoAjuste(trainingConfig).length === 0;
    return { definition: { ...definition, id: rec.agentId }, trainingConfig, status, vazio, mudou };
  }

  /** Grava a redução de um ajuste (ou apaga o registro, se não sobrar nada). */
  private async gravarReducao(
    organizationId: string,
    escopo: EscopoRegistro,
    rec: AgenteDinamicoRecord,
    reducao: ReturnType<DynamicAgentManager["reduzirAjuste"]>,
    herdado: Pick<AgentDefinition, "nome" | "tier" | "front" | "parentDirectorId">,
    atorUserId: string | null,
    aprovador: AprovadorRef | undefined,
  ): Promise<void> {
    if (reducao.vazio) {
      await this.deps.store.apagarAjusteAgente(organizationId, rec.agentId, { escopo, atorUserId });
      return;
    }
    const d = reducao.definition as Partial<AgentDefinition>;
    await this.deps.store.upsertAgente(organizationId, {
      definition: reducao.definition as AgentDefinition,
      trainingConfig: reducao.trainingConfig,
      origin: rec.origin,
      identidade: {
        nome: d.nome ?? herdado.nome,
        tier: herdado.tier,
        front: d.front ?? herdado.front,
        parentDirectorId: d.parentDirectorId !== undefined ? d.parentDirectorId : herdado.parentDirectorId,
      },
      escopo,
      atorUserId,
      ...(aprovador ? { aprovador } : {}),
    });
  }

  // -------------------------------------------------------------------------
  // Normalização de ajustes gravados antes da herança por campo
  // -------------------------------------------------------------------------
  /**
   * Antes da herança por campo (ADR-0012), editar um agente herdado gravava a cópia COMPLETA da
   * definição e do treinamento. Aqui cada campo/seção igual ao da camada de cima sai do registro e
   * volta a herdar (um registro sem diferença nenhuma é apagado). `voltar` descarta partes extras
   * por agente: valores que eram o padrão do Git na época da gravação e não edições de alguém.
   * Ordem: Organização interna (Máxima e Modelo) antes das fazendas, que herdam do Modelo.
   * Cada gravação é auditada (`agente.ajuste_normalizado`, ator = sistema).
   */
  async normalizarAjustes(opts: OpcoesNormalizacao): Promise<NormalizacaoAjuste[]> {
    const dono = await this.donoDoModelo();
    const orgs = (await this.deps.store.listAllOrganizacoes())
      .filter((o) => !opts.organizationId || o.id === opts.organizationId)
      .sort((a, b) => Number(b.id === dono) - Number(a.id === dono) || a.criadoEm.localeCompare(b.criadoEm));
    const resultado: NormalizacaoAjuste[] = [];
    for (const org of orgs) {
      this.tipos.set(org.id, org.tipo);
      const escopos: EscopoRegistro[] = org.id === dono ? ["modelo_fazenda", "organizacao"] : ["organizacao"];
      for (const escopo of escopos) {
        const catalog = await this.getCatalog(org.id, { escopo });
        const ajustes = [...catalog.records.values()].filter((r) => ehOrigemDeAjuste(r.origin)).sort((a, b) => a.agentId.localeCompare(b.agentId));
        for (const rec of ajustes) {
          const efetivo = catalog.byId.get(rec.agentId);
          const treino = catalog.training.get(rec.agentId);
          const herdado = catalog.herdado.byId.get(rec.agentId);
          if (!efetivo || !treino || !herdado) continue;
          const item = await this.normalizarAjuste(catalog, org, rec, efetivo, treino, herdado, opts);
          resultado.push(item);
        }
      }
    }
    return resultado;
  }

  private async normalizarAjuste(
    catalog: EffectiveCatalog,
    org: OrganizacaoRecord,
    rec: AgenteDinamicoRecord,
    efetivo: MaximaAgentDefinition,
    treino: AgentTrainingConfig,
    herdado: MaximaAgentDefinition,
    opts: OpcoesNormalizacao,
  ): Promise<NormalizacaoAjuste> {
    const escopo = catalog.escopo;
    const ajuste = this.ajusteContraHerdado(catalog, rec.agentId, efetivo, treino, rec.status ?? undefined);
    const definition = { ...ajuste.definition };
    const trainingConfig: Record<string, unknown> = { ...ajuste.trainingConfig };
    let status = ajuste.status;
    for (const parte of opts.voltar?.get(rec.agentId) ?? []) {
      if (parte === "status") status = null;
      delete definition[parte];
      delete trainingConfig[parte];
    }
    if (status === null) delete definition.status;

    const semId = (chaves: string[]) => chaves.filter((k) => k !== "id");
    const defAntes = semId(Object.keys(rec.definition));
    const defDepois = semId(Object.keys(definition));
    const treinoAntes = Object.keys(rec.trainingConfig ?? {});
    const treinoDepois = Object.keys(trainingConfig);
    const mantidos = {
      campos: defDepois.filter((k) => k !== "status"),
      secoes: secoesDoAjuste(trainingConfig as Partial<AgentTrainingConfig>),
      status,
    };
    const descartados = {
      campos: defAntes.filter((k) => k !== "status" && !defDepois.includes(k)),
      secoes: treinoAntes.filter((s) => !treinoDepois.includes(s)),
      status: rec.status !== null && status === null,
    };
    const mesmoConjunto = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));
    const inalterado = mesmoConjunto(defAntes, defDepois) && mesmoConjunto(treinoAntes, treinoDepois) && rec.status === status;
    const apagar = mantidos.campos.length === 0 && mantidos.secoes.length === 0 && status === null;
    const item: NormalizacaoAjuste = {
      organizationId: org.id,
      organizacao: org.nome,
      escopo,
      agentId: rec.agentId,
      mantidos,
      descartados,
      apagar,
      inalterado,
    };
    if (!opts.aplicar || inalterado) return item;

    let aprovador: AprovadorRef | undefined;
    if (!apagar && status === "ativo") {
      aprovador = await this.aprovadorGravado(org.id, rec);
      if (!aprovador) {
        item.pendencia = "Status 'ativo' sem aprovador conhecido: ajuste pelo Studio, com Aprovação Humana Nível 4.";
        return item;
      }
    }
    try {
      await this.gravarReducao(
        org.id,
        escopo,
        rec,
        {
          definition: { ...definition, id: rec.agentId },
          trainingConfig: trainingConfig as Partial<AgentTrainingConfig>,
          status,
          vazio: apagar,
          mudou: true,
        },
        herdado,
        null,
        aprovador,
      );
      await this.deps.store.appendAuditLog(org.id, {
        correlationId: `studio:normalizacao:${escopo}:${rec.agentId}:${Date.now()}`,
        userId: null,
        agentId: rec.agentId,
        eventType: "agente.ajuste_normalizado",
        payload: { escopo, mantidos, descartados, apagado: apagar },
      });
    } finally {
      this.invalidate(org.id);
    }
    return item;
  }

  /** Quem aprovou o status `ativo` gravado (na própria Organização ou na interna, via Carteira). */
  private async aprovadorGravado(organizationId: string, rec: AgenteDinamicoRecord): Promise<AprovadorRef | undefined> {
    if (!rec.aprovadoPor) return undefined;
    const dono = await this.donoDoModelo();
    for (const orgId of [organizationId, ...(dono && dono !== organizationId ? [dono] : [])]) {
      const usuario = await this.deps.store.getUsuario(orgId, rec.aprovadoPor);
      if (usuario) return { userId: usuario.id, organizationId: orgId };
    }
    return undefined;
  }

  /**
   * Antes de gravar no Modelo: quais fazendas têm ajuste nas partes alteradas e se o operador pode
   * reescrevê-los (um ajuste com status `ativo` exige Nível 4 efetivo na fazenda).
   */
  private async planejarRemocaoNasFazendas(
    agentId: string,
    partes: PartesAlteradas,
    opts: OpcoesEscrita,
  ): Promise<Array<{ fazenda: OrganizacaoRecord; rec: AgenteDinamicoRecord; aprovador: AprovadorRef | undefined }>> {
    const plano: Array<{ fazenda: OrganizacaoRecord; rec: AgenteDinamicoRecord; aprovador: AprovadorRef | undefined }> = [];
    const semNivel: string[] = [];
    for (const fazenda of await this.fazendas()) {
      const rec = await this.deps.store.getAgente(fazenda.id, agentId);
      if (!rec || !ehOrigemDeAjuste(rec.origin)) continue;
      const reducao = this.reduzirAjuste(rec, partes);
      if (!reducao.mudou) continue;
      let aprovador: AprovadorRef | undefined;
      if (!reducao.vazio && reducao.status === "ativo") {
        try {
          aprovador = (await this.autorizarEscrita({ organizationId: fazenda.id, escopo: "organizacao", equipe: "fazenda" }, opts, undefined, "ativo"))
            .aprovador;
        } catch {
          semNivel.push(fazenda.nome);
          continue;
        }
      }
      plano.push({ fazenda, rec, aprovador });
    }
    if (semNivel.length > 0) {
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        `Para aplicar também nas fazendas, você precisa de Nível 4 em: ${semNivel.join(", ")} (o agente está ativo por ajuste próprio nelas).`,
      );
    }
    return plano;
  }

  private async executarRemocaoNasFazendas(
    modeloOrgId: string,
    agentId: string,
    partes: PartesAlteradas,
    plano: Array<{ fazenda: OrganizacaoRecord; rec: AgenteDinamicoRecord; aprovador: AprovadorRef | undefined }>,
    atorUserId: string | null,
  ): Promise<void> {
    const modelo = await this.getCatalog(modeloOrgId, { escopo: "modelo_fazenda" });
    const herdado = modelo.byId.get(agentId);
    for (const { fazenda, rec, aprovador } of plano) {
      const reducao = this.reduzirAjuste(rec, partes);
      await this.gravarReducao(fazenda.id, "organizacao", rec, reducao, herdado ?? definicaoNascida(rec), atorUserId, aprovador);
    }
    await this.deps.store.appendAuditLog(modeloOrgId, {
      correlationId: `studio:modelo-fazenda:${agentId}:${Date.now()}`,
      userId: atorUserId,
      agentId,
      eventType: "modelo_fazenda.aplicado_em_todas",
      payload: { campos: partes.campos, secoes: partes.secoes, status: partes.status, fazendas: plano.map((p) => p.fazenda.id) },
    });
  }

  /** Prévia de impacto de uma mudança num agente do Modelo Fazenda (nada é gravado). */
  async impactoAgente(organizationId: string, agentId: string, patch: UpdateAgentInput): Promise<ImpactoModelo> {
    const catalog = await this.getCatalog(organizationId, { escopo: "modelo_fazenda" });
    const current = catalog.byId.get(agentId);
    if (!current) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) no Modelo Fazenda.`);
    const { next, treinoNovo } = this.proposta(catalog, current, patch);
    const partes = partesAlteradas(current, catalog.training.get(agentId) ?? emptyTrainingConfig(), next, treinoNovo);
    const fazendas = await this.fazendas(true);
    const recebem: FazendaImpactada[] = [];
    const comAjusteProprio: FazendaImpactada[] = [];
    for (const f of fazendas) {
      const base = { organizationId: f.id, nome: f.nome, slug: f.slug };
      const rec = await this.deps.store.getAgente(f.id, agentId, { incluirExcluidos: true });
      if (rec?.deletedAt) {
        comAjusteProprio.push({ ...base, campos: [], secoes: [], status: false, oculto: true, pop: false });
        continue;
      }
      if (rec && ehOrigemDeAjuste(rec.origin)) {
        const campos = partes.campos.filter((c) => (rec.definition as Record<string, unknown>)[c] !== undefined);
        const secoes = partes.secoes.filter((s) => secoesAjustadas(rec.trainingConfig).includes(s));
        const status = partes.status && rec.status !== null;
        if (campos.length > 0 || secoes.length > 0 || status) {
          comAjusteProprio.push({ ...base, campos, secoes, status, oculto: false, pop: false });
          continue;
        }
      }
      recebem.push({ ...base, campos: [], secoes: [], status: false, oculto: false, pop: false });
    }
    return ImpactoModeloSchema.parse({ alvo: { tipo: "agente", id: agentId }, totalFazendas: fazendas.length, recebem, comAjusteProprio });
  }

  async cloneAgent(
    organizationId: string,
    sourceAgentId: string,
    input: CloneAgentInput,
    opts: OpcoesEscrita = {},
  ): Promise<EffectiveAgent> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const source = catalog.byId.get(sourceAgentId);
    if (!source) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${sourceAgentId}' não existe (ou está oculto) nesta equipe.`);
    if (source.tier === 0) {
      throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", "Agentes estruturais de Nível 0 não podem ser clonados.");
    }
    await this.assertIdLivre(catalog, input.novoAgentId);
    const parentDirectorId =
      source.tier === 1 ? null : input.parentDirectorId !== undefined ? input.parentDirectorId : source.parentDirectorId;
    const cloned = AgentDefinitionSchema.parse({
      ...toAgentDefinition(source),
      id: input.novoAgentId,
      nome: input.novoNome,
      parentDirectorId,
      subordinateIds: [],
      status: input.status,
    });
    this.assertFrente(catalog, cloned);
    this.assertHierarchy(catalog, cloned);
    this.assertCrossModel(catalog, cloned);
    const { aprovador, atorUserId } = await this.autorizarEscrita(catalog, opts, input.ator, input.status);
    try {
      await this.deps.store.cloneAgente(organizationId, {
        sourceAgentId,
        novoAgentId: input.novoAgentId,
        novoNome: input.novoNome,
        parentDirectorId,
        sourceDefinition: { ...toAgentDefinition(source), subordinateIds: [] },
        sourceTrainingConfig: catalog.training.get(sourceAgentId) ?? emptyTrainingConfig(),
        status: input.status,
        escopo,
        atorUserId,
        ...(aprovador ? { aprovador } : {}),
      });
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, input.novoAgentId, { escopo });
  }

  async deleteAgent(organizationId: string, agentId: string, ator?: AtorRef, opts: OpcoesEscrita = {}): Promise<DeleteAgentResult> {
    if (isStructuralAgentId(agentId)) {
      throw new GovernanceError("AGENTE_ESTRUTURAL_PROTEGIDO", `O agente estrutural '${agentId}' (Nível 0) não pode ser apagado.`);
    }
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const current = catalog.byId.get(agentId);
    if (!current) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou já está oculto) nesta equipe.`);
    if (current.tier === 1) {
      const subs = catalog.definitions.filter((d) => d.tier === 2 && d.parentDirectorId === agentId).map((d) => d.id);
      if (subs.length > 0) {
        throw new GovernanceError("CONFLITO", `O Diretor '${agentId}' ainda tem subordinados vigentes: ${subs.join(", ")}.`);
      }
    }
    const { atorUserId } = await this.autorizarEscrita(catalog, opts, ator, null);
    const nascidoAqui = catalog.origem.get(agentId) === camadaDoEscopo(escopo);
    const snapshot = catalog.herdado.byId.get(agentId) ?? current;
    try {
      const out = await this.deps.store.deleteAgente(organizationId, agentId, {
        atorUserId,
        escopo,
        ...(nascidoAqui ? {} : { canonicalSnapshot: { ...toAgentDefinition(snapshot), subordinateIds: [] } }),
      });
      // Agente criado no Modelo apagado: ajustes/ocultações das fazendas perdem o alvo.
      if (out.modo === "hard_delete" && catalog.equipe === "modelo_fazenda") await this.limparFazendas(agentId, atorUserId);
      return { agentId: out.agentId, modo: out.modo };
    } finally {
      this.invalidate(organizationId);
    }
  }

  /** Remove das fazendas os registros (ajuste ou ocultação) de um agente que saiu do Modelo. */
  private async limparFazendas(agentId: string, atorUserId: string | null): Promise<void> {
    const { store } = this.deps;
    for (const f of await this.fazendas()) {
      const rec = await store.getAgente(f.id, agentId, { incluirExcluidos: true });
      if (!rec || !ehOrigemDeAjuste(rec.origin)) continue;
      if (rec.deletedAt) {
        const restaurado = await store.restaurarAgente(f.id, agentId, { atorUserId });
        if (restaurado.modo === "removido") {
          this.invalidate(f.id);
          continue;
        }
      }
      await store.apagarAjusteAgente(f.id, agentId, { atorUserId });
      this.invalidate(f.id);
    }
  }

  /** Volta a exibir um agente oculto NESTA camada (o ajuste guardado volta a valer). */
  async restaurarAgent(organizationId: string, agentId: string, ator?: AtorRef, opts: OpcoesEscrita = {}): Promise<EffectiveAgent> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const oculto = catalog.ocultosDetalhe.find((o) => o.agentId === agentId);
    if (!oculto) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não está oculto nesta equipe.`);
    if (!oculto.podeRestaurar) {
      throw new GovernanceError("CONFLITO", `O agente '${agentId}' foi ocultado no Modelo Fazenda: só o Modelo pode restaurá-lo.`);
    }
    const { atorUserId } = await this.autorizarEscrita(catalog, opts, ator, null);
    try {
      await this.deps.store.restaurarAgente(organizationId, agentId, { escopo, atorUserId });
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, agentId, { escopo });
  }

  /** "Voltar ao Modelo/Padrão": desfaz campos, seções, o status ou o ajuste inteiro desta camada. */
  async voltarAoPadrao(
    organizationId: string,
    agentId: string,
    req: VoltarAoPadraoInput,
    opts: OpcoesEscrita = {},
  ): Promise<EffectiveAgent> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    if (!catalog.byId.has(agentId)) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta equipe.`);
    const rec = catalog.records.get(agentId);
    if (!rec || !ehOrigemDeAjuste(rec.origin)) {
      throw new GovernanceError(
        "CONFLITO",
        catalog.origem.get(agentId) === camadaDoEscopo(escopo)
          ? `O agente '${agentId}' foi criado nesta camada: não há padrão para voltar.`
          : `O agente '${agentId}' não tem ajuste nesta camada.`,
      );
    }
    const herdado = catalog.herdado.byId.get(agentId)!;
    const reducao = req.tudo
      ? { ...this.reduzirAjuste(rec, { campos: CAMPOS_AJUSTAVEIS, secoes: SECOES_TREINAMENTO, status: true }), vazio: true }
      : this.reduzirAjuste(rec, { campos: req.campos, secoes: req.secoes, status: req.status });
    const auth = await this.autorizarEscrita(catalog, opts, req.ator, reducao.vazio ? null : reducao.status);
    try {
      if (reducao.vazio || reducao.mudou) {
        await this.gravarReducao(organizationId, escopo, rec, reducao, herdado, auth.atorUserId, auth.aprovador);
      }
    } finally {
      this.invalidate(organizationId);
    }
    return this.getEffectiveAgent(organizationId, agentId, { escopo });
  }

  /**
   * "Promover para o Modelo": um agente exclusivo da fazenda (com seus POPs; um Diretor leva junto
   * os especialistas exclusivos dele) passa a ser do Modelo Fazenda e vale para todas as fazendas.
   */
  async promoverAgente(organizationId: string, agentId: string, ator?: AtorRef, opts: OpcoesEscrita = {}): Promise<PromocaoResultado> {
    const { store } = this.deps;
    const catalog = await this.getCatalog(organizationId);
    if (catalog.equipe !== "fazenda") {
      throw new GovernanceError("ENTRADA_INVALIDA", "Só agentes exclusivos de uma fazenda podem ser promovidos ao Modelo Fazenda.");
    }
    const current = catalog.byId.get(agentId);
    if (!current) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não existe (ou está oculto) nesta fazenda.`);
    if (catalog.origem.get(agentId) !== "organizacao") {
      throw new GovernanceError("CONFLITO", `O agente '${agentId}' já vem do Modelo Fazenda: não é exclusivo desta fazenda.`);
    }
    const dono = await this.donoDoModelo();
    if (!dono) throw new GovernanceError("CONFLITO", "Não há Organização interna para manter o Modelo Fazenda.");
    const modelo = await this.getCatalog(dono, { escopo: "modelo_fazenda" });

    // Diretor leva os especialistas exclusivos dele; especialista precisa do Diretor no Modelo.
    const grupo = [
      current,
      ...(current.tier === 1
        ? catalog.definitions.filter((d) => d.tier === 2 && d.parentDirectorId === agentId && catalog.origem.get(d.id) === "organizacao")
        : []),
    ];
    if (current.tier === 2) {
      const pai = current.parentDirectorId ? modelo.byId.get(current.parentDirectorId) : undefined;
      if (!pai || pai.tier !== 1) {
        throw new GovernanceError(
          "CONFLITO",
          `O Diretor '${current.parentDirectorId ?? "?"}' deste agente não existe no Modelo Fazenda: promova o Diretor antes.`,
        );
      }
    }
    const idsGrupo = new Set(grupo.map((d) => d.id));
    const dependentes = [...catalog.records.values()].filter((r) => !idsGrupo.has(r.agentId) && r.parentDirectorId === agentId);
    if (dependentes.length > 0) {
      throw new GovernanceError(
        "CONFLITO",
        `Outros agentes desta fazenda apontam para '${agentId}' como Diretor: ${dependentes.map((r) => r.agentId).join(", ")}. Ajuste-os antes de promover.`,
      );
    }
    const outras = (await this.fazendas()).filter((f) => f.id !== organizationId);
    for (const def of grupo) {
      if (modelo.byId.has(def.id) || modelo.hidden.includes(def.id) || (await store.getAgente(dono, def.id, { incluirExcluidos: true, escopo: "modelo_fazenda" }))) {
        throw new GovernanceError("CONFLITO", `Já existe um agente '${def.id}' no Modelo Fazenda.`);
      }
      const com: string[] = [];
      for (const f of outras) if (await store.getAgente(f.id, def.id, { incluirExcluidos: true })) com.push(f.nome);
      if (com.length > 0) throw new GovernanceError("CONFLITO", `O id '${def.id}' também é usado em: ${com.join(", ")}.`);
    }

    // POPs criados nesta fazenda para os agentes promovidos.
    const ids = idsGrupo;
    const versoesFazenda = await this.versoesDaCamada(organizationId, "organizacao");
    const versoesModelo = await this.versoesDaCamada(dono, "modelo_fazenda");
    const pops: Array<{ nome: string; versao: SkillDinamicaRecord }> = [];
    for (const [nome, lista] of versoesFazenda) {
      const vigente = lista.find((v) => v.status === "ativo") ?? lista[0]!;
      if (!ids.has(vigente.agentId) || this.canonicalSkill(nome)) continue;
      if (versoesModelo.has(nome)) throw new GovernanceError("CONFLITO", `O Modelo Fazenda já tem um POP '${nome}'.`);
      pops.push({ nome, versao: vigente });
    }

    const statusModelo = grupo.some((d) => d.status === "ativo") || pops.some((p) => p.versao.status === "ativo") ? "ativo" : "sandbox";
    const authModelo = await this.autorizarEscrita(modelo, opts, ator, statusModelo);
    const authFazenda = await this.autorizarEscrita(catalog, opts, ator, null);
    try {
      for (const def of grupo) {
        await store.upsertAgente(dono, {
          definition: { ...toAgentDefinition(def), subordinateIds: [] },
          trainingConfig: catalog.training.get(def.id) ?? emptyTrainingConfig(),
          origin: "custom",
          escopo: "modelo_fazenda",
          atorUserId: authModelo.atorUserId,
          ...(def.status === "ativo" && authModelo.aprovador ? { aprovador: authModelo.aprovador } : {}),
        });
      }
      for (const { nome, versao } of pops) {
        await store.createSkillDinamica(dono, {
          frontmatter: versao.frontmatter,
          instructions: versao.instructions,
          references: versao.referencesJson ?? {},
          status: versao.status,
          escopo: "modelo_fazenda",
          criadoPor: authModelo.atorUserId,
          notaVersao: `Promovido da fazenda (versão ${versao.versao}).`,
          ...(versao.status === "ativo" && authModelo.aprovador ? { aprovador: authModelo.aprovador } : {}),
        });
        await store.deleteSkillDinamica(organizationId, nome, { atorUserId: authFazenda.atorUserId });
      }
      // Especialistas antes do Diretor (o store recusa apagar Diretor com subordinados).
      for (const def of [...grupo].reverse()) {
        await store.deleteAgente(organizationId, def.id, { atorUserId: authFazenda.atorUserId });
      }
      await store.appendAuditLog(dono, {
        correlationId: `studio:promover:${organizationId}:${agentId}`,
        userId: authModelo.atorUserId,
        agentId,
        eventType: "modelo_fazenda.agente_promovido",
        payload: { fazendaId: organizationId, agentes: grupo.map((d) => d.id), pops: pops.map((p) => p.nome) },
      });
    } finally {
      this.invalidate(organizationId);
      this.invalidate(dono);
    }
    return {
      agentes: grupo.map((d) => d.id),
      pops: pops.map((p) => p.nome),
      agente: await this.getEffectiveAgent(dono, agentId, { escopo: "modelo_fazenda" }),
    };
  }

  // -------------------------------------------------------------------------
  // POPs / Skills (`SKILL.md`) com versões, por camada
  // -------------------------------------------------------------------------
  private canonicalSkill(name: string): SkillPopDocument | undefined {
    return this.deps.canonicalSkills.find((s) => s.frontmatter.name === name);
  }

  /** Versões vigentes (não excluídas) de uma camada agrupadas por POP, mais recente primeiro. */
  private async versoesDaCamada(organizationId: string, escopo: EscopoRegistro): Promise<Map<string, SkillDinamicaRecord[]>> {
    const rows = await this.deps.store.listSkillsDinamicas(organizationId, { escopo });
    const out = new Map<string, SkillDinamicaRecord[]>();
    for (const r of rows) {
      if (r.deletedAt) continue;
      const list = out.get(r.skillName) ?? [];
      list.push(r);
      out.set(r.skillName, list);
    }
    for (const list of out.values()) list.sort((a, b) => b.versao - a.versao);
    return out;
  }

  /** Versões do Modelo (só para o catálogo de uma fazenda). */
  private async versoesDoModelo(catalog: EffectiveCatalog): Promise<Map<string, SkillDinamicaRecord[]>> {
    if (catalog.equipe !== "fazenda") return new Map();
    const dono = await this.donoDoModelo();
    return dono ? this.versoesDaCamada(dono, "modelo_fazenda") : new Map();
  }

  /** O POP pertence a um agente que este catálogo exibe (ou que é desta camada e não de outra equipe)? */
  private popVisivel(catalog: EffectiveCatalog, agentId: string): boolean {
    return catalog.byId.has(agentId) || catalog.hidden.includes(agentId) || !isCanonicalAgentId(agentId);
  }

  async listSkills(organizationId: string, opts: OpcoesCamada = {}): Promise<{ total: number; skills: SkillCatalogEntry[] }> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const nomeAtual = camadaDoEscopo(escopo);
    const [versoes, doModelo] = await Promise.all([this.versoesDaCamada(organizationId, escopo), this.versoesDoModelo(catalog)]);
    const entries: SkillCatalogEntry[] = [];
    const seen = new Set<string>();
    for (const doc of this.deps.canonicalSkills) {
      const name = doc.frontmatter.name;
      if (!catalog.byId.has(doc.frontmatter.agentId) && !catalog.hidden.includes(doc.frontmatter.agentId)) continue;
      seen.add(name);
      const latest = versoes.get(name)?.[0];
      const modelo = doModelo.get(name)?.[0];
      if (latest) {
        entries.push(this.skillEntry(doc, latest, "organization_override", { origem: "padrao", estado: "ajustado", ajustadoNoModelo: !!modelo }));
      } else if (modelo) {
        entries.push(this.skillEntry(doc, modelo, "modelo_fazenda", { origem: "padrao", estado: "padrao", ajustadoNoModelo: true }, false));
      } else {
        entries.push(this.skillEntry(doc, undefined, "canonical_git", { origem: "padrao", estado: "padrao", ajustadoNoModelo: false }));
      }
    }
    for (const [name, list] of doModelo) {
      if (seen.has(name)) continue;
      const modelo = list[0]!;
      if (!catalog.byId.has(modelo.agentId) && !catalog.hidden.includes(modelo.agentId)) continue;
      seen.add(name);
      const latest = versoes.get(name)?.[0];
      entries.push(
        latest
          ? this.skillEntry(skillDocFromRecord(modelo), latest, "organization_override", { origem: "modelo_fazenda", estado: "ajustado", ajustadoNoModelo: false })
          : this.skillEntry(skillDocFromRecord(modelo), modelo, "modelo_fazenda", { origem: "modelo_fazenda", estado: "padrao", ajustadoNoModelo: false }, false),
      );
    }
    for (const [name, list] of versoes) {
      if (seen.has(name)) continue;
      const latest = list[0]!;
      if (!this.popVisivel(catalog, latest.agentId)) continue;
      entries.push(this.skillEntry(skillDocFromRecord(latest), latest, "custom", { origem: nomeAtual, estado: "exclusivo", ajustadoNoModelo: false }));
    }
    return { total: entries.length, skills: entries };
  }

  private skillEntry(
    doc: SkillPopDocument,
    latest: SkillDinamicaRecord | undefined,
    source: SkillCatalogEntry["source"],
    heranca: NonNullable<SkillCatalogEntry["heranca"]>,
    deletable = latest !== undefined,
  ): SkillCatalogEntry {
    const fm = latest?.frontmatter ?? doc.frontmatter;
    return SkillCatalogEntrySchema.parse({
      name: fm.name,
      agentId: fm.agentId,
      directorId: fm.directorId,
      description: fm.description,
      source,
      status: latest?.status ?? "ativo",
      version: fm.version,
      versao: source === "modelo_fazenda" ? null : (latest?.versao ?? null),
      hasOverride: source === "organization_override",
      deletable,
      frontmatter: fm,
      instructions: latest?.instructions ?? doc.instructions,
      references: latest?.referencesJson ?? doc.references ?? {},
      atualizadoEm: latest?.criadoEm ?? null,
      heranca,
    });
  }

  /** Monta e VALIDA o documento do POP (`skillMarkdown` OU `frontmatter` + `instructions`). */
  private buildSkillDocument(
    catalog: EffectiveCatalog,
    input: UpsertSkillInput,
    base?: { frontmatter: SkillPopFrontmatter; instructions: string; references: Record<string, string> },
  ): SkillPopDocument {
    let doc: SkillPopDocument;
    if (input.skillMarkdown) {
      try {
        doc = parseSkillMarkdown(input.skillMarkdown, {
          source: "organization_override",
          ...(input.references ? { references: input.references } : {}),
        });
      } catch (error) {
        const issues: ValidationIssue[] =
          error instanceof SkillParseError && error.issues?.length
            ? error.issues.map((m) => ({ code: "INVALID_FRONTMATTER_SCHEMA" as const, message: m }))
            : [{ code: "INVALID_MARKDOWN_OR_YAML" as const, message: error instanceof Error ? error.message : String(error) }];
        throw new SkillValidationError("SKILL.md inválido.", issues);
      }
    } else {
      const frontmatter = input.frontmatter ?? base?.frontmatter;
      const instructions = input.instructions ?? base?.instructions;
      if (!frontmatter || !instructions) {
        throw new SkillValidationError("Informe `skillMarkdown` ou o par `frontmatter` + `instructions`.", [
          { code: "INVALID_FRONTMATTER_SCHEMA", message: "Corpo sem `skillMarkdown` nem `frontmatter` + `instructions`." },
        ]);
      }
      doc = {
        frontmatter,
        instructions,
        references: input.references ?? base?.references ?? {},
        source: "organization_override",
      };
    }
    this.assertCanonicalPopSafeguards(doc.frontmatter.name, doc.frontmatter);
    const result = validateSkillPopDocument(doc, { knownDeterministicTools: [...this.toolIds] });
    if (!result.valid || !result.document) {
      throw new SkillValidationError(
        `POP inválido: ${result.errors.map((e) => e.message).join(" | ")}`,
        result.errors,
        result.warnings,
      );
    }
    const agent = catalog.byId.get(result.document.frontmatter.agentId);
    if (!agent) {
      throw new SkillValidationError("POP inválido: agente inexistente nesta equipe.", [
        {
          code: "INVALID_FRONTMATTER_SCHEMA",
          field: "frontmatter.agentId",
          message: `O agente '${result.document.frontmatter.agentId}' não existe (ou está oculto) nesta equipe.`,
        },
      ]);
    }
    return { ...result.document, frontmatter: SkillPopFrontmatterSchema.parse(result.document.frontmatter) };
  }

  /** Fazendas com versão própria de um POP (Modelo: colisão de nome e "aplicar em todas"). */
  private async fazendasComPop(skillName: string): Promise<OrganizacaoRecord[]> {
    const out: OrganizacaoRecord[] = [];
    for (const f of await this.fazendas()) {
      const versoes = await this.deps.store.listSkillVersions(f.id, skillName);
      if (versoes.some((v) => !v.deletedAt)) out.push(f);
    }
    return out;
  }

  async createSkill(organizationId: string, input: UpsertSkillInput, opts: OpcoesEscrita = {}): Promise<SkillVersionRecord> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const doc = this.buildSkillDocument(catalog, input);
    const name = doc.frontmatter.name;
    const versions = await this.versoesDaCamada(organizationId, escopo);
    if (versions.has(name)) {
      throw new GovernanceError("CONFLITO", `O POP '${name}' já tem versões nesta camada: use PUT para gerar nova versão.`);
    }
    if (catalog.equipe === "modelo_fazenda" && !this.canonicalSkill(name)) {
      const com = await this.fazendasComPop(name);
      if (com.length > 0) {
        throw new GovernanceError("CONFLITO", `O nome '${name}' já é usado por POP exclusivo de: ${com.map((f) => f.nome).join(", ")}.`);
      }
    }
    const status = input.status ?? "sandbox";
    const { aprovador, atorUserId } = await this.autorizarEscrita(catalog, opts, input.ator, status);
    try {
      const rec = await this.deps.store.createSkillDinamica(organizationId, {
        frontmatter: doc.frontmatter,
        instructions: doc.instructions,
        references: doc.references,
        status,
        escopo,
        criadoPor: atorUserId,
        notaVersao: input.notaVersao ?? null,
        ...(aprovador ? { aprovador } : {}),
      });
      return this.toVersionRecord(rec);
    } finally {
      this.invalidate(organizationId);
    }
  }

  async updateSkill(organizationId: string, skillName: string, input: UpsertSkillInput, opts: OpcoesEscrita = {}): Promise<SkillVersionRecord> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    if (input.aplicarEmTodas && catalog.equipe !== "modelo_fazenda") {
      throw new GovernanceError("ENTRADA_INVALIDA", "'Aplicar também nas fazendas' só vale para POPs do Modelo Fazenda.");
    }
    const [versions, doModelo] = await Promise.all([this.versoesDaCamada(organizationId, escopo), this.versoesDoModelo(catalog)]);
    const latest = versions.get(skillName)?.[0];
    const modelo = doModelo.get(skillName)?.[0];
    const canonical = this.canonicalSkill(skillName);
    const base = latest ?? modelo;
    if (!base && !canonical) throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta equipe.`);
    const doc = this.buildSkillDocument(
      catalog,
      input,
      base
        ? { frontmatter: base.frontmatter, instructions: base.instructions, references: base.referencesJson ?? {} }
        : { frontmatter: canonical!.frontmatter, instructions: canonical!.instructions, references: canonical!.references ?? {} },
    );
    if (doc.frontmatter.name !== skillName) {
      throw new SkillValidationError("O `name` do frontmatter não pode mudar.", [
        { code: "INVALID_FRONTMATTER_SCHEMA", field: "frontmatter.name", message: `Esperado '${skillName}', recebido '${doc.frontmatter.name}'.` },
      ]);
    }
    const status = input.status ?? latest?.status ?? "sandbox";
    const { aprovador, atorUserId } = await this.autorizarEscrita(catalog, opts, input.ator, status);
    const fazendasAlvo = input.aplicarEmTodas ? await this.fazendasComPop(skillName) : [];
    try {
      const comum = {
        frontmatter: doc.frontmatter,
        instructions: doc.instructions,
        references: doc.references,
        status,
        escopo,
        criadoPor: atorUserId,
        notaVersao: input.notaVersao ?? null,
        ...(aprovador ? { aprovador } : {}),
      };
      const rec = latest
        ? await this.deps.store.updateSkillDinamica(organizationId, skillName, comum)
        : // POP herdado (Git ou Modelo) sem versão nesta camada: cria a versão 1 do ajuste.
          await this.deps.store.createSkillDinamica(organizationId, comum);
      for (const f of fazendasAlvo) {
        await this.deps.store.deleteSkillDinamica(f.id, skillName, { atorUserId });
        this.invalidate(f.id);
      }
      if (fazendasAlvo.length > 0) {
        await this.deps.store.appendAuditLog(organizationId, {
          correlationId: `studio:modelo-fazenda:pop:${skillName}:${Date.now()}`,
          userId: atorUserId,
          eventType: "modelo_fazenda.pop_aplicado_em_todas",
          payload: { skillName, fazendas: fazendasAlvo.map((f) => f.id) },
        });
      }
      return this.toVersionRecord(rec);
    } finally {
      this.invalidate(organizationId);
    }
  }

  /** Prévia de impacto de uma nova versão de POP no Modelo Fazenda. */
  async impactoSkill(organizationId: string, skillName: string): Promise<ImpactoModelo> {
    const catalog = await this.getCatalog(organizationId, { escopo: "modelo_fazenda" });
    const versoes = await this.versoesDaCamada(organizationId, "modelo_fazenda");
    const doc = versoes.get(skillName)?.[0] ?? this.canonicalSkill(skillName);
    if (!doc) throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado no Modelo Fazenda.`);
    const agentId = doc.frontmatter.agentId;
    if (!catalog.byId.has(agentId)) throw new GovernanceError("NAO_ENCONTRADO", `O agente '${agentId}' deste POP não está no Modelo Fazenda.`);
    const fazendas = await this.fazendas(true);
    const recebem: FazendaImpactada[] = [];
    const comAjusteProprio: FazendaImpactada[] = [];
    for (const f of fazendas) {
      const base = { organizationId: f.id, nome: f.nome, slug: f.slug, campos: [], secoes: [], status: false };
      const agente = await this.deps.store.getAgente(f.id, agentId, { incluirExcluidos: true });
      if (agente?.deletedAt) {
        comAjusteProprio.push({ ...base, oculto: true, pop: false });
        continue;
      }
      const proprias = (await this.deps.store.listSkillVersions(f.id, skillName)).some((v) => !v.deletedAt);
      if (proprias) comAjusteProprio.push({ ...base, oculto: false, pop: true });
      else recebem.push({ ...base, oculto: false, pop: false });
    }
    return ImpactoModeloSchema.parse({ alvo: { tipo: "pop", id: skillName }, totalFazendas: fazendas.length, recebem, comAjusteProprio });
  }

  async deleteSkill(
    organizationId: string,
    skillName: string,
    ator?: AtorRef,
    opts: OpcoesEscrita = {},
  ): Promise<{ skillName: string; versoesAfetadas: number }> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const versions = await this.versoesDaCamada(organizationId, escopo);
    if (!versions.has(skillName)) {
      const herdado = this.canonicalSkill(skillName) ?? (await this.versoesDoModelo(catalog)).get(skillName)?.[0];
      if (herdado) {
        throw new GovernanceError("CONFLITO", `O POP '${skillName}' é herdado e não tem versões nesta camada para apagar.`);
      }
      throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta equipe.`);
    }
    const { atorUserId } = await this.autorizarEscrita(catalog, opts, ator, null);
    try {
      const out = await this.deps.store.deleteSkillDinamica(organizationId, skillName, { atorUserId, escopo });
      // POP criado no Modelo apagado: as versões próprias das fazendas perdem a base.
      if (catalog.equipe === "modelo_fazenda" && !this.canonicalSkill(skillName)) {
        for (const f of await this.fazendasComPop(skillName)) {
          await this.deps.store.deleteSkillDinamica(f.id, skillName, { atorUserId });
          this.invalidate(f.id);
        }
      }
      return out;
    } finally {
      this.invalidate(organizationId);
    }
  }

  async listSkillVersions(
    organizationId: string,
    skillName: string,
    opts: OpcoesCamada = {},
  ): Promise<SkillVersionsResponse> {
    const escopo = opts.escopo ?? "organizacao";
    const catalog = await this.getCatalog(organizationId, { escopo });
    const rows = await this.deps.store.listSkillVersions(organizationId, skillName, { escopo });
    const canonical = this.canonicalSkill(skillName);
    const doModelo = await this.versoesDoModelo(catalog);
    if (rows.length === 0 && !canonical && !doModelo.has(skillName)) {
      throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta equipe.`);
    }
    const versoes = [...rows].sort((a, b) => b.versao - a.versao).map((r) => this.toVersionRecord(r));
    const canonico = canonical
      ? {
          origem: "canonical_git" as const,
          skillName,
          frontmatter: canonical.frontmatter,
          instructions: canonical.instructions,
          references: canonical.references ?? {},
          rawMarkdown: serializeSkillMarkdown(canonical.frontmatter, canonical.instructions),
        }
      : null;
    return SkillVersionsResponseSchema.parse({ skillName, versoes, canonico });
  }

  private toVersionRecord(r: SkillDinamicaRecord): SkillVersionRecord {
    return SkillVersionRecordSchema.parse({
      id: r.id,
      organizationId: r.organizationId,
      skillName: r.skillName,
      agentId: r.agentId,
      versao: r.versao,
      status: r.status,
      frontmatter: r.frontmatter,
      instructions: r.instructions,
      references: r.referencesJson ?? {},
      notaVersao: r.notaVersao ?? null,
      criadoPor: r.criadoPor ?? null,
      criadoEm: r.criadoEm,
      deletedAt: r.deletedAt ?? null,
    });
  }

  // -------------------------------------------------------------------------
  // Playground Multi-Persona
  // -------------------------------------------------------------------------
  async listPersonas(organizationId: string): Promise<{ personas: PlaygroundPersona[] }> {
    const { store } = this.deps;
    await this.organizacao(organizationId);
    const [usuarios, grupos] = await Promise.all([store.listUsuarios(organizationId), store.listGruposWhatsapp(organizationId)]);
    const gruposOut = grupos.filter((g) => g.ativo).map((g) => ({ wahaGroupId: g.wahaGroupId, nome: g.nome }));
    const personas: PlaygroundPersona[] = [];
    for (const u of usuarios) {
      if (!u.ativo) continue;
      const papeis = await store.listPapeisDoUsuario(organizationId, u.id);
      const carteira = await store.listCarteiraDoUsuario(organizationId, u.id).catch(() => []);
      const maxNivel = papeis.reduce<number>((max, p) => Math.max(max, p.nivelPermissao), 0) as NivelPermissao;
      personas.push({
        userId: u.id,
        organizationId,
        nome: u.nome,
        telefoneWhatsapp: u.telefoneWhatsapp,
        maxNivelPermissao: maxNivel,
        papeis: papeis.map((p) => p.nome),
        carteira,
        grupos: gruposOut,
      });
    }
    return { personas };
  }
}
