/**
 * Equipes por tipo de Organização e Modelo Fazenda (ADR-0012).
 *
 * - A Máxima (Organização `interna`) tem a própria equipe: Max, Auditor, Arquiteto e as
 *   Diretorias de Operações e de Expansão.
 * - Cada fazenda (Organização `cliente`) recebe a equipe das fazendas: Max, Auditor, as áreas
 *   da Fazenda e a Ponte B2B. O padrão dessa equipe é o **Modelo Fazenda**, mantido pela
 *   Máxima (registros com `escopo = 'modelo_fazenda'` na Organização interna).
 * - Herança por campo: a fazenda herda do Modelo, que herda do catálogo canônico (Git).
 *   Um ajuste grava só o que mudou: campos da definição, seções do treinamento e, se
 *   mudar, o status (`null` = herda). POP é sobrescrito inteiro.
 *
 * Regras puras, compartilhadas por `@maxima/governance-db`, `@maxima/mastra-server` e
 * `@maxima/admin-web`.
 */
import { z } from "zod";
import { NivelPermissaoSchema, type OrganizacaoTipo } from "./domain.js";
import { AgentDefinitionSchema, CANONICAL_AGENT_IDS, type AgentDefinition, type AgentFront } from "./hierarchy.js";
import { AgentTrainingConfigSchema, AtorRefSchema, type AgentTrainingConfig } from "./studio.js";

// ---------------------------------------------------------------------------
// Escopo dos registros e do catálogo
// ---------------------------------------------------------------------------
/** Onde um registro de agente/POP vive: na própria Organização ou no Modelo Fazenda (só na interna). */
export const EscopoRegistroSchema = z.enum(["organizacao", "modelo_fazenda"]);
export type EscopoRegistro = z.infer<typeof EscopoRegistroSchema>;

/** Qual equipe um catálogo representa. */
export const EquipeSchema = z.enum(["maxima", "modelo_fazenda", "fazenda"]);
export type Equipe = z.infer<typeof EquipeSchema>;

export function equipeDe(tipo: OrganizacaoTipo, escopo: EscopoRegistro = "organizacao"): Equipe {
  if (escopo === "modelo_fazenda") return "modelo_fazenda";
  return tipo === "interna" ? "maxima" : "fazenda";
}

/** Tipo de Organização cuja equipe o catálogo descreve (o Modelo descreve a equipe das fazendas). */
export function tipoDaEquipe(equipe: Equipe): OrganizacaoTipo {
  return equipe === "maxima" ? "interna" : "cliente";
}

/** Frentes do catálogo de cada tipo de Organização. */
export function frentesDoCatalogo(tipo: OrganizacaoTipo): AgentFront[] {
  return tipo === "interna" ? ["estrutural", "interna"] : ["estrutural", "cliente", "ponte_b2b"];
}

/** Frentes que um agente de Nível 1/2 pode ter no catálogo (o Nível 0 é estrutural). */
export function frentesEditaveis(tipo: OrganizacaoTipo): AgentFront[] {
  return tipo === "interna" ? ["interna"] : ["cliente", "ponte_b2b"];
}

/** Agentes estruturais (Nível 0) de cada equipe: o Arquiteto existe só na Máxima. */
export function estruturaisDaEquipe(tipo: OrganizacaoTipo): string[] {
  return tipo === "interna"
    ? [CANONICAL_AGENT_IDS.ORQUESTRADOR, CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL, CANONICAL_AGENT_IDS.ARQUITETO_AGENTES]
    : [CANONICAL_AGENT_IDS.ORQUESTRADOR, CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL];
}

/** O agente pertence à equipe deste tipo de Organização? */
export function agenteNaEquipe(def: Pick<AgentDefinition, "id" | "tier" | "front">, tipo: OrganizacaoTipo): boolean {
  if (def.tier === 0 || def.front === "estrutural") return estruturaisDaEquipe(tipo).includes(def.id);
  return frentesEditaveis(tipo).includes(def.front);
}

