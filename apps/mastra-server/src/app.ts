/**
 * API HTTP (Hono) do `@maxima/mastra-server`.
 *
 * Públicas: `GET /health`, `POST /webhooks/waha` (HMAC do WAHA).
 * Protegidas por Bearer (`MASTRA_ADMIN_API_TOKEN`): `POST /api/chat/simulate`, `/api/chat/conversas`
 * (Conversas do Playground do operador em `x-operator-id`) e `/api/admin/*`
 * (Painel Administrativo: Organizações, Unidades, Usuários, Papéis, Carteiras,
 * Concessões, sessões WAHA, Telas Vermelhas, agentes dinâmicos e arquiteto).
 */
import { timingSafeEqual } from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { stream } from "hono/streaming";
import {
  GovernanceError,
  isUuid,
  type GovernanceErrorCode,
  type GovernanceStore,
  type PlaygroundConversaRecord,
} from "@maxima/governance-db";
import {
  AtorRefSchema,
  CloneAgentRequestSchema,
  ConcessaoModoSchema,
  ConcessaoTipoSchema,
  CreateAgentRequestSchema,
  NivelPermissaoSchema,
  PLAYGROUND_STREAM_CONTENT_TYPE,
  RenomearPlaygroundConversaSchema,
  UpdateAgentRequestSchema,
  type PlaygroundConversaResumo,
  type PlaygroundEventoGravado,
  type PlaygroundSimulateResponse,
  type PlaygroundStreamEvent,
  UpsertSkillRequestSchema,
} from "@maxima/shared-types";
import { z, ZodError } from "zod";
import { registerProductAdminRoutes, type ProductAdminOptions } from "./admin/product-routes.js";
import { SkillValidationError } from "./agents/dynamic-manager.js";
import { AGENT_CATALOG, buildHierarchyTree } from "./hierarchy/catalog.js";
import type { MaximaRuntime } from "./runtime.js";
import { SimulateChatSchema, type SimulateChatInput } from "./runtime.js";
import { ArchitectProposalSchema } from "./workflows/architect-sandbox.js";

const ERROR_STATUS: Record<GovernanceErrorCode, number> = {
  ENTRADA_INVALIDA: 400,
  NAO_ENCONTRADO: 404,
  CONFLITO: 409,
  NAO_AUTORIZADO: 403,
  NIVEL_INSUFICIENTE: 403,
  TELA_VERMELHA_JA_DECIDIDA: 409,
  APROVADOR_DUPLICADO: 409,
  B2B_ORGANIZACAO_DUPLICADA: 409,
  ORGANIZACAO_NAO_INTERNA: 422,
  SEGREDO_AUSENTE: 400,
  AGENTE_ESTRUTURAL_PROTEGIDO: 422,
  INDEPENDENCIA_CROSS_MODEL: 422,
  ORGANIZACAO_INTERNA_PROTEGIDA: 422,
};

/** Intervalo do keep-alive (`ping`) do Playground ao vivo. */
const STREAM_PING_MS = 10_000;

/** Código/mensagem de erro no stream NDJSON (mesmo vocabulário das respostas JSON). */
function streamErrorOf(error: unknown): { code: string; message: string } {
  if (error instanceof GovernanceError) return { code: error.code, message: error.message };
  if (error instanceof ZodError) return { code: "ENTRADA_INVALIDA", message: "Entrada inválida." };
  return { code: "ERRO_INTERNO", message: "Erro interno." };
}

/** Mesmo código que o Admin Web usa para "Parar" (`CODIGO_EXECUCAO_INTERROMPIDA`). */
const CODIGO_INTERROMPIDO = "INTERROMPIDO";

/**
 * Operador do Admin Web dono das Conversas do Playground. Só o proxy server-side do
 * Admin Web (que tem o Bearer) define `x-operator-id` (authUserId do Supabase ou `local`).
 */
export const OPERATOR_HEADER = "x-operator-id";
const OPERADOR_RE = /^[A-Za-z0-9._:@-]{1,128}$/;

function operadorDe(c: Context): string | null {
  const valor = c.req.header(OPERATOR_HEADER)?.trim();
  return valor && OPERADOR_RE.test(valor) ? valor : null;
}

function exigirOperador(c: Context): string {
  const operador = operadorDe(c);
  if (!operador) throw new GovernanceError("ENTRADA_INVALIDA", "Operador ausente (cabeçalho x-operator-id).");
  return operador;
}

