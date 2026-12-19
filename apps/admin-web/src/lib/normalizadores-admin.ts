/**
 * Normalizadores tolerantes das respostas da API de Administração (migration 0003).
 *
 * Seguem o mesmo princípio de `api.ts`: aceitam variações de envelope (`{ usuarios }`,
 * `{ data: [...] }`, array puro) e descartam registros sem os campos essenciais, sem
 * exigir UUIDs estritos (seeds locais usam IDs determinísticos). Nenhum normalizador
 * repassa segredo: chaves de provedores chegam apenas como `hasKey`/`keyHint`.
 */
import { LLM_PROVIDERS, LLM_PROVIDER_LABELS } from "@maxima/shared-types";
import type {
  AgendamentoResponse,
  AuthMeResponse,
  CarteiraDetalhada,
  ExecutarAgendamentoResponse,
  ListProvedoresLlmResponse,
  LlmProvider,
  MetricasAuditoriaResponse,
  NivelPermissao,
  PapelResponse,
  ProvedorLlmResponse,
  ProvedorLlmStatus,
  TestarConexaoResponse,
  TestarProvedorLlmResponse,
  UsuarioComPapeis,
  UsuarioResponse,
} from "@maxima/shared-types";
import type { AuditLogView, GrupoWhatsappView } from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function strOuNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function inteiroNaoNegativo(value: unknown, padrao = 0): number {
  const n = num(value);
  return n === undefined ? padrao : Math.max(0, Math.round(n));
}

export function nivel(value: unknown): NivelPermissao | null {
  return value === 0 || value === 1 || value === 2 || value === 3 || value === 4 ? value : null;
}

function provider(value: unknown): LlmProvider | null {
  return typeof value === "string" && (LLM_PROVIDERS as readonly string[]).includes(value)
    ? (value as LlmProvider)
    : null;
}

function origem(value: unknown): ProvedorLlmStatus["origem"] {
  return value === "cofre" || value === "ambiente" ? value : "ausente";
}

/** Extrai a lista de um envelope `{ chave: [...] }`, `{ data: { chave } }`, `{ data: [...] }` ou array. */
export function listaDe(payload: unknown, chaves: readonly string[]): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return null;
  for (const chave of chaves) if (Array.isArray(payload[chave])) return payload[chave] as unknown[];
  if (isRecord(payload.data)) {
    for (const chave of chaves) if (Array.isArray(payload.data[chave])) return payload.data[chave] as unknown[];
  }
  if (Array.isArray(payload.data)) return payload.data;
  return null;
}

/** Extrai um registro de `{ chave: {...} }`, `{ data: {...} }` ou o próprio objeto. */
export function registroDe(payload: unknown, chaves: readonly string[]): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  for (const chave of chaves) if (isRecord(payload[chave])) return payload[chave] as Record<string, unknown>;
  if (isRecord(payload.data)) return payload.data;
  return payload;
}

export function mapearLista<T>(lista: unknown[], normalizar: (item: unknown) => T | null): T[] {
  return lista.map(normalizar).filter((item): item is T => item !== null);
}

// ---------------------------------------------------------------------------
// Usuários & Papéis
// ---------------------------------------------------------------------------
export function normalizarUsuario(raw: unknown): UsuarioResponse | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id) ?? str(raw.userId);
  const nome = str(raw.nome);
  if (!id || !nome) return null;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    nome,
    telefoneWhatsapp: str(raw.telefoneWhatsapp) ?? str(raw.telefone) ?? "",
    email: strOuNull(raw.email),
    ativo: bool(raw.ativo) ?? true,
    authUserId: strOuNull(raw.authUserId),
    criadoEm: str(raw.criadoEm) ?? new Date(0).toISOString(),
  };
}

export function normalizarPapel(raw: unknown): PapelResponse | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id) ?? str(raw.papelId);
  const nome = str(raw.nome);
  const nivelPermissao = nivel(raw.nivelPermissao);
  if (!id || !nome || nivelPermissao === null) return null;
  const ids = (valor: unknown) =>
    Array.isArray(valor) ? valor.filter((item): item is string => typeof item === "string") : [];
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    nome,
    nivelPermissao,
    unidadeIds: ids(raw.unidadeIds),
    centroCustoIds: ids(raw.centroCustoIds),
  };
}