// ---------------------------------------------------------------------------
// Ajustes parciais (definição, treinamento e status)
// ---------------------------------------------------------------------------
/** Campos da definição que um ajuste pode sobrescrever (id/tier/subordinados são do catálogo). */
export const CAMPOS_AJUSTAVEIS = [
  "nome",
  "descricao",
  "front",
  "parentDirectorId",
  "minNivelPermissao",
  "defaultModel",
  "auditorModel",
  "deterministicToolIds",
  "requiredExternalCapabilities",
  "skillIds",
  "requiresCrossModelAudit",
  "hasIrreversibleActions",
] as const satisfies ReadonlyArray<keyof AgentDefinition>;
export type CampoAjustavel = (typeof CAMPOS_AJUSTAVEIS)[number];

export const SECOES_TREINAMENTO = [
  "systemInstructions",
  "toneRules",
  "antiOverflowRules",
  "fewShotExamples",
  "customParameters",
] as const satisfies ReadonlyArray<keyof AgentTrainingConfig>;
export type SecaoTreinamento = (typeof SECOES_TREINAMENTO)[number];

/** Ajuste da definição: só os campos alterados (+ `id`; `status` quando ajustado). */
export type AjusteDefinicao = { id: string } & Partial<Pick<AgentDefinition, CampoAjustavel | "status" | "nome" | "tier">>;
export type AjusteTreinamento = Partial<AgentTrainingConfig>;

export class AjusteInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AjusteInvalidoError";
  }
}

/**
 * Valida SÓ as chaves presentes (o `.partial()` do zod 4 preencheria os padrões e apagaria
 * a diferença entre "ausente = herda" e "presente = ajustado").
 */
function validarChavesPresentes(
  shape: Record<string, z.ZodType>,
  input: unknown,
  permitidas: readonly string[],
  rotulo: string,
): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) throw new AjusteInvalidoError(`${rotulo} deve ser um objeto.`);
  const out: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(input as Record<string, unknown>)) {
    if (valor === undefined) continue;
    if (!permitidas.includes(chave)) continue;
    const campo = shape[chave];
    if (!campo) continue;
    const parsed = campo.safeParse(valor);
    if (!parsed.success) {
      throw new AjusteInvalidoError(`${rotulo}.${chave}: ${parsed.error.issues[0]?.message ?? "valor inválido"}`);
    }
    out[chave] = parsed.data;
  }
  return out;
}

const DEF_SHAPE = AgentDefinitionSchema.shape as unknown as Record<string, z.ZodType>;
const TREINO_SHAPE = AgentTrainingConfigSchema.shape as unknown as Record<string, z.ZodType>;

/** Valida um ajuste de definição (chaves desconhecidas são descartadas). */
export function validarAjusteDefinicao(input: unknown, agentId: string): AjusteDefinicao {
  const campos = validarChavesPresentes(DEF_SHAPE, input, [...CAMPOS_AJUSTAVEIS, "status", "nome", "tier"], "definition");
  return { ...campos, id: agentId } as AjusteDefinicao;
}

/** Valida um ajuste de treinamento por seção (seção ausente = herda). */
export function validarAjusteTreinamento(input: unknown): AjusteTreinamento {
  return validarChavesPresentes(TREINO_SHAPE, input, SECOES_TREINAMENTO, "trainingConfig") as AjusteTreinamento;
}

/** Campos efetivamente ajustados (sem `id`/`tier`/`status`). */
export function camposDoAjuste(ajuste: Partial<AgentDefinition> | null | undefined): CampoAjustavel[] {
  if (!ajuste) return [];
  return CAMPOS_AJUSTAVEIS.filter((c) => (ajuste as Record<string, unknown>)[c] !== undefined);
}

/** Seções presentes no ajuste de treinamento. */
export function secoesDoAjuste(ajuste: Partial<AgentTrainingConfig> | null | undefined): SecaoTreinamento[] {
  if (!ajuste) return [];
  return SECOES_TREINAMENTO.filter((s) => (ajuste as Record<string, unknown>)[s] !== undefined);
}

/**
 * Treinamento legado: registros antigos gravavam as 5 seções (vazias quando não havia
 * customização). Todas presentes e todas vazias = "não ajustou nada" (herda tudo).
 */
export function treinamentoLegadoVazio(cfg: Partial<AgentTrainingConfig> | null | undefined): boolean {
  if (!cfg) return true;
  const presentes = secoesDoAjuste(cfg);
  if (presentes.length !== SECOES_TREINAMENTO.length) return false;
  return (
    (cfg.systemInstructions ?? "").trim().length === 0 &&
    (cfg.toneRules ?? []).length === 0 &&
    (cfg.antiOverflowRules ?? []).length === 0 &&
    (cfg.fewShotExamples ?? []).length === 0 &&
    Object.keys(cfg.customParameters ?? {}).length === 0
  );
}

