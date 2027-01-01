/**
 * Normalizadores tolerantes das respostas da API de Administração (migration 0003).
 *
 * Seguem o mesmo princípio de `api.ts`: aceitam variações de envelope (`{ usuarios }`,
 * `{ data: [...] }`, array puro) e descartam registros sem os campos essenciais, sem
 * exigir UUIDs estritos (seeds locais usam IDs determinísticos). Nenhum normalizador
 * repassa segredo (as chaves da Central de IA chegam apenas como `hasKey`/`keyHint`).
 */
import {
  ContagensExecucaoSchema,
  mascararTexto,
  UltimaOcorrenciaSchema,
  type AgendamentoResponse,
  type AuthMeResponse,
  type CarteiraDetalhada,
  type ExecutarAgendamentoResponse,
  type MetricasAuditoriaResponse,
  type NivelPermissao,
  type PapelResponse,
  type PreviaAgendamentoResponse,
  type SimularAgendamentoResponse,
  type TestarConexaoResponse,
  type UsuarioComPapeis,
  type UsuarioResponse,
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
// Rotinas (agendamentos)
// ---------------------------------------------------------------------------
/** Falha fechada: modo desconhecido vira `bloqueada`; sem `versao` vira `""`, que não libera. */
export function normalizarAgendamento(raw: unknown): AgendamentoResponse | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const agentId = str(raw.agentId);
  const cronExpr = str(raw.cronExpr) ?? str(raw.cron);
  if (!id || !agentId || !cronExpr) return null;
  const ultimaOcorrencia = UltimaOcorrenciaSchema.safeParse(raw.ultimaOcorrencia).data;
  return {
    id,
    organizationId: str(raw.organizationId) ?? "",
    agentId,
    sopId: strOuNull(raw.sopId),
    cronExpr,
    timezone: str(raw.timezone) ?? "America/Sao_Paulo",
    payload: isRecord(raw.payload) ? raw.payload : {},
    ativo: bool(raw.ativo) ?? true,
    modoEnvio: raw.modoEnvio === "real" || raw.modoEnvio === "simulacao" ? raw.modoEnvio : "bloqueada",
    ultimaExecucaoEm: strOuNull(raw.ultimaExecucaoEm),
    versao: str(raw.versao) ?? "",
    ...(ultimaOcorrencia ? { ultimaOcorrencia } : {}),
  };
}

/**
 * Prévia de uma Rotina. Uma mensagem fora do formato invalida a prévia inteira: mostrar só
 * parte dela faria a pessoa liberar sem ter visto tudo.
 */
export function normalizarPrevia(raw: unknown): PreviaAgendamentoResponse | null {
  if (!isRecord(raw) || typeof raw.ok !== "boolean" || !Array.isArray(raw.mensagens)) return null;
  const mensagens: PreviaAgendamentoResponse["mensagens"] = [];
  for (const item of raw.mensagens as unknown[]) {
    if (!isRecord(item) || typeof item.texto !== "string") return null;
    const para = str(item.para);
    if (!para || (item.canal !== "grupo" && item.canal !== "privado")) return null;
    // O servidor já manda mascarado; aqui é a segunda barreira antes da tela.
    mensagens.push({ para: mascararTexto(para), titulo: strOuNull(item.titulo), canal: item.canal, texto: item.texto });
  }
  // Quem fica para o próximo horário faz parte do que a pessoa revisa: contagem ilegível também invalida.
  const adiadas = raw.adiadas ?? 0;
  if (typeof adiadas !== "number" || !Number.isSafeInteger(adiadas) || adiadas < 0) return null;
  // Quem não recebe também faz parte da revisão: aviso ilegível invalida a prévia.
  const avisos = raw.avisos ?? [];
  if (!Array.isArray(avisos) || !avisos.every((a): a is string => typeof a === "string")) return null;
  const erro = str(raw.erro);
  return {
    ok: raw.ok,
    versao: str(raw.versao) ?? "",
    correlationId: str(raw.correlationId) ?? "",
    mensagens,
    ...(typeof raw.adiadas === "number" ? { adiadas } : {}),
    ...(avisos.length > 0 ? { avisos: avisos.map((a) => mascararTexto(a)) } : {}),
    resumo: strOuNull(raw.resumo),
    ...(erro ? { erro } : {}),
  };
}

/** Simulação: só contagens. Qualquer outro campo da resposta é descartado. */
export function normalizarSimulacaoRotina(raw: unknown): SimularAgendamentoResponse | null {
  if (!isRecord(raw) || typeof raw.ok !== "boolean") return null;
  const mensagens = num(raw.mensagens);
  const caracteres = num(raw.caracteres);
  if (mensagens === undefined || caracteres === undefined) return null;
  const erro = str(raw.erro);
  return {
    ok: raw.ok,
    versao: str(raw.versao) ?? "",
    correlationId: str(raw.correlationId) ?? "",
    mensagens,
    caracteres,
    ...(erro ? { erro } : {}),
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
  const contagens = ContagensExecucaoSchema.safeParse(raw.contagens).data;
  return {
    ok: raw.ok,
    ...(contagens ? { contagens } : {}),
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