export function normalizarUsuarioComPapeis(raw: unknown): UsuarioComPapeis | null {
  const base = normalizarUsuario(raw);
  if (!base || !isRecord(raw)) return null;
  const papeis = Array.isArray(raw.papeis) ? mapearLista(raw.papeis, normalizarPapel) : [];
  const maxInformado = nivel(raw.maxNivelPermissao);
  const maxCalculado = papeis.reduce<NivelPermissao | null>(
    (maior, papel) => (maior === null || papel.nivelPermissao > maior ? papel.nivelPermissao : maior),
    null,
  );
  return { ...base, papeis, maxNivelPermissao: maxInformado ?? maxCalculado };
}

// ---------------------------------------------------------------------------
// Carteiras e Grupos WhatsApp
// ---------------------------------------------------------------------------
export function normalizarCarteiraDetalhada(raw: unknown): CarteiraDetalhada | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const targetOrganizationId = str(raw.targetOrganizationId);
  const nivelPermissao = nivel(raw.nivelPermissao);
  if (!id || !targetOrganizationId || nivelPermissao === null) return null;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    usuarioId: str(raw.usuarioId) ?? str(raw.userId) ?? "",
    usuarioNome: str(raw.usuarioNome) ?? str(raw.userNome) ?? "Usuário",
    targetOrganizationId,
    targetOrganizationNome: str(raw.targetOrganizationNome) ?? targetOrganizationId,
    targetOrganizationSlug: str(raw.targetOrganizationSlug) ?? "",
    nivelPermissao,
  };
}

export function normalizarGrupoWhatsapp(raw: unknown): GrupoWhatsappView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const wahaGroupId = str(raw.wahaGroupId);
  if (!id || !wahaGroupId) return null;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    unidadeId: strOuNull(raw.unidadeId),
    wahaGroupId,
    nome: str(raw.nome) ?? wahaGroupId,
    sessionId: str(raw.sessionId) ?? str(raw.sessionName) ?? "",
    ativo: bool(raw.ativo) ?? true,
  };
}

// ---------------------------------------------------------------------------
// Concessões — teste de conexão
// ---------------------------------------------------------------------------
export function normalizarTesteConexao(raw: unknown, agoraIso: string): TestarConexaoResponse | null {
  const registro = registroDe(raw, ["teste", "resultado"]);
  if (!registro || typeof registro.ok !== "boolean") return null;
  return {
    ok: registro.ok,
    latencyMs: inteiroNaoNegativo(registro.latencyMs),
    statusCode: num(registro.statusCode) ?? null,
    mensagem: str(registro.mensagem) ?? str(registro.message) ?? (registro.ok ? "Conexão OK." : "Falha na conexão."),
    testadoEm: str(registro.testadoEm) ?? agoraIso,
    ...(typeof registro.requiresOAuth === "boolean" ? { requiresOAuth: registro.requiresOAuth } : {}),
  };
}

// ---------------------------------------------------------------------------
// Provedores de IA (cofre Cross-Model)
// ---------------------------------------------------------------------------
export function normalizarProvedorLlm(raw: unknown): ProvedorLlmResponse | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const prov = provider(raw.provider);
  if (!id || !prov) return null;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    provider: prov,
    nome: str(raw.nome) ?? LLM_PROVIDER_LABELS[prov],
    baseUrl: strOuNull(raw.baseUrl),
    ativo: bool(raw.ativo) ?? true,
    hasKey: bool(raw.hasKey) ?? false,
    keyHint: strOuNull(raw.keyHint),
    ultimoTesteEm: strOuNull(raw.ultimoTesteEm),
    ultimoTesteStatus: strOuNull(raw.ultimoTesteStatus),
    criadoEm: str(raw.criadoEm) ?? new Date(0).toISOString(),
    atualizadoEm: str(raw.atualizadoEm) ?? str(raw.criadoEm) ?? new Date(0).toISOString(),
  };
}

