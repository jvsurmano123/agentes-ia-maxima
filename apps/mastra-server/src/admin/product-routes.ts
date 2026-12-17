/**
 * API de Administração completa (migration 0003) — montada sob `/api/admin` (Bearer).
 *
 * Usuários & Papéis, Carteiras, Grupos WhatsApp, Sessões WAHA, Concessões (edição,
 * exclusão e teste de conexão), Provedores de IA (cofre Cross-Model), Rotinas
 * (agendamentos), Auditoria (filtros e métricas) e perfil do operador autenticado.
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
  type OrganizacaoRecord,
  type PapelRecord,
  type ProvedorLlmRecord,
  type UsuarioRecord,
} from "@maxima/governance-db";
import {
  AtribuirPapelRequestSchema,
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
  UpdateAgendamentoRequestSchema,
  UpdateConcessaoRequestSchema,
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
  // Organizações (todas as do GovernanceStore)
  // -------------------------------------------------------------------------
  admin.get("/organizacoes", async (c) => {
    const organizacoes = await store.listAllOrganizacoes();
    for (const org of organizacoes) runtime.registerOrganization(org.id);
    return c.json({ organizacoes });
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
  admin.delete("/organizacoes/:orgId/grupos/:grupoId", async (c) => {
    await store.deleteGrupoWhatsapp(c.req.param("orgId"), c.req.param("grupoId"));
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Sessões WAHA
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/sessoes-waha", async (c) => {
    const sessoes = await store.listSessoesWaha(c.req.param("orgId"));
    return c.json({
      sessoes: sessoes.map((s) => ({ ...s, registradoNoCanal: runtime.channel.getRiskProfile(s.sessionName) === s.riskProfile })),
    });
  });
  admin.post("/organizacoes/:orgId/sessoes-waha", async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, CreateSessaoWahaRequestSchema);
    await requireOrg(orgId);
    const sessao = await store.registrarSessaoWaha(orgId, input);
    const registradoNoCanal = runtime.registerWhatsappSession(sessao.sessionName, sessao.riskProfile);
    return c.json({ ...sessao, registradoNoCanal }, 201);
  });
  admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/qr", async (c) => {
    const sessionName = c.req.param("sessionName");
    const sessao = await store.findSessaoWahaByName(sessionName);
    if (!sessao || sessao.organizationId !== c.req.param("orgId")) {
      throw new GovernanceError("NAO_ENCONTRADO", "Sessão WAHA não encontrada nesta Organização.");
    }
    const real = await runtime.channel.requestQrCode(sessionName).catch(() => null);
    return c.json({
      sessionName,
      status: sessao.status,
      qrPayload: real ?? `2@MAXIMA-WAHA-GOWS::${sessionName}::${Date.now().toString(36)}`,
      expiraEmSegundos: 60,
    });
  });

  // -------------------------------------------------------------------------
  // Concessões de Ferramenta — edição, exclusão e teste de conexão
  // -------------------------------------------------------------------------
  admin.put("/organizacoes/:orgId/concessoes/:concessaoId", async (c) => {
    const input = await body(c, UpdateConcessaoRequestSchema);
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
    const secret = concessao.hasSecret ? await store.getConcessaoSecret(orgId, concessaoId).catch(() => null) : null;
    const resultado = await probeConcessao(
      { concessao: { tipo: concessao.tipo, endpointUrl: concessao.endpointUrl, toolKey: concessao.toolKey }, secret },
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
    if (usuario && usuario.ativo) {
      const propria = await store.getOrganizacao(usuario.organizationId);
      if (propria && propria.ativa) {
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
        }
      }
    }
    const resposta: AuthMeResponse = {
      authUserId: query.authUserId,
      email: email ?? usuario?.email ?? null,
      usuario: usuario ? toUsuario(usuario) : null,
      organizacoes,
      maxNivelPermissao: maxNivel(organizacoes.map((o) => o.nivelPermissao)),
      vinculadoAgora,
    };
    return c.json(resposta);
  });
}