function exigirOrganizacao(c: Context): string {
  const orgId = c.req.query("organizationId");
  if (!orgId || !isUuid(orgId)) throw new GovernanceError("ENTRADA_INVALIDA", "organizationId inválido.");
  return orgId;
}

function resumoConversa(record: PlaygroundConversaRecord): PlaygroundConversaResumo {
  const { operadorId: _operador, ...resumo } = record;
  return resumo;
}

/**
 * Grava cada execução do Playground ao vivo como turno da Conversa do Playground.
 * Só grava com operador + `playgroundConversa` + `sessionThreadId` UUID; falhas de
 * gravação nunca derrubam a simulação (vão para o log).
 */
function gravadorDeTurno(store: GovernanceStore, input: SimulateChatInput, operador: string | null) {
  const conversa = input.playgroundConversa;
  const conversaId = input.sessionThreadId;
  if (!operador || !conversa || !conversaId || !isUuid(conversaId)) return null;
  const inicio = Date.now();
  const enviadoEm = new Date(inicio).toISOString();
  const canal = input.channel ?? (input.isGroup ? "whatsapp_group" : "whatsapp_dm");
  const eventos: PlaygroundEventoGravado[] = [];
  return {
    registrar(evento: PlaygroundStreamEvent) {
      // `text-delta` é substituído pela resposta final; `ping`/`final` são do transporte.
      if (evento.type === "ping" || evento.type === "text-delta" || evento.type === "final") return;
      eventos.push({ t: Math.max(0, Date.now() - inicio), evento });
    },
    async salvar(
      estado: "ok" | "erro" | "interrompido",
      resposta: PlaygroundSimulateResponse | null,
      erro: { code: string; message: string } | null,
    ) {
      const sessoes =
        resposta?.sessionId && conversa.personaUserId ? { [`${conversa.personaUserId}:${canal}`]: resposta.sessionId } : {};
      try {
        await store.registrarTurnoPlayground(conversa.organizationId, {
          conversaId,
          operadorId: operador,
          personaUserId: conversa.personaUserId ?? null,
          personaNome: conversa.personaNome ?? input.senderName ?? "",
          canal,
          alvo: conversa.alvo,
          targetOrganizationId: conversa.targetOrganizationId ?? null,
          sessoes,
          texto: input.text,
          enviadoEm,
          estado,
          resposta,
          erro,
          eventos,
          duracaoMs: Date.now() - inicio,
        });
      } catch (error) {
        console.error("[playground] falha ao salvar o turno da conversa", conversaId, error);
      }
    },
  };
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function bearerAuth(token: string): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match || !safeEqual(match[1]!.trim(), token)) {
      return c.json({ error: "NAO_AUTENTICADO", mensagem: "Token de administração ausente ou inválido." }, 401);
    }
    await next();
  };
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new GovernanceError("ENTRADA_INVALIDA", "Corpo JSON inválido.");
  }
  return schema.parse(raw);
}

const AprovadorSchema = z.object({ userId: z.string().uuid(), organizationId: z.string().uuid() });

/**
 * Decisão de Tela Vermelha: `{ aprovador, decisao, justificativa? }` OU a forma simplificada
 * `{ decisao, justificativa?, aprovadorUserId? }` (resolve o aprovador Nível 4 da Organização).
 */
const DecisaoSchema = z.object({
  aprovador: AprovadorSchema.optional(),
  aprovadorUserId: z.string().uuid().optional(),
  decisao: z.enum(["aprovada", "rejeitada"]),
  justificativa: z.string().optional(),
});

/** Corpo opcional (DELETE sem corpo é válido). */
async function optionalBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | null> {
  const raw = await c.req.text();
  if (!raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GovernanceError("ENTRADA_INVALIDA", "Corpo JSON inválido.");
  }
  return schema.parse(parsed);
}

export type CreateAppOptions = ProductAdminOptions;