/** Cópia profunda de valores JSON (o pacote não depende de DOM/Node para `structuredClone`). */
function clonar<T>(valor: T): T {
  return valor === undefined ? valor : (JSON.parse(JSON.stringify(valor)) as T);
}

function iguais(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Diferença `alvo − base` nos campos ajustáveis (o que precisa ser gravado como ajuste). */
export function diffDefinicao(base: Partial<AgentDefinition>, alvo: Partial<AgentDefinition>): Partial<Pick<AgentDefinition, CampoAjustavel>> {
  const out: Record<string, unknown> = {};
  for (const campo of CAMPOS_AJUSTAVEIS) {
    const valor = (alvo as Record<string, unknown>)[campo];
    if (valor === undefined) continue;
    if (!iguais(valor, (base as Record<string, unknown>)[campo])) out[campo] = valor;
  }
  return out as Partial<Pick<AgentDefinition, CampoAjustavel>>;
}

/** Diferença por seção entre dois treinamentos. */
export function diffTreinamento(base: AgentTrainingConfig, alvo: Partial<AgentTrainingConfig>): AjusteTreinamento {
  const out: Record<string, unknown> = {};
  for (const secao of SECOES_TREINAMENTO) {
    const valor = (alvo as Record<string, unknown>)[secao];
    if (valor === undefined) continue;
    if (!iguais(valor, base[secao])) out[secao] = valor;
  }
  return out as AjusteTreinamento;
}

/** Aplica um ajuste de treinamento (por seção) sobre o treinamento herdado. */
export function aplicarAjusteTreinamento(base: AgentTrainingConfig, ajuste: Partial<AgentTrainingConfig> | null | undefined): AgentTrainingConfig {
  if (!ajuste || treinamentoLegadoVazio(ajuste)) return clonar(base);
  const out = clonar(base);
  for (const secao of SECOES_TREINAMENTO) {
    const valor = ajuste[secao];
    if (valor !== undefined) (out as Record<string, unknown>)[secao] = clonar(valor);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Requests do Studio por camada
// ---------------------------------------------------------------------------
/** `POST .../agentes/:agentId/voltar-ao-padrao` — desfaz ajustes desta camada. */
export const VoltarAoPadraoRequestSchema = z.object({
  /** Campos da definição a desfazer. */
  campos: z.array(z.enum(CAMPOS_AJUSTAVEIS)).default([]),
  /** Seções do treinamento a desfazer. */
  secoes: z.array(z.enum(SECOES_TREINAMENTO)).default([]),
  /** Volta a herdar o status. */
  status: z.boolean().default(false),
  /** Desfaz tudo (apaga o ajuste desta camada). */
  tudo: z.boolean().default(false),
  ator: AtorRefSchema.optional(),
});
export type VoltarAoPadraoRequest = z.input<typeof VoltarAoPadraoRequestSchema>;

/** Fazenda na prévia de impacto de uma mudança no Modelo. */
export const FazendaImpactadaSchema = z.object({
  organizationId: z.string(),
  nome: z.string(),
  slug: z.string(),
  /** Partes da mudança que esta fazenda NÃO recebe por ter ajuste próprio. */
  campos: z.array(z.string()).default([]),
  secoes: z.array(z.string()).default([]),
  status: z.boolean().default(false),
  /** A fazenda ocultou o agente (não recebe nada). */
  oculto: z.boolean().default(false),
  /** POP com versão própria na fazenda. */
  pop: z.boolean().default(false),
});
export type FazendaImpactada = z.infer<typeof FazendaImpactadaSchema>;

/** Resposta da prévia de impacto (`POST .../impacto?escopo=modelo_fazenda`). */
export const ImpactoModeloSchema = z.object({
  alvo: z.object({ tipo: z.enum(["agente", "pop"]), id: z.string() }),
  totalFazendas: z.number().int().nonnegative(),
  /** Fazendas que recebem a mudança por inteiro. */
  recebem: z.array(FazendaImpactadaSchema),
  /** Fazendas com ajuste próprio em alguma parte alterada (recebem só o resto). */
  comAjusteProprio: z.array(FazendaImpactadaSchema),
});
export type ImpactoModelo = z.infer<typeof ImpactoModeloSchema>;

/** `POST .../agentes/:agentId/promover` — exclusivo da fazenda vira agente do Modelo. */
export const PromoverAgenteRequestSchema = z.object({ ator: AtorRefSchema.optional() });
export type PromoverAgenteRequest = z.input<typeof PromoverAgenteRequestSchema>;

/** `POST .../agentes/:agentId/restaurar` — volta a exibir um agente oculto nesta camada. */
export const RestaurarAgenteRequestSchema = z.object({ ator: AtorRefSchema.optional() });
export type RestaurarAgenteRequest = z.input<typeof RestaurarAgenteRequestSchema>;

// ---------------------------------------------------------------------------
// Pedidos de Agente (fazenda → Máxima)
// ---------------------------------------------------------------------------
export const PedidoAgenteStatusSchema = z.enum(["novo", "em_analise", "atendido", "recusado"]);
export type PedidoAgenteStatus = z.infer<typeof PedidoAgenteStatusSchema>;

/** Aviso ao solicitante quando o pedido é concluído. */
export const PedidoAvisoStatusSchema = z.enum(["enviado", "pendente"]);
export type PedidoAvisoStatus = z.infer<typeof PedidoAvisoStatusSchema>;

export const PedidoAgenteSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  organizacaoNome: z.string().optional(),
  solicitanteUsuarioId: z.string().nullable(),
  solicitanteNome: z.string().nullable(),
  solicitanteTelefone: z.string().nullable(),
  canal: z.enum(["whatsapp_dm", "whatsapp_group", "admin_web"]),
  chatId: z.string().nullable(),
  sessionId: z.string().nullable(),
  descricao: z.string(),
  status: PedidoAgenteStatusSchema,
  motivo: z.string().nullable(),
  agenteId: z.string().nullable(),
  agenteEscopo: EscopoRegistroSchema.nullable(),
  avisoStatus: PedidoAvisoStatusSchema.nullable(),
  avisoEm: z.string().nullable(),
  criadoEm: z.string(),
  atualizadoEm: z.string(),
  atualizadoPor: z.string().nullable(),
});
export type PedidoAgente = z.infer<typeof PedidoAgenteSchema>;

/** Transições permitidas (Novo → Em análise → Atendido | Recusado). */
export const TRANSICOES_PEDIDO: Record<PedidoAgenteStatus, readonly PedidoAgenteStatus[]> = {
  novo: ["em_analise", "atendido", "recusado"],
  em_analise: ["novo", "atendido", "recusado"],
  atendido: [],
  recusado: [],
};

export function transicaoPedidoPermitida(de: PedidoAgenteStatus, para: PedidoAgenteStatus): boolean {
  return de === para || TRANSICOES_PEDIDO[de].includes(para);
}

/** `PUT /organizacoes/:orgId/pedidos-agente/:id`. */
export const AtualizarPedidoAgenteRequestSchema = z
  .object({
    status: PedidoAgenteStatusSchema,
    motivo: z.string().trim().min(3).max(1000).optional(),
    agenteId: z.string().min(2).max(64).optional(),
    agenteEscopo: EscopoRegistroSchema.optional(),
    ator: AtorRefSchema.optional(),
  })
  .refine((v) => v.status !== "recusado" || (v.motivo?.length ?? 0) >= 3, {
    message: "Recusar um pedido exige o motivo.",
    path: ["motivo"],
  });
export type AtualizarPedidoAgenteRequest = z.input<typeof AtualizarPedidoAgenteRequestSchema>;

/** Resultado de concluir um pedido: o aviso foi enviado pelo Max ou ficou pendente. */
export const AtualizarPedidoAgenteResponseSchema = z.object({
  pedido: PedidoAgenteSchema,
  aviso: z.enum(["enviado", "pendente", "nao_aplicavel"]),
  /** Por que o aviso ficou pendente (sem sessão, sem telefone, falha no envio). */
  avisoMotivo: z.string().nullable(),
});
export type AtualizarPedidoAgenteResponse = z.infer<typeof AtualizarPedidoAgenteResponseSchema>;

/** Nível mínimo para escrever no Studio (agentes e POPs) e no Modelo Fazenda. */
export const NIVEL_MINIMO_STUDIO = 4 as const satisfies z.infer<typeof NivelPermissaoSchema>;
