/**
 * API de Administração completa (migrations 0003 e 0004) — montada sob `/api/admin` (Bearer).
 *
 * Organizações e Unidades (CRUD completo, com exclusão em cascata protegida), Usuários &
 * Papéis, Carteiras, Grupos WhatsApp, Sessões WAHA (registro/remoção no canal em tempo
 * real), Concessões (edição, exclusão e teste de conexão), Provedores de IA (cofre
 * Cross-Model), Rotinas (agendamentos), Auditoria (filtros e métricas) e perfil do
 * operador autenticado.
 *
 * Regra de ouro: nenhuma resposta, log ou audit log carrega segredo em texto puro.
 */
import type { Context, Hono } from "hono";
import {
  GovernanceError,
  maxNivelDosPapeis,
  type AgendamentoOrgRecord,
  type AuditLogRecord,
  type CarteiraDetalhadaRecord,
  type CarteiraRecord,
  type GrupoWhatsappRecord,
  type OrganizacaoRecord,
  type PapelRecord,
  type ProvedorLlmRecord,
  type SessaoWahaRecord,
  type UnidadeRecord,
  type UsuarioRecord,
} from "@maxima/governance-db";
import {
  AtribuirPapelRequestSchema,
  AtualizarWhatsappConversaRequestSchema,
  AuthMeQuerySchema,
  CreateAgendamentoRequestSchema,
  CreateCarteiraRequestSchema,
  CreateGrupoWhatsappRequestSchema,
  CreatePapelRequestSchema,
  CreateSessaoWahaRequestSchema,
  CreateUsuarioRequestSchema,
  LLM_PROVIDER_LABELS,
  LLM_PROVIDERS,
  LlmProviderSchema,
  McpOAuthCallbackRequestSchema,
  McpOAuthStartRequestSchema,
  RequestPairingCodeRequestSchema,
  ResponderWhatsappConversaRequestSchema,
  TestarEnvioWhatsappRequestSchema,
  UnidadeTipoSchema,
  UpdateAgendamentoRequestSchema,
  UpdateCarteiraRequestSchema,
  UpdateConcessaoRequestSchema,
  UpdateGrupoWhatsappRequestSchema,
  UpdateOrganizacaoRequestSchema,
  UpdatePapelRequestSchema,
  UpdateSessaoWahaRequestSchema,
  UpdateUnidadeRequestSchema,
  UpdateUsuarioRequestSchema,
  UpsertProvedorLlmRequestSchema,
  type AgendamentoResponse,
  type AuthMeResponse,
  type CarteiraDetalhada,
  type ExecutarAgendamentoResponse,
  type ListProvedoresLlmResponse,
  type LlmProvider,
  type MetricasAuditoriaResponse,
  type NivelPermissao,
  type ProvedorLlmResponse,
  type ProvedorLlmStatus,
  type UsuarioComPapeis,
  type UsuarioResponse,
} from "@maxima/shared-types";
import { z } from "zod";
import { redactSecrets } from "../env.js";
import {
  completeMcpOAuthCallback,
  disconnectMcpOAuth,
  refreshMcpOAuthIfNeeded,
  startMcpOAuthFlow,
} from "./mcp-oauth.js";
import type { MaximaRuntime } from "../runtime.js";
import { CronParseError, parseCron } from "../scheduler/cron-dispatcher.js";
import { probeConcessao, probeProvedorLlm, type FetchLike, type LookupLike } from "./probes.js";

export interface ProductAdminOptions {
  /** `fetch` usado pelos testes de conexão (injetável nos testes — sem rede). */
  fetch?: FetchLike;
  /** Resolução DNS do guarda anti-SSRF (injetável nos testes). */
  lookup?: LookupLike;
  now?: () => Date;
}

type BodyReader = <T extends z.ZodType>(c: Context, schema: T) => Promise<z.infer<T>>;

const ADMIN_TZ = "America/Sao_Paulo";
const AUDIT_LIMIT_DEFAULT = 100;
const AUDIT_LIMIT_MAX = 500;
const AUDIT_FETCH_MAX = 1000;

// ---------------------------------------------------------------------------
// Mapeadores (campos explícitos — nada além do contrato sai na resposta)
// ---------------------------------------------------------------------------
function toOrganizacao(o: OrganizacaoRecord) {
  return {
    id: o.id,
    slug: o.slug,
    nome: o.nome,
    tipo: o.tipo,
    ativa: o.ativa,
    parametrosMetodologia: o.parametrosMetodologia ?? {},
    criadoEm: o.criadoEm,
  };
}

function toUnidade(u: UnidadeRecord) {
  return { id: u.id, organizationId: u.organizationId, nome: u.nome, tipo: u.tipo, ativa: u.ativa, criadoEm: u.criadoEm };
}

function toGrupo(g: GrupoWhatsappRecord) {
  return {
    id: g.id,
    organizationId: g.organizationId,
    unidadeId: g.unidadeId,
    wahaGroupId: g.wahaGroupId,
    nome: g.nome,
    sessionId: g.sessionId,
    ativo: g.ativo,
  };
}

function toSessao(s: SessaoWahaRecord) {
  return {
    id: s.id,
    organizationId: s.organizationId,
    sessionName: s.sessionName,
    riskProfile: s.riskProfile,
    status: s.status,
    ultimoEventoEm: s.ultimoEventoEm,
    phoneNumber: s.phoneNumber,
    pushName: s.pushName,
    driver: s.driver,
    lastError: s.lastError,
  };
}

function toUsuario(u: UsuarioRecord): UsuarioResponse {
  return {
    id: u.id,
    organizationId: u.organizationId,
    nome: u.nome,
    telefoneWhatsapp: u.telefoneWhatsapp,
    email: u.email,
    ativo: u.ativo,
    authUserId: u.authUserId ?? null,
    criadoEm: u.criadoEm,
  };
}

function toPapel(p: PapelRecord) {
  return {
    id: p.id,
    organizationId: p.organizationId,
    nome: p.nome,
    nivelPermissao: p.nivelPermissao,
    unidadeIds: p.unidadeIds,
    centroCustoIds: p.centroCustoIds,
  };
}

function toCarteira(c: CarteiraDetalhadaRecord): CarteiraDetalhada {
  return {
    id: c.id,
    organizationId: c.organizationId,
    usuarioId: c.usuarioId,
    usuarioNome: c.usuarioNome,
    targetOrganizationId: c.targetOrganizationId,
    targetOrganizationNome: c.targetOrganizationNome,
    targetOrganizationSlug: c.targetOrganizationSlug,
    nivelPermissao: c.nivelPermissao,
  };
}

function toCarteiraBasica(c: CarteiraRecord) {
  return {
    id: c.id,
    organizationId: c.organizationId,
    usuarioId: c.usuarioId,
    targetOrganizationId: c.targetOrganizationId,
    nivelPermissao: c.nivelPermissao,
  };
}

function toProvedor(p: ProvedorLlmRecord): ProvedorLlmResponse {
  return {
    id: p.id,
    organizationId: p.organizationId,
    provider: p.provider,
    nome: p.nome,
    baseUrl: p.baseUrl,
    ativo: p.ativo,
    hasKey: p.hasKey,
    keyHint: p.keyHint,
    ultimoTesteEm: p.ultimoTesteEm,
    ultimoTesteStatus: p.ultimoTesteStatus,
    criadoEm: p.criadoEm,
    atualizadoEm: p.atualizadoEm,
  };
}

function toAgendamento(a: AgendamentoOrgRecord): AgendamentoResponse {
  return {
    id: a.id,
    organizationId: a.organizationId,
    agentId: a.agentId,
    sopId: a.sopId,
    cronExpr: a.cronExpr,
    timezone: a.timezone,
    payload: a.payload ?? {},
    ativo: a.ativo,
    ultimaExecucaoEm: a.ultimaExecucaoEm,
  };
}