export function createApp(runtime: MaximaRuntime, options: CreateAppOptions = {}): Hono {
  const app = new Hono();
  const { store } = runtime;

  app.use(
    "*",
    cors({
      origin: "*",
      allowHeaders: ["Authorization", "Content-Type", "X-Organization-Id"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    }),
  );

  app.onError((error, c) => {
    if (error instanceof SkillValidationError) {
      return c.json({ error: error.code, mensagem: error.message, issues: error.issues, warnings: error.warnings }, 400);
    }
    if (error instanceof GovernanceError) {
      return c.json({ error: error.code, mensagem: error.message }, ERROR_STATUS[error.code] as 400);
    }
    if (error instanceof ZodError) {
      return c.json({ error: "ENTRADA_INVALIDA", issues: error.issues }, 400);
    }
    return c.json({ error: "ERRO_INTERNO", mensagem: "Erro interno." }, 500);
  });

  // -------------------------------------------------------------------------
  // Públicas
  // -------------------------------------------------------------------------
  app.get("/health", (c) =>
    c.json({
      status: "ok",
      servico: "@maxima/mastra-server",
      agentes: Object.keys(runtime.agents.all).length,
      skills: runtime.canonicalSkills.length,
      governanceStore: store.kind,
      memoria: runtime.memory?.kind ?? "desabilitada",
      storageMastra: {
        kind: runtime.storageStatus.kind,
        schema: runtime.storageStatus.schema,
        inicializado: runtime.storageStatus.inicializado,
        ...(runtime.storageStatus.erro ? { erro: runtime.storageStatus.erro } : {}),
      },
      sessoesWhatsapp: Object.keys(runtime.config.waha.sessions),
    }),
  );

  app.post("/webhooks/waha", async (c) => {
    const raw = await c.req.text();
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const signature = headers["x-webhook-hmac"] ?? headers["x-hub-signature-256"] ?? headers["x-signature"] ?? null;
    const result = await runtime.processWebhook(raw, { signature, headers });
    if (result.outcome === "invalid_signature") return c.json({ outcome: result.outcome }, 401);
    if (result.outcome === "invalid_payload") return c.json({ outcome: result.outcome }, 400);
    return c.json({ outcome: result.outcome, ...("reason" in result && result.reason ? { reason: result.reason } : {}) }, 200);
  });

  // -------------------------------------------------------------------------
  // Protegidas
  // -------------------------------------------------------------------------
  const auth = bearerAuth(runtime.config.adminToken);
  app.use("/api/*", auth);

  // Playground Multi-Persona: resposta completa com Raio-X (PlaygroundSimulateResponse).
  app.post("/api/chat/simulate", async (c) => {
    const input = await body(c, SimulateChatSchema);
    return c.json(await runtime.simulateChat(input));
  });

  // Playground ao vivo: NDJSON (um `PlaygroundStreamEvent` por linha) terminando em `final`.
  // Auth e validação do corpo acontecem ANTES do stream (erros 4xx continuam JSON).
  app.post("/api/chat/simulate/stream", async (c) => {
    const input = await body(c, SimulateChatSchema);
    const gravador = gravadorDeTurno(store, input, operadorDe(c));
    c.header("content-type", `${PLAYGROUND_STREAM_CONTENT_TYPE}; charset=utf-8`);
    c.header("cache-control", "no-store");
    c.header("x-accel-buffering", "no");
    const abort = new AbortController();
    const requestSignal = c.req.raw.signal;
    const onRequestAbort = () => abort.abort();
    if (requestSignal.aborted) abort.abort();
    else requestSignal.addEventListener("abort", onRequestAbort, { once: true });
    return stream(c, async (out) => {
      out.onAbort(() => abort.abort());
      // Escritas encadeadas: os eventos chegam síncronos do runtime e não podem esperar o cliente.
      let chain: Promise<unknown> = Promise.resolve();
      const send = (event: PlaygroundStreamEvent) => {
        gravador?.registrar(event);
        if (out.aborted || out.closed) return;
        const line = `${JSON.stringify(event)}\n`;
        chain = chain.then(() => out.write(line)).catch(() => abort.abort());
      };
      const ping = setInterval(() => send({ type: "ping" }), STREAM_PING_MS);
      try {
        const response = (await runtime.simulateChatStream(input, send, abort.signal)) as PlaygroundSimulateResponse;
        // Grava ANTES do `final`: quando o Admin Web recarrega a lista, o turno já está salvo.
        if (abort.signal.aborted) {
          await gravador?.salvar("interrompido", null, { code: CODIGO_INTERROMPIDO, message: "Execução interrompida pelo operador." });
        } else {
          await gravador?.salvar("ok", response, null);
        }
        send({ type: "final", response });
      } catch (error) {
        const erro = streamErrorOf(error);
        if (abort.signal.aborted) {
          await gravador?.salvar("interrompido", null, { code: CODIGO_INTERROMPIDO, message: "Execução interrompida pelo operador." });
        } else {
          await gravador?.salvar("erro", null, erro);
        }
        send({ type: "error", ...erro });
      } finally {
        clearInterval(ping);
        requestSignal.removeEventListener("abort", onRequestAbort);
        await chain;
      }
    });
  });

  // -------------------------------------------------------------------------
  // Conversas do Playground (histórico por operador — migration 0006)
  // -------------------------------------------------------------------------
  app.get("/api/chat/conversas", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const limit = Number(c.req.query("limit") ?? "") || undefined;
    const conversas = await store.listConversasPlayground(orgId, operador, limit ? { limit } : {});
    return c.json({ conversas: conversas.map(resumoConversa) });
  });
  app.get("/api/chat/conversas/:id", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const id = c.req.param("id");
    if (!isUuid(id)) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    const conversa = await store.getConversaPlayground(orgId, operador, id);
    if (!conversa) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    const { operadorId: _operador, ...detalhe } = conversa;
    return c.json(detalhe);
  });
  app.patch("/api/chat/conversas/:id", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const id = c.req.param("id");
    if (!isUuid(id)) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    const { titulo } = await body(c, RenomearPlaygroundConversaSchema);
    return c.json(resumoConversa(await store.renomearConversaPlayground(orgId, operador, id, titulo)));
  });
  app.delete("/api/chat/conversas/:id", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const id = c.req.param("id");
    if (!isUuid(id)) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    await store.deleteConversaPlayground(orgId, operador, id);
    return c.body(null, 204);
  });

  const admin = new Hono();
  const manager = runtime.agentManager;

  admin.get("/hierarchy", async (c) => {
    const orgId = c.req.query("organizationId");
    if (!orgId) {
      return c.json({
        total: AGENT_CATALOG.length,
        agentes: AGENT_CATALOG,
        skills: runtime.canonicalSkills.map((s) => s.frontmatter.name),
        arvore: buildHierarchyTree(),
      });
    }
    const { agentes, ocultos } = await manager.listEffectiveAgents(orgId);
    const catalog = await manager.getCatalog(orgId);
    return c.json({
      organizationId: orgId,
      total: agentes.length,
      agentes,
      ocultos,
      skills: [...new Set([...runtime.canonicalSkills, ...catalog.orgSkills].map((s) => s.frontmatter.name))],
      arvore: buildHierarchyTree((id) => catalog.byId.get(id)),
    });
  });

  // -------------------------------------------------------------------------
  // Máxima Agent Studio — Agentes (catálogo efetivo por Organização, ZERO restart)
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/agentes", async (c) => c.json(await manager.listEffectiveAgents(c.req.param("orgId"))));
  admin.post("/organizacoes/:orgId/agentes", async (c) => {
    const input = await body(c, CreateAgentRequestSchema);
    return c.json(await manager.createAgent(c.req.param("orgId"), input), 201);
  });
  admin.get("/organizacoes/:orgId/agentes/:agentId", async (c) =>
    c.json(await manager.getEffectiveAgent(c.req.param("orgId"), c.req.param("agentId"))),
  );
  admin.put("/organizacoes/:orgId/agentes/:agentId", async (c) => {
    const input = await body(c, UpdateAgentRequestSchema);
    return c.json(await manager.updateAgent(c.req.param("orgId"), c.req.param("agentId"), input));
  });
  admin.post("/organizacoes/:orgId/agentes/:agentId/clonar", async (c) => {
    const input = await body(c, CloneAgentRequestSchema);
    return c.json(await manager.cloneAgent(c.req.param("orgId"), c.req.param("agentId"), input), 201);
  });
  admin.delete("/organizacoes/:orgId/agentes/:agentId", async (c) => {
    const input = await optionalBody(c, z.object({ ator: AtorRefSchema.optional() }));
    return c.json(await manager.deleteAgent(c.req.param("orgId"), c.req.param("agentId"), input?.ator));
  });

  // -------------------------------------------------------------------------
  // Máxima Agent Studio — POPs / Skills (SKILL.md) com versões
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/skills", async (c) => c.json(await manager.listSkills(c.req.param("orgId"))));
  admin.post("/organizacoes/:orgId/skills", async (c) => {
    const input = await body(c, UpsertSkillRequestSchema);
    return c.json(await manager.createSkill(c.req.param("orgId"), input), 201);
  });
  admin.put("/organizacoes/:orgId/skills/:skillName", async (c) => {
    const input = await body(c, UpsertSkillRequestSchema);
    return c.json(await manager.updateSkill(c.req.param("orgId"), c.req.param("skillName"), input));
  });
  admin.delete("/organizacoes/:orgId/skills/:skillName", async (c) => {
    const input = await optionalBody(c, z.object({ ator: AtorRefSchema.optional() }));
    return c.json(await manager.deleteSkill(c.req.param("orgId"), c.req.param("skillName"), input?.ator));
  });
  admin.get("/organizacoes/:orgId/skills/:skillName/versoes", async (c) =>
    c.json(await manager.listSkillVersions(c.req.param("orgId"), c.req.param("skillName"))),
  );

  // Playground Multi-Persona
  admin.get("/organizacoes/:orgId/personas", async (c) => c.json(await manager.listPersonas(c.req.param("orgId"))));

  // Concessões de Ferramenta (segredos nunca retornam)
  admin.get("/organizacoes/:orgId/concessoes", async (c) => {
    const agentId = c.req.query("agentId");
    return c.json({ concessoes: await store.listConcessoes(c.req.param("orgId"), agentId ? { agentId } : {}) });
  });
  admin.post("/organizacoes/:orgId/concessoes", async (c) => {
    const input = await body(
      c,
      z.object({
        agentId: z.string().nullable().optional(),
        toolKey: z.string(),
        nome: z.string(),
        tipo: ConcessaoTipoSchema,
        modo: ConcessaoModoSchema,
        minNivelPermissao: NivelPermissaoSchema.optional(),
        endpointUrl: z.string().url().optional(),
        capabilities: z.array(z.string()).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        secret: z.string().optional(),
      }),
    );
    // O segredo é cifrado pelo store e nunca volta na resposta (apenas `hasSecret`).
    return c.json(await store.createConcessao(c.req.param("orgId"), input), 201);
  });

  // Telas Vermelhas
  admin.get("/organizacoes/:orgId/telas-vermelhas", async (c) => {
    const status = c.req.query("status");
    const filtro = status === "aberta" || status === "aprovada" || status === "rejeitada" ? { status } : {};
    return c.json({ telasVermelhas: await store.listTelasVermelhas(c.req.param("orgId"), filtro as never) });
  });
  admin.get("/organizacoes/:orgId/telas-vermelhas/:id", async (c) => {
    const tela = await store.getTelaVermelha(c.req.param("orgId"), c.req.param("id"));
    if (!tela) throw new GovernanceError("NAO_ENCONTRADO", "Tela Vermelha não encontrada.");
    return c.json(tela);
  });
  admin.post("/organizacoes/:orgId/telas-vermelhas/:id/decidir", async (c) => {
    const input = await body(c, DecisaoSchema);
    const orgId = c.req.param("orgId");
    const aprovador =
      input.aprovador ??
      (input.aprovadorUserId ? await manager.resolveUserRef(orgId, input.aprovadorUserId) : await manager.resolveAtor(orgId));
    if (!aprovador) {
      throw new GovernanceError("NIVEL_INSUFICIENTE", "Nenhum aprovador Nível 4 disponível para esta Organização.");
    }
    const out = await runtime.resumeCriticalWorkflow({
      organizationId: orgId,
      telaVermelhaId: c.req.param("id"),
      aprovador,
      decisao: input.decisao,
      ...(input.justificativa ? { justificativa: input.justificativa } : {}),
    });
    return c.json(out);
  });

  // Agentes dinâmicos + arquiteto
  admin.get("/organizacoes/:orgId/agentes-dinamicos", async (c) =>
    c.json({ agentes: await store.listAgentesDinamicos(c.req.param("orgId")) }),
  );
  admin.post("/organizacoes/:orgId/arquiteto/propor", async (c) => {
    const input = await body(c, ArchitectProposalSchema.omit({ organizationId: true, correlationId: true }).extend({ correlationId: z.string().optional() }));
    const out = await runtime.proposeAgent({
      ...input,
      organizationId: c.req.param("orgId"),
      correlationId: input.correlationId ?? `admin:arquiteto:${Date.now()}`,
    });
    return c.json(out, 201);
  });
  admin.post("/organizacoes/:orgId/agentes-dinamicos/:id/ativar", async (c) => {
    const input = await body(c, z.object({ aprovador: AprovadorSchema, justificativa: z.string().optional() }));
    const out = await runtime.activateAgent({
      organizationId: c.req.param("orgId"),
      agentId: c.req.param("id"),
      aprovador: input.aprovador,
      ...(input.justificativa ? { justificativa: input.justificativa } : {}),
    });
    return c.json(out);
  });

  // Organizações & Unidades (CRUD completo), Usuários & Papéis, Carteiras, Grupos,
  // Sessões WAHA, Concessões (edição/teste), Provedores de IA, Rotinas, Auditoria e
  // perfil do operador (migrations 0003 e 0004).
  registerProductAdminRoutes(admin, runtime, body, options);

  app.route("/api/admin", admin);
  return app;
}