function normalizarProvedorStatus(raw: unknown): ProvedorLlmStatus | null {
  if (!isRecord(raw)) return null;
  const prov = provider(raw.provider);
  if (!prov) return null;
  const registro = normalizarProvedorLlm(raw.registro);
  const origemValor = origem(raw.origem);
  return {
    provider: prov,
    label: str(raw.label) ?? LLM_PROVIDER_LABELS[prov],
    origem: origemValor,
    configurado: bool(raw.configurado) ?? origemValor !== "ausente",
    ativo: bool(raw.ativo) ?? (registro ? registro.ativo : origemValor !== "ausente"),
    registro,
  };
}

/** Sempre devolve os 4 provedores (na ordem canônica), mesmo que o servidor omita algum. */
export function normalizarListaProvedores(raw: unknown): ListProvedoresLlmResponse | null {
  if (!isRecord(raw)) return null;
  const lista = listaDe(raw, ["provedores", "providers"]);
  if (!lista) return null;
  const porProvider = new Map(mapearLista(lista, normalizarProvedorStatus).map((item) => [item.provider, item]));
  const provedores = LLM_PROVIDERS.map(
    (prov): ProvedorLlmStatus =>
      porProvider.get(prov) ?? {
        provider: prov,
        label: LLM_PROVIDER_LABELS[prov],
        origem: "ausente",
        configurado: false,
        ativo: false,
        registro: null,
      },
  );
  const familiasInformadas = Array.isArray(raw.familiasAtivas)
    ? raw.familiasAtivas.map(provider).filter((item): item is LlmProvider => item !== null)
    : null;
  const familiasAtivas =
    familiasInformadas ?? provedores.filter((item) => item.configurado && item.ativo).map((item) => item.provider);
  return {
    provedores,
    familiasAtivas,
    auditoriaCrossModelPronta: bool(raw.auditoriaCrossModelPronta) ?? familiasAtivas.length >= 2,
    executorModel: str(raw.executorModel) ?? "—",
    auditorModel: str(raw.auditorModel) ?? "—",
  };
}

export function normalizarTesteProvedor(
  raw: unknown,
  prov: LlmProvider,
  agoraIso: string,
): TestarProvedorLlmResponse | null {
  const registro = registroDe(raw, ["teste", "resultado"]);
  if (!registro || typeof registro.ok !== "boolean") return null;
  const amostra = Array.isArray(registro.modelsSample)
    ? registro.modelsSample.filter((item): item is string => typeof item === "string")
    : undefined;
  return {
    ok: registro.ok,
    provider: provider(registro.provider) ?? prov,
    origem: origem(registro.origem),
    latencyMs: inteiroNaoNegativo(registro.latencyMs),
    statusCode: num(registro.statusCode) ?? null,
    ...(amostra ? { modelsSample: amostra } : {}),
    mensagem: str(registro.mensagem) ?? (registro.ok ? "Provedor respondeu." : "Provedor não respondeu."),
    testadoEm: str(registro.testadoEm) ?? agoraIso,
  };
}

// ---------------------------------------------------------------------------
// Rotinas (agendamentos)
// ---------------------------------------------------------------------------
export function normalizarAgendamento(raw: unknown): AgendamentoResponse | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const agentId = str(raw.agentId);
  const cronExpr = str(raw.cronExpr) ?? str(raw.cron);
  if (!id || !agentId || !cronExpr) return null;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    agentId,
    sopId: strOuNull(raw.sopId),
    cronExpr,
    timezone: str(raw.timezone) ?? "America/Sao_Paulo",
    payload: isRecord(raw.payload) ? raw.payload : {},
    ativo: bool(raw.ativo) ?? true,
    ultimaExecucaoEm: strOuNull(raw.ultimaExecucaoEm),
  };
}

export function normalizarExecucao(
  raw: unknown,
  anterior: AgendamentoResponse | undefined,
  agoraIso: string,
): ExecutarAgendamentoResponse | null {
  if (!isRecord(raw)) return null;
  const agendamento = normalizarAgendamento(raw.agendamento) ?? anterior;
  if (!agendamento || typeof raw.ok !== "boolean") return null;
  const erro = str(raw.erro) ?? str(raw.error);
  return {
    ok: raw.ok,
    agendamento,
    correlationId: str(raw.correlationId) ?? "—",
    texto: typeof raw.texto === "string" ? raw.texto : typeof raw.text === "string" ? raw.text : "",
    latencyMs: inteiroNaoNegativo(raw.latencyMs),
    executadoEm: str(raw.executadoEm) ?? agoraIso,
    ...(erro ? { erro } : {}),
  };
}