/** Dia `YYYY-MM-DD` no fuso informado. */
export function dayKey(date: Date, timeZone = ADMIN_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** Eventos de guardrail (bloqueios/negações) efetivamente emitidos pelo runtime. */
export function isGuardrailEvent(eventType: string): boolean {
  return (
    eventType.startsWith("guardrail.") ||
    eventType.startsWith("rbac.") ||
    eventType.includes("prompt_injection") ||
    eventType.includes("anti_alucinacao") ||
    eventType === "mensagem.bloqueado" ||
    eventType === "mensagem.negado" ||
    eventType === "mensagem.nao_autorizado"
  );
}

function maxNivel(niveis: readonly NivelPermissao[]): NivelPermissao | null {
  return niveis.length === 0 ? null : (Math.max(...niveis) as NivelPermissao);
}

function matchesQuery(log: AuditLogRecord, q: string): boolean {
  const hay = `${log.eventType} ${log.agentId ?? ""} ${log.correlationId} ${log.sopId ?? ""} ${JSON.stringify(log.payload ?? {})}`.toLowerCase();
  return hay.includes(q);
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------
export function registerProductAdminRoutes(admin: Hono, runtime: MaximaRuntime, body: BodyReader, options: ProductAdminOptions = {}): void {
  const { store } = runtime;
  const manager = runtime.agentManager;
  const now = options.now ?? (() => new Date());
  const probeDeps = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.lookup ? { lookup: options.lookup } : {}),
    now,
  };

  async function requireOrg(orgId: string): Promise<OrganizacaoRecord> {
    const org = await store.getOrganizacao(orgId).catch((error: unknown) => {
      if (error instanceof GovernanceError && error.code === "ENTRADA_INVALIDA") return null;
      throw error;
    });
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    return org;
  }

  // -------------------------------------------------------------------------
  // Organizações (todas as do GovernanceStore) — CRUD completo
  // -------------------------------------------------------------------------
  admin.get("/organizacoes", async (c) => {
    const organizacoes = await store.listAllOrganizacoes();
    for (const org of organizacoes) runtime.registerOrganization(org.id);
    return c.json({ organizacoes });
  });
  admin.post("/organizacoes", async (c) => {
    const input = await body(
      c,
      z.object({
        id: z.string().uuid().optional(),
        slug: z.string(),
        nome: z.string(),
        // Toda Organização nova é cliente; `interna` só serve para o bootstrap de uma base vazia.
        tipo: z.enum(["interna", "cliente"]).default("cliente"),
        parametrosMetodologia: z.record(z.string(), z.unknown()).optional(),
      }),
    );
    if (input.tipo === "interna") {
      const organizacoes = await store.listAllOrganizacoes();
      if (organizacoes.some((org) => org.tipo === "interna")) {
        throw new GovernanceError(
          "ORGANIZACAO_INTERNA_UNICA",
          "A Máxima já é a Organização interna da plataforma: toda Organização nova é cliente.",
        );
      }
    }
    const org = await store.createOrganizacao(input);
    runtime.registerOrganization(org.id);
    return c.json(toOrganizacao(org), 201);
  });
  admin.get("/organizacoes/:orgId", async (c) => c.json(toOrganizacao(await requireOrg(c.req.param("orgId")))));
  admin.put("/organizacoes/:orgId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateOrganizacaoRequestSchema);
    await requireOrg(orgId);
    // `interna` com `ativa: false` => ORGANIZACAO_INTERNA_PROTEGIDA (422), aplicado pelo store.
    const org = await store.updateOrganizacao(orgId, input);
    // Parâmetros da Metodologia/estado podem alterar o grafo efetivo: reconstrói sob demanda.
    manager.invalidate(orgId);
    return c.json(toOrganizacao(org));
  });
  admin.delete("/organizacoes/:orgId", async (c) => {
    const orgId = c.req.param("orgId");
    const alvo = await requireOrg(orgId);
    const sessoes = await store.listSessoesWaha(orgId);
    // `interna` => 422; `cliente` => remove em cascata preservando `audit_logs` imutável.
    const resultado = await store.deleteOrganizacao(orgId);
    for (const s of sessoes) runtime.unregisterWhatsappSession(s.sessionName);
    runtime.unregisterOrganization(orgId);
    // Best-effort: a trilha da exclusão vai para a Organização interna (a própria deixou de existir).
    try {
      const interna = (await store.listAllOrganizacoes()).find((o) => o.tipo === "interna" && o.id !== orgId);
      if (interna) {
        await store.appendAuditLog(interna.id, {
          correlationId: `admin:organizacao-excluida:${orgId}:${Date.now()}`,
          eventType: "organizacao.excluida",
          payload: { organizationId: orgId, slug: alvo.slug, nome: alvo.nome, removidos: resultado.removidos },
        });
      }
    } catch (error) {
      console.warn(
        `[maxima] falha ao auditar a exclusão da Organização ${orgId}: ${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`,
      );
    }
    return c.json({ ok: true, ...resultado });
  });

  // -------------------------------------------------------------------------
  // Unidades
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/unidades", async (c) => c.json({ unidades: await store.listUnidades(c.req.param("orgId")) }));
  admin.post("/organizacoes/:orgId/unidades", async (c) => {
    const input = await body(c, z.object({ nome: z.string(), tipo: UnidadeTipoSchema }));
    return c.json(await store.createUnidade(c.req.param("orgId"), input), 201);
  });
  admin.put("/organizacoes/:orgId/unidades/:unidadeId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateUnidadeRequestSchema);
    await requireOrg(orgId);
    return c.json(toUnidade(await store.updateUnidade(orgId, c.req.param("unidadeId"), input)));
  });
  admin.delete("/organizacoes/:orgId/unidades/:unidadeId", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    // Referenciada por grupo WhatsApp ou por escopo de Papel => CONFLITO (409).
    await store.deleteUnidade(orgId, c.req.param("unidadeId"));
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Usuários & Papéis
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/usuarios", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    const usuarios = await store.listUsuarios(orgId);
    const out: UsuarioComPapeis[] = await Promise.all(
      usuarios.map(async (u) => {
        const papeis = await store.listPapeisDoUsuario(orgId, u.id);
        return { ...toUsuario(u), papeis: papeis.map(toPapel), maxNivelPermissao: papeis.length ? maxNivelDosPapeis(papeis) : null };
      }),
    );
    return c.json({ usuarios: out });
  });
  admin.post("/organizacoes/:orgId/usuarios", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, CreateUsuarioRequestSchema);
    await requireOrg(orgId);
    return c.json(toUsuario(await store.createUsuario(orgId, input)), 201);
  });
  admin.put("/organizacoes/:orgId/usuarios/:userId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateUsuarioRequestSchema);
    await requireOrg(orgId);
    return c.json(toUsuario(await store.updateUsuario(orgId, c.req.param("userId"), input)));
  });
  admin.delete("/organizacoes/:orgId/usuarios/:userId", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    // Cascata: `usuario_papeis` e Carteiras do usuário.
    await store.deleteUsuario(orgId, c.req.param("userId"));
    return c.json({ ok: true });
  });
  admin.get("/organizacoes/:orgId/usuarios/:userId/papeis", async (c) =>
    c.json({ papeis: (await store.listPapeisDoUsuario(c.req.param("orgId"), c.req.param("userId"))).map(toPapel) }),
  );
  admin.post("/organizacoes/:orgId/usuarios/:userId/papeis", async (c) => {
    const input = await body(c, AtribuirPapelRequestSchema);
    return c.json(await store.atribuirPapel(c.req.param("orgId"), c.req.param("userId"), input.papelId), 201);
  });
  admin.delete("/organizacoes/:orgId/usuarios/:userId/papeis/:papelId", async (c) => {
    await store.revogarPapel(c.req.param("orgId"), c.req.param("userId"), c.req.param("papelId"));
    return c.json({ ok: true });
  });
  admin.get("/organizacoes/:orgId/usuarios/:userId/carteira", async (c) =>
    c.json({ carteira: await store.listCarteiraDoUsuario(c.req.param("orgId"), c.req.param("userId")) }),
  );

  admin.get("/organizacoes/:orgId/papeis", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    return c.json({ papeis: (await store.listPapeis(orgId)).map(toPapel) });
  });
  admin.post("/organizacoes/:orgId/papeis", async (c) => {
    const input = await body(c, CreatePapelRequestSchema);
    return c.json(toPapel(await store.createPapel(c.req.param("orgId"), input)), 201);
  });
  admin.put("/organizacoes/:orgId/papeis/:papelId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdatePapelRequestSchema);
    await requireOrg(orgId);
    return c.json(toPapel(await store.updatePapel(orgId, c.req.param("papelId"), input)));
  });
  admin.delete("/organizacoes/:orgId/papeis/:papelId", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    // Cascata: `usuario_papeis`.
    await store.deletePapel(orgId, c.req.param("papelId"));
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Carteiras (orgId = Organização interna)
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/carteiras", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    return c.json({ carteiras: (await store.listCarteirasDaOrg(orgId)).map(toCarteira) });
  });
  admin.post("/organizacoes/:orgId/carteiras", async (c) => {
    const input = await body(c, CreateCarteiraRequestSchema);
    const carteira = await store.createCarteira(c.req.param("orgId"), input);
    runtime.registerOrganization(input.targetOrganizationId);
    return c.json(carteira, 201);
  });
  admin.put("/organizacoes/:orgId/carteiras/:carteiraId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateCarteiraRequestSchema);
    await requireOrg(orgId);
    const carteira = await store.updateCarteira(orgId, c.req.param("carteiraId"), input.nivelPermissao);
    const detalhada = (await store.listCarteirasDaOrg(orgId)).find((x) => x.id === carteira.id);
    return c.json(detalhada ? toCarteira(detalhada) : toCarteiraBasica(carteira));
  });
  admin.delete("/organizacoes/:orgId/carteiras/:carteiraId", async (c) => {
    await store.deleteCarteira(c.req.param("orgId"), c.req.param("carteiraId"));
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Grupos WhatsApp
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/grupos", async (c) => c.json({ grupos: await store.listGruposWhatsapp(c.req.param("orgId")) }));
  admin.post("/organizacoes/:orgId/grupos", async (c) => {
    const input = await body(c, CreateGrupoWhatsappRequestSchema);
    return c.json(await store.registrarGrupoWhatsapp(c.req.param("orgId"), input), 201);
  });
  admin.put("/organizacoes/:orgId/grupos/:grupoId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateGrupoWhatsappRequestSchema);
    await requireOrg(orgId);
    return c.json(toGrupo(await store.updateGrupoWhatsapp(orgId, c.req.param("grupoId"), input)));
  });
  admin.delete("/organizacoes/:orgId/grupos/:grupoId", async (c) => {
    await store.deleteGrupoWhatsapp(c.req.param("orgId"), c.req.param("grupoId"));
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Sessões WhatsApp (Evolution API v2 / WAHA Plus)
  // -------------------------------------------------------------------------
  const isRealWhatsappDriver =
    runtime.driver.driverKind === "evolution" || runtime.driver.driverKind === "waha";
  const activeDriverKind: "evolution" | "waha" =
    runtime.driver.driverKind === "waha" ? "waha" : "evolution";
  const webhookEnsureOpts = {
    ...(runtime.config.whatsapp.webhookPublicUrl ? { webhookUrl: runtime.config.whatsapp.webhookPublicUrl } : {}),
    ...(runtime.config.whatsapp.webhookSecret ? { webhookSecret: runtime.config.whatsapp.webhookSecret } : {}),
  };

  function enrichSessaoResponse(s: SessaoWahaRecord) {
    const pacing = runtime.channel.pacingPolicy.getConfig(s.riskProfile);
    return {
      ...toSessao(s),
      registradoNoCanal: runtime.channel.getRiskProfile(s.sessionName) === s.riskProfile,
      pacingMs: pacing.minDelayMs,
      hourlyLimit: pacing.maxMessagesPerMinute * 60,
      queueDepth: 0,
      sentLastHour: runtime.channel.getScheduledTimestamps(s.sessionName).length,
    };
  }

  async function requireOrgSessao(orgId: string, sessionName: string): Promise<SessaoWahaRecord> {
    const sessao = await store.findSessaoWahaByName(sessionName);
    if (!sessao || sessao.organizationId !== orgId) {
      throw new GovernanceError("NAO_ENCONTRADO", "Sessão WhatsApp não encontrada nesta Organização.");
    }
    return sessao;
  }

  admin.get("/organizacoes/:orgId/sessoes-waha", async (c) => {
    const orgId = c.req.param("orgId");
    const shouldSync = isRealWhatsappDriver && c.req.query("sync") !== "false";
    const sessoes = await store.listSessoesWaha(orgId);

    const sincronizadas = await Promise.all(
      sessoes.map(async (s) => {
        if (!shouldSync) return s;
        try {
          const snap = await runtime.driver.getSessionStatus(s.sessionName);
          if (snap.status === "UNKNOWN") return s;
          const changed =
            snap.status !== s.status ||
            (snap.phoneNumber !== undefined && snap.phoneNumber !== s.phoneNumber) ||
            (snap.pushName !== undefined && snap.pushName !== s.pushName) ||
            (snap.status === "WORKING" && s.lastError !== null);
          if (!changed) return s;
          const updated = await store.atualizarStatusSessaoWaha(s.sessionName, snap.status, new Date(snap.updatedAt), {
            ...(snap.phoneNumber !== undefined ? { phoneNumber: snap.phoneNumber } : {}),
            ...(snap.pushName !== undefined ? { pushName: snap.pushName } : {}),
            driver: activeDriverKind,
            ...(snap.status === "WORKING" ? { lastError: null } : {}),
          });
          return updated ?? s;
        } catch {
          return s;
        }
      }),
    );

    return c.json({
      sessoes: sincronizadas.map(enrichSessaoResponse),
      driver: runtime.driver.driverKind ?? "in-memory",
    });
  });

  admin.post("/organizacoes/:orgId/sessoes-waha", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, CreateSessaoWahaRequestSchema);
    await requireOrg(orgId);
    let sessao = await store.registrarSessaoWaha(orgId, { ...input, driver: activeDriverKind });
    const registradoNoCanal = runtime.registerWhatsappSession(sessao.sessionName, sessao.riskProfile);

    // Provisiona instância + webhook no gateway real (best-effort; erro fica registrado em lastError).
    if (isRealWhatsappDriver) {
      try {
        const started = await runtime.channel.ensureSession(sessao.sessionName, webhookEnsureOpts);
        const nextStatus = started.status === "UNKNOWN" ? "STARTING" : started.status;
        const updated = await store.atualizarStatusSessaoWaha(sessao.sessionName, nextStatus, now(), {
          driver: activeDriverKind,
          ...(started.phoneNumber !== undefined ? { phoneNumber: started.phoneNumber } : {}),
          ...(started.pushName !== undefined ? { pushName: started.pushName } : {}),
          lastError: null,
        });
        if (updated) sessao = updated;
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 480);
        const updated = await store
          .atualizarStatusSessaoWaha(sessao.sessionName, "FAILED", now(), { driver: activeDriverKind, lastError: msg })
          .catch(() => null);
        if (updated) sessao = updated;
      }
    }

    return c.json({ ...enrichSessaoResponse(sessao), registradoNoCanal }, 201);
  });

  admin.put("/organizacoes/:orgId/sessoes-waha/:sessionName", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    const input = await body(c, UpdateSessaoWahaRequestSchema);
    await requireOrg(orgId);
    // Sessão de outra Organização => NAO_ENCONTRADO (404), aplicado pelo store.
    const sessao = await store.updateSessaoWaha(orgId, sessionName, input);
    // Perfil de risco mudou (ou a sessão não estava no canal): re-registra em tempo real.
    if (runtime.channel.getRiskProfile(sessao.sessionName) !== sessao.riskProfile) {
      runtime.registerWhatsappSession(sessao.sessionName, sessao.riskProfile);
    }
    const registradoNoCanal = runtime.channel.getRiskProfile(sessao.sessionName) === sessao.riskProfile;
    return c.json({ ...enrichSessaoResponse(sessao), registradoNoCanal });
  });

  admin.delete("/organizacoes/:orgId/sessoes-waha/:sessionName", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    await requireOrg(orgId);
    // Outra Organização => 404; ainda usada por grupo WhatsApp => CONFLITO (409).
    await store.deleteSessaoWaha(orgId, sessionName);
    runtime.unregisterWhatsappSession(sessionName);
    if (isRealWhatsappDriver) {
      await runtime.channel.deleteSession(sessionName).catch(() => undefined);
    }
    return c.json({ ok: true });
  });

  admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/qr", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    const sessao = await requireOrgSessao(orgId, sessionName);

    // Garante registro no canal (serverless cold-start).
    if (runtime.channel.getRiskProfile(sessionName) !== sessao.riskProfile) {
      runtime.registerWhatsappSession(sessionName, sessao.riskProfile);
    }

    if (!isRealWhatsappDriver) {
      const real = await runtime.channel.requestQrCode(sessionName).catch(() => null);
      return c.json({
        sessionName,
        status: sessao.status,
        qrPayload: real ?? `2@MAXIMA-WAHA-GOWS::${sessionName}::${Date.now().toString(36)}`,
        expiraEmSegundos: 60,
      });
    }

    // Gateway real: cria/garante instância + webhook, checa se já está conectada, e busca QR real com retry curto.
    try {
      const ensured = await runtime.channel.ensureSession(sessionName, webhookEnsureOpts);
      if (ensured.status === "WORKING") {
        const updated = await store.atualizarStatusSessaoWaha(sessionName, "WORKING", now(), {
          driver: activeDriverKind,
          ...(ensured.phoneNumber !== undefined ? { phoneNumber: ensured.phoneNumber } : {}),
          ...(ensured.pushName !== undefined ? { pushName: ensured.pushName } : {}),
          lastError: null,
        });
        return c.json({
          sessionName,
          status: "WORKING",
          alreadyConnected: true,
          phoneNumber: updated?.phoneNumber ?? ensured.phoneNumber ?? null,
          pushName: updated?.pushName ?? ensured.pushName ?? null,
          qrPayload: null,
          expiraEmSegundos: 0,
        });
      }

      let qrPayload: string | null = ensured.qrCode ?? null;
      for (let attempt = 0; !qrPayload && attempt < 3; attempt += 1) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 1_500));
        const qrRes = await runtime.driver.getQrCode(sessionName).catch(() => null);
        if (qrRes?.qrCode) {
          qrPayload = qrRes.qrCode;
          break;
        }
        // Re-verifica se conectou durante a espera
        const snap = await runtime.driver.getSessionStatus(sessionName).catch(() => null);
        if (snap?.status === "WORKING") {
          await store.atualizarStatusSessaoWaha(sessionName, "WORKING", now(), {
            driver: activeDriverKind,
            ...(snap.phoneNumber !== undefined ? { phoneNumber: snap.phoneNumber } : {}),
            ...(snap.pushName !== undefined ? { pushName: snap.pushName } : {}),
            lastError: null,
          });
          return c.json({
            sessionName,
            status: "WORKING",
            alreadyConnected: true,
            phoneNumber: snap.phoneNumber ?? null,
            pushName: snap.pushName ?? null,
            qrPayload: null,
            expiraEmSegundos: 0,
          });
        }
      }

      if (!qrPayload) {
        throw new GovernanceError(
          "CONFLITO",
          "O gateway WhatsApp ainda não emitiu o QR Code para esta sessão. Tente novamente em alguns segundos.",
        );
      }

      await store.atualizarStatusSessaoWaha(sessionName, "SCAN_QR_CODE", now(), {
        driver: activeDriverKind,
        lastError: null,
      });

      return c.json({
        sessionName,
        status: "SCAN_QR_CODE",
        qrPayload,
        expiraEmSegundos: 45,
      });
    } catch (error) {
      if (error instanceof GovernanceError) throw error;
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      await store
        .atualizarStatusSessaoWaha(sessionName, "FAILED", now(), { driver: activeDriverKind, lastError: detalhe })
        .catch(() => undefined);
      return c.json(
        { error: "GATEWAY_WHATSAPP_ERRO", mensagem: `Falha ao gerar QR Code no gateway WhatsApp: ${detalhe}` },
        502,
      );
    }
  });

  admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/pairing-code", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    const sessao = await requireOrgSessao(orgId, sessionName);
    const input = await body(c, RequestPairingCodeRequestSchema);

    if (runtime.channel.getRiskProfile(sessionName) !== sessao.riskProfile) {
      runtime.registerWhatsappSession(sessionName, sessao.riskProfile);
    }

    try {
      if (isRealWhatsappDriver) {
        await runtime.channel.ensureSession(sessionName, webhookEnsureOpts);
      }
      const result = await runtime.channel.requestPairingCode(sessionName, input.phoneNumber);
      if (!result.pairingCode) {
        return c.json(
          {
            error: "PAIRING_CODE_INDISPONIVEL",
            mensagem: "O gateway não retornou um código de pareamento para este número. Use o QR Code ou verifique o DDD/DDI (ex.: 5511999999999).",
          },
          422,
        );
      }
      await store.atualizarStatusSessaoWaha(sessionName, "SCAN_QR_CODE", now(), {
        driver: activeDriverKind,
        lastError: null,
      });
      return c.json({
        sessionName,
        pairingCode: result.pairingCode,
        phoneNumber: result.phoneNumber,
        expiraEmSegundos: 60,
      });
    } catch (error) {
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      return c.json(
        { error: "GATEWAY_WHATSAPP_ERRO", mensagem: `Falha ao solicitar código de pareamento: ${detalhe}` },
        502,
      );
    }
  });

  admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/desconectar", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    await requireOrgSessao(orgId, sessionName);
    try {
      await runtime.channel.logoutSession(sessionName);
      const updated = await store.atualizarStatusSessaoWaha(sessionName, "STOPPED", now(), {
        phoneNumber: null,
        pushName: null,
        lastError: null,
      });
      await store.appendAuditLog(orgId, {
        correlationId: `admin:whatsapp-logout:${sessionName}:${Date.now()}`,
        eventType: "whatsapp.sessao_desconectada_manual",
        payload: { sessionName },
      });
      return c.json({ ok: true, sessao: updated ? enrichSessaoResponse(updated) : null });
    } catch (error) {
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      return c.json({ error: "GATEWAY_WHATSAPP_ERRO", mensagem: `Falha ao desconectar sessão: ${detalhe}` }, 502);
    }
  });

  admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/reiniciar", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    const sessao = await requireOrgSessao(orgId, sessionName);
    if (runtime.channel.getRiskProfile(sessionName) !== sessao.riskProfile) {
      runtime.registerWhatsappSession(sessionName, sessao.riskProfile);
    }
    try {
      const restarted = await runtime.channel.restartSession(sessionName);
      const status = restarted.status === "UNKNOWN" ? "STARTING" : restarted.status;
      const updated = await store.atualizarStatusSessaoWaha(sessionName, status, now(), {
        driver: activeDriverKind,
        ...(restarted.phoneNumber !== undefined ? { phoneNumber: restarted.phoneNumber } : {}),
        ...(restarted.pushName !== undefined ? { pushName: restarted.pushName } : {}),
        lastError: null,
      });
      return c.json({ ok: true, sessao: updated ? enrichSessaoResponse(updated) : null });
    } catch (error) {
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      return c.json({ error: "GATEWAY_WHATSAPP_ERRO", mensagem: `Falha ao reiniciar sessão: ${detalhe}` }, 502);
    }
  });

  admin.get("/organizacoes/:orgId/sessoes-waha/:sessionName/grupos-disponiveis", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    await requireOrgSessao(orgId, sessionName);
    try {
      const [gruposGateway, gruposOrg] = await Promise.all([
        runtime.channel.listGroups(sessionName),
        store.listGruposWhatsapp(orgId),
      ]);
      const vinculados = new Set(gruposOrg.map((g) => g.wahaGroupId));
      return c.json({
        grupos: gruposGateway.map((g) => ({
          wahaGroupId: g.id,
          nome: g.subject,
          participantes: g.size,
          jaVinculado: vinculados.has(g.id),
        })),
      });
    } catch (error) {
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      return c.json(
        {
          error: "GATEWAY_WHATSAPP_ERRO",
          mensagem: `Não foi possível listar grupos da sessão ${sessionName} (verifique se está conectada): ${detalhe}`,
        },
        502,
      );
    }
  });

  admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/testar-envio", async (c) => {
    const orgId = c.req.param("orgId");
    const sessionName = c.req.param("sessionName");
    const sessao = await requireOrgSessao(orgId, sessionName);
    const input = await body(c, TestarEnvioWhatsappRequestSchema);
    if (runtime.channel.getRiskProfile(sessionName) !== sessao.riskProfile) {
      runtime.registerWhatsappSession(sessionName, sessao.riskProfile);
    }
    const rawDest = input.destino.trim();
    const chatId = rawDest.includes("@") ? rawDest : `${rawDest.replace(/\D/g, "")}@s.whatsapp.net`;
    const texto =
      input.texto?.trim() ||
      `✅ Teste de conexão do Ecossistema Máxima IA pela sessão *${sessionName}* (${new Date().toLocaleTimeString("pt-BR", { timeZone: ADMIN_TZ })}).`;
    const correlationId = `admin:whatsapp-teste:${sessionName}:${Date.now()}`;
    try {
      const sent = await runtime.driver.sendMessage({
        sessionId: sessionName,
        chatId,
        text: texto,
        correlationId,
      });
      await store.appendAuditLog(orgId, {
        correlationId,
        eventType: "whatsapp.teste_envio",
        payload: { sessionName, chatId, providerMessageId: sent.providerMessageId, ok: true },
      });
      await store
        .registrarMensagemWhatsapp(orgId, {
          sessionName,
          chatId,
          canal: chatId.endsWith("@g.us") ? "whatsapp_group" : "whatsapp_dm",
          riskProfile: sessao.riskProfile,
          direcao: "outbound_operador",
          providerMessageId: sent.providerMessageId,
          correlationId,
          texto,
          statusEntrega: "enviada",
          enviadoEm: sent.timestamp,
        })
        .catch(() => undefined);
      return c.json({
        ok: true,
        sessionName,
        chatId,
        providerMessageId: sent.providerMessageId,
        enviadoEm: sent.timestamp,
      });
    } catch (error) {
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      await store
        .appendAuditLog(orgId, {
          correlationId,
          eventType: "whatsapp.teste_envio",
          payload: { sessionName, chatId, ok: false, erro: detalhe },
        })
        .catch(() => undefined);
      return c.json({ error: "GATEWAY_WHATSAPP_ERRO", mensagem: `Falha ao enviar mensagem de teste: ${detalhe}` }, 502);
    }
  });

  // -------------------------------------------------------------------------
  // Histórico completo e observabilidade de conversas reais de WhatsApp
  // -------------------------------------------------------------------------
  const parseBoolQuery = (val: string | undefined): boolean | undefined => {
    if (!val) return undefined;
    const v = val.trim().toLowerCase();
    if (v === "true" || v === "1") return true;
    if (v === "false" || v === "0") return false;
    return undefined;
  };

  admin.get("/organizacoes/:orgId/whatsapp-conversas", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    const canalRaw = c.req.query("canal")?.trim();
    const canal =
      canalRaw === "whatsapp_dm" || canalRaw === "whatsapp_group" ? canalRaw : undefined;
    const rawLimit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
    const rawOffset = c.req.query("offset") ? Number(c.req.query("offset")) : undefined;
    const res = await store.listWhatsappConversas(orgId, {
      ...(c.req.query("q")?.trim() ? { q: c.req.query("q")!.trim() } : {}),
      ...(canal ? { canal } : {}),
      ...(c.req.query("sessionName")?.trim() ? { sessionName: c.req.query("sessionName")!.trim() } : {}),
      ...(c.req.query("status")?.trim() ? { status: c.req.query("status")!.trim() } : {}),
      ...(c.req.query("agenteId")?.trim() ? { agenteId: c.req.query("agenteId")!.trim() } : {}),
      ...(parseBoolQuery(c.req.query("somenteComAlerta")) !== undefined
        ? { somenteComAlerta: parseBoolQuery(c.req.query("somenteComAlerta")) }
        : {}),
      ...(parseBoolQuery(c.req.query("somentePausadas")) !== undefined
        ? { somentePausadas: parseBoolQuery(c.req.query("somentePausadas")) }
        : {}),
      ...(rawLimit !== undefined && Number.isFinite(rawLimit) ? { limit: rawLimit } : {}),
      ...(rawOffset !== undefined && Number.isFinite(rawOffset) ? { offset: rawOffset } : {}),
    });
    return c.json(res);
  });

  admin.get("/organizacoes/:orgId/whatsapp-conversas/:conversaId", async (c) => {
    const orgId = c.req.param("orgId");
    const conversaId = c.req.param("conversaId");
    await requireOrg(orgId);
    const rawLimit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
    const conversa = await store.getWhatsappConversa(
      orgId,
      conversaId,
      rawLimit !== undefined && Number.isFinite(rawLimit) ? { limit: rawLimit } : {},
    );
    if (!conversa) throw new GovernanceError("NAO_ENCONTRADO", "Conversa WhatsApp não encontrada nesta Organização.");
    return c.json(conversa);
  });

  admin.patch("/organizacoes/:orgId/whatsapp-conversas/:conversaId", async (c) => {
    const orgId = c.req.param("orgId");
    const conversaId = c.req.param("conversaId");
    await requireOrg(orgId);
    const input = await body(c, AtualizarWhatsappConversaRequestSchema);
    const atualizada = await store.updateWhatsappConversa(orgId, conversaId, input);
    return c.json(atualizada);
  });

  admin.post("/organizacoes/:orgId/whatsapp-conversas/:conversaId/responder", async (c) => {
    const orgId = c.req.param("orgId");
    const conversaId = c.req.param("conversaId");
    await requireOrg(orgId);
    const input = await body(c, ResponderWhatsappConversaRequestSchema);
    const conversa = await store.getWhatsappConversa(orgId, conversaId, { limit: 1 });
    if (!conversa) throw new GovernanceError("NAO_ENCONTRADO", "Conversa WhatsApp não encontrada nesta Organização.");

    const sessao = await store.findSessaoWahaByName(conversa.sessionName).catch(() => null);
    if (sessao && runtime.channel.getRiskProfile(conversa.sessionName) !== sessao.riskProfile) {
      runtime.registerWhatsappSession(conversa.sessionName, sessao.riskProfile);
    }

    const correlationId = `admin:whatsapp-responder:${conversaId}:${Date.now()}`;
    try {
      const sent = await runtime.driver.sendMessage({
        sessionId: conversa.sessionName,
        chatId: conversa.chatId,
        text: input.texto,
        correlationId,
      });
      const salvo = await store.registrarMensagemWhatsapp(orgId, {
        sessionName: conversa.sessionName,
        chatId: conversa.chatId,
        canal: conversa.canal,
        titulo: conversa.titulo,
        contatoTelefone: conversa.contatoTelefone,
        contatoNome: conversa.contatoNome,
        usuarioId: conversa.usuarioId,
        grupoId: conversa.grupoId,
        riskProfile: conversa.riskProfile,
        direcao: "outbound_operador",
        providerMessageId: sent.providerMessageId,
        correlationId,
        texto: input.texto,
        statusEntrega: "enviada",
        enviadoEm: sent.timestamp,
      });
      await store.appendAuditLog(orgId, {
        correlationId,
        eventType: "whatsapp_conversa.resposta_operador",
        payload: {
          conversaId,
          sessionName: conversa.sessionName,
          chatId: conversa.chatId,
          providerMessageId: sent.providerMessageId,
          ok: true,
        },
      });
      return c.json({ ok: true, conversa: salvo.conversa, mensagem: salvo.mensagem }, 201);
    } catch (error) {
      const detalhe = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 400);
      await store
        .registrarMensagemWhatsapp(orgId, {
          sessionName: conversa.sessionName,
          chatId: conversa.chatId,
          canal: conversa.canal,
          titulo: conversa.titulo,
          riskProfile: conversa.riskProfile,
          direcao: "outbound_operador",
          correlationId,
          texto: input.texto,
          statusEntrega: "falha",
          erroEntrega: detalhe,
        })
        .catch(() => undefined);
      await store
        .appendAuditLog(orgId, {
          correlationId,
          eventType: "whatsapp_conversa.resposta_operador",
          payload: { conversaId, sessionName: conversa.sessionName, chatId: conversa.chatId, ok: false, erro: detalhe },
        })
        .catch(() => undefined);
      return c.json({ error: "GATEWAY_WHATSAPP_ERRO", mensagem: `Falha ao enviar mensagem manual: ${detalhe}` }, 502);
    }
  });

  admin.get("/organizacoes/:orgId/whatsapp-conversas/:conversaId/exportar", async (c) => {
    const orgId = c.req.param("orgId");
    const conversaId = c.req.param("conversaId");
    await requireOrg(orgId);
    const formato = c.req.query("formato")?.trim().toLowerCase() === "md" ? "md" : "json";
    const conversa = await store.getWhatsappConversa(orgId, conversaId, { limit: 2000 });
    if (!conversa) throw new GovernanceError("NAO_ENCONTRADO", "Conversa WhatsApp não encontrada nesta Organização.");

    const slugSeguro =
      conversa.titulo
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || conversa.id.slice(0, 8);

    if (formato === "md") {
      const direcaoLabel: Record<string, string> = {
        inbound: "Recebida (WhatsApp)",
        outbound_agente: "Agente IA",
        outbound_operador: "Operador (Manual)",
        outbound_rotina: "Rotina Agendada",
      };
      const linhas: string[] = [
        `# Conversa WhatsApp — ${conversa.titulo}`,
        "",
        `- **ID:** \`${conversa.id}\``,
        `- **Canal:** ${conversa.canal === "whatsapp_group" ? "Grupo" : "DM"}`,
        `- **Sessão:** \`${conversa.sessionName}\` (${conversa.riskProfile})`,
        `- **Chat ID:** \`${conversa.chatId}\``,
        ...(conversa.contatoTelefone ? [`- **Telefone:** ${conversa.contatoTelefone}`] : []),
        `- **Mensagens:** ${conversa.totalMensagens} · **Turnos IA:** ${conversa.totalTurnosAgente} · **Erros:** ${conversa.totalErros} · **Guardrails:** ${conversa.totalGuardrails}`,
        `- **Agente pausado:** ${conversa.agentePausado ? "Sim (Human Takeover)" : "Não"}`,
        ...(conversa.observacoesOperador ? [`- **Observações:** ${conversa.observacoesOperador}`] : []),
        "",
        "---",
        "",
      ];
      for (const m of conversa.mensagens) {
        const hora = new Date(m.enviadoEm).toLocaleString("pt-BR", { timeZone: ADMIN_TZ });
        const autor = m.remetenteNome || m.agenteId || direcaoLabel[m.direcao] || m.direcao;
        linhas.push(`### #${m.ordem} · ${direcaoLabel[m.direcao] ?? m.direcao} — ${autor} (${hora})`);
        const meta: string[] = [];
        if (m.statusExecucao) meta.push(`status: \`${m.statusExecucao}\``);
        if (m.statusEntrega) meta.push(`entrega: \`${m.statusEntrega}\``);
        if (m.modeloUsado) meta.push(`modelo: \`${m.modeloUsado}\``);
        if (m.latenciaMs !== null) meta.push(`latência: ${m.latenciaMs}ms`);
        if (m.raioX?.toolLog?.length) meta.push(`ferramentas: ${m.raioX.toolLog.map((t) => `\`${t.toolId}\``).join(", ")}`);
        if (m.raioX?.guardrailEvents?.length) {
          meta.push(`guardrails: ${m.raioX.guardrailEvents.map((g) => `\`${g.guard}\``).join(", ")}`);
        }
        if (meta.length > 0) linhas.push(`_${meta.join(" · ")}_`);
        linhas.push("");
        if (m.midia) {
          linhas.push(`> **Anexo (${m.midia.kind}):** ${m.midia.summary || m.midia.filename || m.midia.mimeType}`);
        }
        if (m.textoTranscrito) {
          linhas.push(`> **Transcrição Whisper:** ${m.textoTranscrito}`);
        }
        if (m.texto) {
          linhas.push(m.texto);
        }
        if (m.erroEntrega) {
          linhas.push("", `> **Erro de entrega:** ${m.erroEntrega}`);
        }
        linhas.push("");
      }
      return new Response(linhas.join("\n"), {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": `attachment; filename="conversa-${slugSeguro}.md"`,
        },
      });
    }

    return new Response(JSON.stringify(conversa, null, 2), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="conversa-${slugSeguro}.json"`,
      },
    });
  });

  // -------------------------------------------------------------------------
  // Concessões de Ferramenta — edição, exclusão e teste de conexão
  // -------------------------------------------------------------------------
  admin.put("/organizacoes/:orgId/concessoes/:concessaoId", async (c) => {
    const input = await body(c, UpdateConcessaoRequestSchema);
    // Concessão por agente só para quem atende esta Organização (a equipe dela; numa fazenda, também a Consultoria).
    if (input.agentId) await runtime.agentManager.assertAgenteAtendeOrganizacao(c.req.param("orgId"), input.agentId);
    // O segredo (rotação) é cifrado pelo store e nunca volta na resposta (apenas `hasSecret`).
    return c.json(await store.updateConcessao(c.req.param("orgId"), c.req.param("concessaoId"), input));
  });
  admin.delete("/organizacoes/:orgId/concessoes/:concessaoId", async (c) => {
    await store.deleteConcessao(c.req.param("orgId"), c.req.param("concessaoId"));
    return c.json({ ok: true });
  });
  admin.post("/organizacoes/:orgId/concessoes/:concessaoId/testar", async (c) => {
    const orgId = c.req.param("orgId");
    const concessaoId = c.req.param("concessaoId");
    await requireOrg(orgId);
    const concessao = (await store.listConcessoes(orgId)).find((x) => x.id === concessaoId);
    if (!concessao) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada nesta Organização.");
    const rawSecret = concessao.hasSecret ? await store.getConcessaoSecret(orgId, concessaoId).catch(() => null) : null;
    const secret = await refreshMcpOAuthIfNeeded({
      store,
      organizationId: orgId,
      concessao,
      secretRaw: rawSecret,
      deps: probeDeps,
    });
    const resultado = await probeConcessao(
      { concessao: { tipo: concessao.tipo, endpointUrl: concessao.endpointUrl, toolKey: concessao.toolKey, config: concessao.config }, secret },
      probeDeps,
    );
    let host: string | null = null;
    try {
      host = concessao.endpointUrl ? new URL(concessao.endpointUrl).host : null;
    } catch {
      host = null;
    }
    await store.appendAuditLog(orgId, {
      correlationId: `admin:concessao-teste:${concessaoId}:${Date.now()}`,
      eventType: "concessao.teste_conexao",
      payload: {
        concessaoId,
        toolKey: concessao.toolKey,
        tipo: concessao.tipo,
        host,
        ok: resultado.ok,
        statusCode: resultado.statusCode,
        latencyMs: resultado.latencyMs,
      },
    });
    return c.json(resultado);
  });

  // -------------------------------------------------------------------------
  // OAuth 2.1 para Concessões MCP / HTTP
  // -------------------------------------------------------------------------
  admin.post("/organizacoes/:orgId/concessoes/:concessaoId/oauth/start", async (c) => {
    const orgId = c.req.param("orgId");
    const concessaoId = c.req.param("concessaoId");
    await requireOrg(orgId);
    const input = await body(c, McpOAuthStartRequestSchema);
    const res = await startMcpOAuthFlow({
      store,
      organizationId: orgId,
      concessaoId,
      input,
      deps: { ...probeDeps, now, encryptionKeyHex: runtime.config.encryptionKey },
    });
    return c.json(res);
  });
  admin.post("/organizacoes/:orgId/concessoes/:concessaoId/oauth/disconnect", async (c) => {
    const orgId = c.req.param("orgId");
    const concessaoId = c.req.param("concessaoId");
    await requireOrg(orgId);
    const updated = await disconnectMcpOAuth({ store, organizationId: orgId, concessaoId, now });
    return c.json(updated);
  });
  admin.post("/oauth/mcp/callback", async (c) => {
    const input = await body(c, McpOAuthCallbackRequestSchema);
    const res = await completeMcpOAuthCallback({
      store,
      input,
      deps: { ...probeDeps, now, encryptionKeyHex: runtime.config.encryptionKey },
    });
    return c.json(res);
  });

  // -------------------------------------------------------------------------
  // Provedores de IA (cofre Cross-Model)
  // -------------------------------------------------------------------------
  const parseProvider = (raw: string): LlmProvider => {
    const parsed = LlmProviderSchema.safeParse(raw);
    if (!parsed.success) throw new GovernanceError("NAO_ENCONTRADO", `Provedor de IA desconhecido: '${raw}'.`);
    return parsed.data;
  };

  admin.get("/organizacoes/:orgId/provedores-llm", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    const registros = new Map((await store.listProvedoresLlm(orgId)).map((r) => [r.provider, r] as const));
    const provedores: ProvedorLlmStatus[] = [];
    for (const provider of LLM_PROVIDERS) {
      const registro = registros.get(provider) ?? null;
      const creds = await runtime.credentials.resolve([orgId], provider);
      const origem = creds?.origem ?? "ausente";
      provedores.push({
        provider,
        label: LLM_PROVIDER_LABELS[provider],
        origem,
        configurado: origem !== "ausente",
        ativo: registro ? registro.ativo : origem !== "ausente",
        registro: registro ? toProvedor(registro) : null,
      });
    }
    const familiasAtivas = provedores.filter((p) => p.configurado).map((p) => p.provider);
    const body: ListProvedoresLlmResponse = {
      provedores,
      familiasAtivas,
      auditoriaCrossModelPronta: new Set(familiasAtivas).size >= 2,
      executorModel: runtime.config.models.executor,
      auditorModel: runtime.config.models.auditor,
    };
    return c.json(body);
  });
  admin.post("/organizacoes/:orgId/provedores-llm", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpsertProvedorLlmRequestSchema);
    await requireOrg(orgId);
    const registro = await store.upsertProvedorLlm(orgId, input);
    // O store registra `provedor_llm.criado|atualizado` (sem a chave); o cache é invalidado já.
    runtime.credentials.invalidate(orgId, input.provider);
    return c.json(toProvedor(registro), 201);
  });
  admin.delete("/organizacoes/:orgId/provedores-llm/:provider", async (c) => {
    const orgId = c.req.param("orgId");
    const provider = parseProvider(c.req.param("provider"));
    await store.deleteProvedorLlm(orgId, provider);
    runtime.credentials.invalidate(orgId, provider);
    return c.json({ ok: true });
  });
  admin.post("/organizacoes/:orgId/provedores-llm/:provider/testar", async (c) => {
    const orgId = c.req.param("orgId");
    const provider = parseProvider(c.req.param("provider"));
    await requireOrg(orgId);
    runtime.credentials.invalidate(orgId, provider);
    const creds = await runtime.credentials.resolve([orgId], provider);
    const resultado = await probeProvedorLlm(
      { provider, apiKey: creds?.apiKey ?? null, baseUrl: creds?.baseUrl ?? null, origem: creds?.origem ?? "ausente" },
      probeDeps,
    );
    const temRegistro = (await store.listProvedoresLlm(orgId)).some((r) => r.provider === provider);
    if (temRegistro) {
      // O store registra `provedor_llm.testado` (status) no audit log.
      await store.registrarTesteProvedorLlm(orgId, provider, resultado.ok ? "ok" : "falha", now());
    } else {
      await store.appendAuditLog(orgId, {
        correlationId: `admin:provedor-llm-teste:${provider}:${Date.now()}`,
        eventType: "provedor_llm.testado",
        payload: { provider, origem: resultado.origem, status: resultado.ok ? "ok" : "falha", statusCode: resultado.statusCode },
      });
    }
    return c.json(resultado);
  });

  // -------------------------------------------------------------------------
  // Rotinas (agendamentos_org)
  // -------------------------------------------------------------------------
  async function assertAgenteNoCatalogo(orgId: string, agentId: string): Promise<void> {
    const catalog = await manager.getCatalog(orgId);
    if (!catalog.byId.has(agentId)) {
      throw new GovernanceError("ENTRADA_INVALIDA", `O agente '${agentId}' não existe no catálogo efetivo desta Organização.`);
    }
  }
  function assertCron(expr: string): void {
    try {
      parseCron(expr);
    } catch (error) {
      if (error instanceof CronParseError) throw new GovernanceError("ENTRADA_INVALIDA", `Expressão cron inválida: ${error.message}`);
      throw error;
    }
  }
  function assertTimezone(tz: string): void {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
    } catch {
      throw new GovernanceError("ENTRADA_INVALIDA", `Fuso horário inválido: '${tz}'.`);
    }
  }

  admin.get("/organizacoes/:orgId/agendamentos", async (c) =>
    c.json({ agendamentos: (await store.listAgendamentos(c.req.param("orgId"))).map(toAgendamento) }),
  );
  admin.post("/organizacoes/:orgId/agendamentos", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, CreateAgendamentoRequestSchema);
    await requireOrg(orgId);
    assertCron(input.cronExpr);
    assertTimezone(input.timezone);
    await assertAgenteNoCatalogo(orgId, input.agentId);
    const ag = await store.createAgendamento(orgId, input);
    // O CronDispatcher relê os agendamentos a cada tick: basta a Organização estar registrada.
    runtime.registerOrganization(orgId);
    return c.json(toAgendamento(ag), 201);
  });
  admin.put("/organizacoes/:orgId/agendamentos/:agendamentoId", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateAgendamentoRequestSchema);
    if (input.cronExpr) assertCron(input.cronExpr);
    if (input.timezone) assertTimezone(input.timezone);
    if (input.agentId) await assertAgenteNoCatalogo(orgId, input.agentId);
    const ag = await store.updateAgendamento(orgId, c.req.param("agendamentoId"), input);
    runtime.registerOrganization(orgId);
    return c.json(toAgendamento(ag));
  });
  admin.delete("/organizacoes/:orgId/agendamentos/:agendamentoId", async (c) => {
    await store.deleteAgendamento(c.req.param("orgId"), c.req.param("agendamentoId"));
    return c.json({ ok: true });
  });
  admin.post("/organizacoes/:orgId/agendamentos/:agendamentoId/executar", async (c) => {
    const orgId = c.req.param("orgId");
    const agendamentoId = c.req.param("agendamentoId");
    const ag = await store.getAgendamento(orgId, agendamentoId);
    if (!ag) throw new GovernanceError("NAO_ENCONTRADO", "Rotina (agendamento) não encontrada nesta Organização.");
    const executadoEm = now();
    const ctx = await runtime.cron.buildCronContext(ag, executadoEm);
    if (!ctx) throw new GovernanceError("NAO_ENCONTRADO", "Organização da rotina não encontrada.");
    const correlationId = ctx.correlationId.replace(/^cron:/, "cron-manual:");
    const started = Date.now();
    let texto = "";
    let erro: string | undefined;
    try {
      const out = await runtime.runScheduledJob({ agendamento: ag, requestContext: { ...ctx, correlationId }, firedAt: executadoEm });
      texto = out.text;
    } catch (error) {
      erro = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500) || "Falha ao executar a rotina.";
    }
    const latencyMs = Math.max(0, Date.now() - started);
    await store.registrarExecucaoAgendamento(orgId, agendamentoId, executadoEm);
    await store.appendAuditLog(orgId, {
      correlationId,
      agentId: ag.agentId,
      sopId: ag.sopId,
      eventType: "agendamento.execucao_manual",
      payload: { agendamentoId, ok: erro === undefined, latencyMs, ...(erro ? { erro } : {}) },
    });
    const atualizado = (await store.getAgendamento(orgId, agendamentoId)) ?? ag;
    const resposta: ExecutarAgendamentoResponse = {
      ok: erro === undefined,
      agendamento: toAgendamento(atualizado),
      correlationId,
      texto,
      latencyMs,
      executadoEm: executadoEm.toISOString(),
      ...(erro ? { erro } : {}),
    };
    return c.json(resposta);
  });

  // -------------------------------------------------------------------------
  // Auditoria
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/audit-logs", async (c) => {
    const orgId = c.req.param("orgId");
    const rawLimit = Number(c.req.query("limit") ?? AUDIT_LIMIT_DEFAULT);
    const limit = Math.min(AUDIT_LIMIT_MAX, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : AUDIT_LIMIT_DEFAULT));
    const eventType = c.req.query("eventType")?.trim() || undefined;
    const agentId = c.req.query("agentId")?.trim() || undefined;
    const q = c.req.query("q")?.trim().toLowerCase() || undefined;
    const precisaFiltrar = Boolean(agentId || q);
    const logs = await store.listAuditLogs(orgId, { limit: precisaFiltrar ? AUDIT_FETCH_MAX : limit, ...(eventType ? { eventType } : {}) });
    const filtrados = logs.filter((l) => (!agentId || l.agentId === agentId) && (!q || matchesQuery(l, q))).slice(0, limit);
    return c.json({ auditLogs: filtrados });
  });

  admin.get("/organizacoes/:orgId/metricas-auditoria", async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    const logs = await store.listAuditLogs(orgId, { limit: AUDIT_FETCH_MAX });
    const porEventType = new Map<string, number>();
    const porAgente = new Map<string, number>();
    const guardrails = new Map<string, number>();
    const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    const agora = now();
    const dias = Array.from({ length: 7 }, (_, i) => dayKey(new Date(agora.getTime() - (6 - i) * 86_400_000)));
    const porDia = new Map<string, number>(dias.map((d) => [d, 0]));
    for (const log of logs) {
      inc(porEventType, log.eventType);
      if (log.agentId) inc(porAgente, log.agentId);
      if (isGuardrailEvent(log.eventType)) {
        inc(guardrails, log.eventType);
      } else {
        const g = (log.payload as { guardrails?: unknown } | null)?.guardrails;
        if (Array.isArray(g)) for (const guard of g) if (typeof guard === "string") inc(guardrails, `guardrail.${guard}`);
      }
      const dia = dayKey(new Date(log.criadoEm));
      if (porDia.has(dia)) porDia.set(dia, porDia.get(dia)! + 1);
    }
    const sorted = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const telas = await store.listTelasVermelhas(orgId);
    const metricas: MetricasAuditoriaResponse = {
      organizationId: orgId,
      totalEventos: logs.length,
      porEventType: sorted(porEventType).map(([eventType, total]) => ({ eventType, total })),
      porAgente: sorted(porAgente).map(([agentId, total]) => ({ agentId, total })),
      guardrails: {
        total: [...guardrails.values()].reduce((a, b) => a + b, 0),
        porTipo: sorted(guardrails).map(([eventType, total]) => ({ eventType, total })),
      },
      telasVermelhas: {
        abertas: telas.filter((t) => t.status === "aberta").length,
        aprovadas: telas.filter((t) => t.status === "aprovada").length,
        rejeitadas: telas.filter((t) => t.status === "rejeitada").length,
      },
      ultimos7Dias: dias.map((dia) => ({ dia, total: porDia.get(dia) ?? 0 })),
      geradoEm: agora.toISOString(),
    };
    return c.json(metricas);
  });

  // -------------------------------------------------------------------------
  // Perfil do operador autenticado (Supabase Auth -> usuarios)
  // -------------------------------------------------------------------------
  admin.get("/auth/me", async (c) => {
    const query = AuthMeQuerySchema.parse({
      authUserId: c.req.query("authUserId"),
      ...(c.req.query("email") ? { email: c.req.query("email") } : {}),
    });
    const email = query.email?.trim().toLowerCase() ?? null;
    let usuario = await store.findUsuarioByAuthUserId(query.authUserId);
    let vinculadoAgora = false;
    let vinculo: "email" | "bootstrap" | null = null;

    if (!usuario && email) {
      const orgs = (await store.listAllOrganizacoes()).filter((o) => o.ativa);
      const candidatos: Array<{ u: UsuarioRecord; org: OrganizacaoRecord }> = [];
      for (const org of orgs) {
        for (const u of await store.listUsuarios(org.id)) {
          if (u.ativo && u.authUserId === null && u.email?.trim().toLowerCase() === email) candidatos.push({ u, org });
        }
      }
      // Determinístico: Organização interna primeiro, depois o cadastro mais antigo.
      candidatos.sort((a, b) => Number(b.org.tipo === "interna") - Number(a.org.tipo === "interna") || a.u.criadoEm.localeCompare(b.u.criadoEm));
      let alvo = candidatos[0]?.u ?? null;
      if (alvo) vinculo = "email";
      if (!alvo && runtime.config.bootstrapAdminEmail && runtime.config.bootstrapAdminEmail === email) {
        for (const org of orgs.filter((o) => o.tipo === "interna")) {
          const usuarios = (await store.listUsuarios(org.id))
            .filter((u) => u.ativo && u.authUserId === null)
            .sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
          for (const u of usuarios) {
            const papeis = await store.listPapeisDoUsuario(org.id, u.id);
            if (papeis.length > 0 && maxNivelDosPapeis(papeis) === 4) {
              alvo = u;
              break;
            }
          }
          if (alvo) break;
        }
        if (alvo) vinculo = "bootstrap";
      }
      if (alvo) {
        usuario = await store.updateUsuario(alvo.organizationId, alvo.id, { authUserId: query.authUserId });
        vinculadoAgora = true;
        await store.appendAuditLog(usuario.organizationId, {
          correlationId: `admin:auth-vinculo:${usuario.id}`,
          userId: usuario.id,
          eventType: "auth.vinculo_operador",
          payload: { usuarioId: usuario.id, authUserId: query.authUserId, via: vinculo },
        });
      }
    }

    const organizacoes: AuthMeResponse["organizacoes"] = [];
    // O Admin é só da equipe Máxima (ADR-0012): usuário de fazenda vê "acesso restrito".
    let acessoAdmin = false;
    if (usuario && usuario.ativo) {
      const propria = await store.getOrganizacao(usuario.organizationId);
      if (propria && propria.ativa) {
        acessoAdmin = propria.tipo === "interna";
        const papeis = await store.listPapeisDoUsuario(propria.id, usuario.id);
        if (papeis.length > 0) {
          organizacoes.push({
            id: propria.id,
            slug: propria.slug,
            nome: propria.nome,
            tipo: propria.tipo,
            nivelPermissao: maxNivelDosPapeis(papeis),
            via: "propria",
          });
        }
        if (propria.tipo === "interna") {
          for (const entrada of await store.listCarteiraDoUsuario(propria.id, usuario.id)) {
            const alvo = await store.getOrganizacao(entrada.targetOrganizationId);
            if (!alvo || !alvo.ativa || organizacoes.some((o) => o.id === alvo.id)) continue;
            organizacoes.push({
              id: alvo.id,
              slug: alvo.slug,
              nome: alvo.nome,
              tipo: alvo.tipo,
              nivelPermissao: entrada.nivelPermissao,
              via: "carteira",
            });
          }
          // Nível 4 da Máxima enxerga todas as fazendas ativas (as da Carteira mantêm o Nível dela).
          if (organizacoes.find((o) => o.id === propria.id)?.nivelPermissao === 4) {
            const fazendas = (await store.listAllOrganizacoes())
              .filter((o) => o.tipo === "cliente" && o.ativa && !organizacoes.some((x) => x.id === o.id))
              .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
            for (const f of fazendas) {
              organizacoes.push({ id: f.id, slug: f.slug, nome: f.nome, tipo: f.tipo, nivelPermissao: 4, via: "nivel4" });
            }
          }
        }
      }
    }
    const resposta: AuthMeResponse = {
      authUserId: query.authUserId,
      email: email ?? usuario?.email ?? null,
      usuario: usuario ? toUsuario(usuario) : null,
      organizacoes: acessoAdmin ? organizacoes : [],
      maxNivelPermissao: acessoAdmin ? maxNivel(organizacoes.map((o) => o.nivelPermissao)) : null,
      vinculadoAgora,
      acessoAdmin,
    };
    return c.json(resposta);
  });
}