// ---------------------------------------------------------------------------
// Auditoria
// ---------------------------------------------------------------------------
export function normalizarAuditLog(raw: unknown): AuditLogView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const eventType = str(raw.eventType);
  if (!id || !eventType) return null;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    correlationId: str(raw.correlationId) ?? "",
    userId: strOuNull(raw.userId),
    agentId: strOuNull(raw.agentId),
    sopId: strOuNull(raw.sopId),
    eventType,
    payload: isRecord(raw.payload) ? raw.payload : {},
    criadoEm: str(raw.criadoEm) ?? new Date(0).toISOString(),
  };
}

function contagens<K extends string>(valor: unknown, chave: K): Array<Record<K, string> & { total: number }> {
  if (!Array.isArray(valor)) return [];
  return valor
    .filter(isRecord)
    .map((item) => ({ [chave]: str(item[chave]) ?? "", total: inteiroNaoNegativo(item.total) }) as Record<K, string> & {
      total: number;
    })
    .filter((item) => item[chave].length > 0);
}

export function normalizarMetricasAuditoria(raw: unknown, agoraIso: string): MetricasAuditoriaResponse | null {
  const registro = registroDe(raw, ["metricas"]);
  if (!registro || num(registro.totalEventos) === undefined) return null;
  const guardrails = isRecord(registro.guardrails) ? registro.guardrails : {};
  const telas = isRecord(registro.telasVermelhas) ? registro.telasVermelhas : {};
  return {
    organizationId: str(registro.organizationId) ?? "",
    totalEventos: inteiroNaoNegativo(registro.totalEventos),
    porEventType: contagens(registro.porEventType, "eventType"),
    porAgente: contagens(registro.porAgente, "agentId"),
    guardrails: {
      total: inteiroNaoNegativo(guardrails.total),
      porTipo: contagens(guardrails.porTipo, "eventType"),
    },
    telasVermelhas: {
      abertas: inteiroNaoNegativo(telas.abertas),
      aprovadas: inteiroNaoNegativo(telas.aprovadas),
      rejeitadas: inteiroNaoNegativo(telas.rejeitadas),
    },
    ultimos7Dias: contagens(registro.ultimos7Dias, "dia"),
    geradoEm: str(registro.geradoEm) ?? agoraIso,
  };
}

// ---------------------------------------------------------------------------
// Perfil do operador (Supabase Auth → usuarios)
// ---------------------------------------------------------------------------
export function normalizarAuthMe(raw: unknown): AuthMeResponse | null {
  if (!isRecord(raw)) return null;
  const authUserId = str(raw.authUserId);
  if (!authUserId) return null;
  const organizacoes = Array.isArray(raw.organizacoes)
    ? raw.organizacoes.filter(isRecord).flatMap((org) => {
        const id = str(org.id);
        const nivelOrg = nivel(org.nivelPermissao);
        const tipo: "interna" | "cliente" | null =
          org.tipo === "interna" ? "interna" : org.tipo === "cliente" ? "cliente" : null;
        if (!id || nivelOrg === null || !tipo) return [];
        return [
          {
            id,
            slug: str(org.slug) ?? "",
            nome: str(org.nome) ?? id,
            tipo,
            nivelPermissao: nivelOrg,
            via:
              org.via === "carteira"
                ? ("carteira" as const)
                : org.via === "nivel4"
                  ? ("nivel4" as const)
                  : ("propria" as const),
          },
        ];
      })
    : [];
  return {
    authUserId,
    email: strOuNull(raw.email),
    usuario: normalizarUsuario(raw.usuario),
    organizacoes,
    maxNivelPermissao: nivel(raw.maxNivelPermissao),
    vinculadoAgora: bool(raw.vinculadoAgora) ?? false,
    acessoAdmin: bool(raw.acessoAdmin) ?? false,
  };
}
