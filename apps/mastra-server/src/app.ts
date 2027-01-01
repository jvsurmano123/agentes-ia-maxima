/**
 * API HTTP (Hono) do `@maxima/mastra-server`.
 *
 * Públicas: `GET /health`, `POST /webhooks/waha` (HMAC do WAHA).
 * Protegidas por Bearer (`MASTRA_ADMIN_API_TOKEN`): `POST /api/chat/simulate`, `/api/chat/conversas`
 * (Conversas do Playground do operador em `x-operator-id`) e `/api/admin/*`
 * (Painel Administrativo: Organizações, Unidades, Usuários, Papéis, Carteiras,
 * Concessões, sessões WAHA, Telas Vermelhas, agentes dinâmicos e arquiteto).
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { stream } from "hono/streaming";
import {
  GovernanceError,
  isUuid,
  type GovernanceErrorCode,
  type GovernanceStore,
  type ConcessaoFerramentaRecord,
  type PlaygroundConversaRecord,
  type TelaVermelhaRecord,
} from "@maxima/governance-db";
import {
  AtorRefSchema,
  AtualizarPedidoAgenteRequestSchema,
  CloneAgentRequestSchema,
  ConcessaoModoSchema,
  ConcessaoTipoSchema,
  CreateAgentRequestSchema,
  EscopoRegistroSchema,
  mascararTexto,
  NIVEL_MINIMO_STUDIO,
  NivelPermissaoSchema,
  PedidoAgenteStatusSchema,
  PLAYGROUND_STREAM_CONTENT_TYPE,
  PromoverAgenteRequestSchema,
  RenomearPlaygroundConversaSchema,
  RestaurarAgenteRequestSchema,
  UpdateAgentRequestSchema,
  VoltarAoPadraoRequestSchema,
  type EscopoRegistro,
  type PlaygroundConversaResumo,
  type PlaygroundEventoGravado,
  type PlaygroundSimulateResponse,
  type PlaygroundStreamEvent,
  UpsertSkillRequestSchema,
} from "@maxima/shared-types";
import { z, ZodError } from "zod";
import { textoDoErro } from "./env.js";
import { registerCentralIaRoutes } from "./admin/central-ia-routes.js";
import { registerEscritorioRoutes } from "./admin/escritorio-routes.js";
import { exigirNivel, leituraPermitida, requireLeitura, requireNivel, rotaParaAuditoria } from "./admin/require-nivel.js";
import { registerWhatsappRoutes, type WhatsappRoutesOptions } from "./admin/whatsapp-routes.js";
import { exigirDecisaoPeloAdmin } from "./admin/liberacao-routes.js";
import { exigirConfigValido } from "./admin/avisos-concessao.js";
import { operadorSemLogin } from "./liberacao/operador-sem-login.js";
import { registerProductAdminRoutes, type ProductAdminOptions } from "./admin/product-routes.js";
import { SkillValidationError, type OperadorStudio } from "./agents/dynamic-manager.js";
import { atualizarPedido, listarPedidosDaFazenda, listarPedidosDasFazendas, reenviarAviso } from "./agents/pedidos-agente.js";
import { AGENT_CATALOG, buildHierarchyTree } from "./hierarchy/catalog.js";
import type { ControlePlayground, MaximaRuntime } from "./runtime.js";
import { SimulateChatSchema, type ResumeCriticalResult, type SimulateChatInput } from "./runtime.js";
import { ArchitectProposalSchema } from "./workflows/architect-sandbox.js";

declare module "hono" {
  interface ContextVariableMap {
    operadorResolvido: OperadorStudio;
  }
}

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
  ORGANIZACAO_INTERNA_UNICA: 422,
  COFRE_SEM_CHAVE_MESTRA: 503,
  SALVAGUARDA_CANONICA_PROTEGIDA: 422,
};

/** Intervalo do keep-alive (`ping`) do Playground ao vivo. */
const STREAM_PING_MS = 10_000;

/** Código/mensagem de erro no stream NDJSON (mesmo vocabulário das respostas JSON). */
function streamErrorOf(error: unknown): { code: string; message: string } {
  if (error instanceof GovernanceError) return { code: error.code, message: error.message };
  if (error instanceof ZodError) return { code: "ENTRADA_INVALIDA", message: "Entrada inválida." };
  return { code: "ERRO_INTERNO", message: "Erro interno." };
}

/** Nível mínimo para conversar no Playground: o turno lê e grava como a persona (ADR-0023). */
const NIVEL_PLAYGROUND = 2;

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

/** Quem não edita a concessão vê o que ela é e se está ativa, sem endereço, capacidades nem `config`. */
const concessaoParaLeitura = ({ id, organizationId, agentId, toolKey, nome, tipo, modo, minNivelPermissao, ativa }: ConcessaoFerramentaRecord) => ({
  id, organizationId, agentId, toolKey, nome, tipo, modo, minNivelPermissao, ativa,
});

/** O conteúdo da ação fica no servidor: quem decide lê o resumo e os campos de `/liberacoes`. */
const telaSemConteudo = ({ payloadExecutor: _conteudo, payloadHash: _hash, ...tela }: TelaVermelhaRecord) => tela;

function exigirOperador(c: Context): string {
  const operador = operadorDe(c);
  if (!operador) throw new GovernanceError("ENTRADA_INVALIDA", "Operador ausente (cabeçalho x-operator-id).");
  return operador;
}

async function registrarRecusaSemOperador(c: Context, store: GovernanceStore): Promise<void> {
  try {
    const interna = (await store.listAllOrganizacoes()).find((org) => org.tipo === "interna");
    if (!interna) return;
    const correlationId = `admin:operador-obrigatorio:${randomUUID()}`;
    await store.appendAuditLog(interna.id, {
      correlationId,
      eventType: "auth.operador_obrigatorio",
      payload: { correlationId, rota: rotaParaAuditoria(c), metodo: c.req.method },
    });
  } catch {
    // Best-effort: a recusa 401 vale mesmo se a auditoria falhar.
  }
}

/** Escrita pedida por login sem usuário ativo da equipe: a negativa também fica na trilha da Máxima (ADR-0023). */
async function registrarOperadorRecusado(c: Context, store: GovernanceStore, login: string): Promise<void> {
  try {
    const interna = (await store.listAllOrganizacoes()).find((org) => org.tipo === "interna");
    if (!interna) return;
    const usuario = await store.findUsuarioByAuthUserId(login);
    await store.appendAuditLog(interna.id, {
      correlationId: `admin:autorizacao-nivel:${randomUUID()}`,
      eventType: "admin.autorizacao_nivel",
      payload: {
        decisao: "negado",
        motivo: usuario ? "operador_inativo_ou_de_fora" : "login_sem_usuario",
        ...(usuario ? { operadorId: usuario.id } : {}),
        metodo: c.req.method,
        rota: rotaParaAuditoria(c),
      },
    });
  } catch {
    // Best-effort: a recusa 403 vale mesmo se a auditoria falhar.
  }
}

function exigirOrganizacao(c: Context): string {
  const orgId = c.req.query("organizationId");
  if (!orgId || !isUuid(orgId)) throw new GovernanceError("ENTRADA_INVALIDA", "organizationId inválido.");
  return orgId;
}

/** Camada do Studio (`?escopo=organizacao|modelo_fazenda`; padrão: a própria Organização). ADR-0012. */
function camadaDe(c: Context): { escopo: EscopoRegistro } {
  const valor = c.req.query("escopo");
  if (!valor) return { escopo: "organizacao" };
  const parsed = EscopoRegistroSchema.safeParse(valor);
  if (!parsed.success) throw new GovernanceError("ENTRADA_INVALIDA", "escopo deve ser 'organizacao' ou 'modelo_fazenda'.");
  return { escopo: parsed.data };
}

/** Escrita do Studio: camada + operador logado (registrado como ator, com o Nível real dele). */
function escritaDe(c: Context): { escopo: EscopoRegistro; operador: string | null } {
  return { ...camadaDe(c), operador: operadorDe(c) };
}

/** Filtro de status da fila de Pedidos de Agente (`?status=`). */
function filtroPedidos(c: Context): { status?: z.infer<typeof PedidoAgenteStatusSchema>; limit?: number } {
  const status = c.req.query("status");
  const limit = Number(c.req.query("limit") ?? "") || undefined;
  const parsed = status ? PedidoAgenteStatusSchema.safeParse(status) : null;
  if (parsed && !parsed.success) throw new GovernanceError("ENTRADA_INVALIDA", "status inválido.");
  return { ...(parsed?.success ? { status: parsed.data } : {}), ...(limit ? { limit } : {}) };
}

function resumoConversa(record: PlaygroundConversaRecord): PlaygroundConversaResumo {
  const { operadorId: _operador, ...resumo } = record;
  return resumo;
}

/**
 * Grava cada execução do Playground ao vivo como turno da Conversa do Playground.
 * Só grava com operador + `playgroundConversa` + `sessionThreadId` UUID; falhas de
 * gravação nunca derrubam a simulação (vão para o log). O turno sem resposta (erro ou interrupção)
 * guarda junto do erro as Organizações autorizadas, que decidem quem pode reler os eventos dele.
 */
function gravadorDeTurno(store: GovernanceStore, input: SimulateChatInput, operador: string | null) {
  const conversa = input.playgroundConversa;
  const conversaId = input.sessionThreadId;
  if (!operador || !conversa || !conversaId || !isUuid(conversaId)) return null;
  const inicio = Date.now();
  const enviadoEm = new Date(inicio).toISOString();
  const canal = input.channel ?? (input.isGroup ? "whatsapp_group" : "whatsapp_dm");
  const eventos: PlaygroundEventoGravado[] = [];
  const organizacoes = new Set<string>();
  return {
    autorizada(organizationId: string) {
      organizacoes.add(organizationId);
    },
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
          erro: erro && { ...erro, organizacoes: [...organizacoes] },
          eventos,
          duracaoMs: Date.now() - inicio,
        });
      } catch (error) {
        console.error("[playground] falha ao salvar o turno da conversa", conversaId, textoDoErro(error));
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

async function rawBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new GovernanceError("ENTRADA_INVALIDA", "Corpo JSON inválido.");
  }
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  return schema.parse(await rawBody(c));
}

const AprovadorSchema = z.object({ userId: z.string().uuid(), organizationId: z.string().uuid() });

/**
 * Decisão de Tela Vermelha: `{ aprovador, decisao, justificativa? }` OU a forma simplificada
 * `{ decisao, justificativa?, aprovadorUserId? }` (sem login, resolve um operador da Máxima com Nível 4 na Organização).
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

export type CreateAppOptions = ProductAdminOptions & {
  /** Número da Máxima e Grupos de Área (ADR-0015): segundo plano do kit e intervalo entre grupos. */
  whatsapp?: Pick<WhatsappRoutesOptions, "emSegundoPlano" | "intervaloKitMs">;
};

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
  app.get("/health", async (c) => {
    const driverKind = runtime.driver.driverKind ?? "in-memory";
    const checkWhatsapp = c.req.query("probe") === "whatsapp";
    let whatsappHealth: { status: "ok" | "degraded" | "offline"; detalhe: string; driver: string } = {
      status: driverKind === "in-memory" ? "degraded" : "ok",
      detalhe:
        driverKind === "evolution"
          ? "Evolution API v2 configurada (multi-sessão)"
          : driverKind === "waha"
            ? "WAHA Plus (GOWS) configurado"
            : "Driver em memória (defina EVOLUTION_BASE_URL + EVOLUTION_API_KEY)",
      driver: driverKind,
    };
    if (checkWhatsapp && runtime.driver.checkHealth) {
      const probe = await runtime.driver.checkHealth().catch((err: unknown) => ({ ok: false, detail: textoDoErro(err) }));
      // A rota é pública: o motivo do provedor fica só no registro do servidor.
      if (!probe.ok) console.warn("[health] o provedor de WhatsApp não respondeu:", mascararTexto(probe.detail));
      whatsappHealth = {
        status: probe.ok ? "ok" : "offline",
        detalhe: probe.ok ? "WhatsApp respondeu à verificação." : "WhatsApp não respondeu à verificação.",
        driver: driverKind,
      };
    }

    return c.json({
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
      },
      whatsappDriver: driverKind,
      whisperConfigurado: Boolean(runtime.config.whisper.baseUrl),
      sessoesWhatsapp: Object.keys(runtime.config.waha.sessions),
      services: {
        whatsapp: whatsappHealth,
        mastra: {
          status: "ok",
          detalhe: `${Object.keys(runtime.agents.all).length} agentes · ${runtime.canonicalSkills.length} POPs`,
        },
        supabase: {
          status: store.kind === "postgres" ? "ok" : "degraded",
          detalhe: store.kind === "postgres" ? "PostgreSQL RLS ativo" : "Modo em memória",
        },
      },
    });
  });

  const handleWhatsappWebhook = async (c: Context) => {
    const raw = await c.req.text();
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const signature =
      headers["x-webhook-hmac"] ??
      headers["x-webhook-secret"] ??
      headers["x-hub-signature-256"] ??
      headers["x-signature"] ??
      null;

    const { result, backgroundWork } = await runtime.processWebhookAsync(raw, { signature, headers });
    if (backgroundWork) {
      try {
        waitUntil(backgroundWork);
      } catch {
        // Fora do runtime da Vercel (ex.: testes ou Node local): executa sem derrubar a resposta.
        void backgroundWork;
      }
    }
    if (result.outcome === "invalid_signature") return c.json({ outcome: result.outcome }, 401);
    if (result.outcome === "invalid_payload") return c.json({ outcome: result.outcome }, 400);
    return c.json(
      { outcome: result.outcome, ...("reason" in result && result.reason ? { reason: result.reason } : {}) },
      200,
    );
  };

  app.post("/webhooks/whatsapp", handleWhatsappWebhook);
  app.post("/webhooks/evolution", handleWhatsappWebhook);
  app.post("/webhooks/waha", handleWhatsappWebhook);

  // -------------------------------------------------------------------------
  // Protegidas
  // -------------------------------------------------------------------------
  const auth = bearerAuth(runtime.config.adminToken);
  app.use("/api/*", auth);

  // O Admin é da equipe Máxima (ADR-0012): o operador logado (`x-operator-id`) precisa ser usuário
  // ativo da Organização interna. `/auth/me` responde a qualquer login (diz se há acesso).
  app.use("/api/*", async (c, next) => {
    if (c.req.path.startsWith("/api/admin/auth/")) {
      await next();
      return;
    }
    const operador = operadorDe(c);
    if (!operador) {
      if (runtime.config.env === "production") {
        await registrarRecusaSemOperador(c, store);
        return c.json(
          { error: "OPERADOR_OBRIGATORIO", mensagem: "Cabeçalho x-operator-id é obrigatório em produção." },
          401,
        );
      }
      await next();
      return;
    }
    const resolvido = await runtime.agentManager.resolverOperador(operador).catch(async (error: unknown) => {
      if (error instanceof GovernanceError && error.code === "NAO_AUTORIZADO" && !["GET", "HEAD"].includes(c.req.method)) {
        await registrarOperadorRecusado(c, store, operador);
      }
      throw error;
    });
    c.set("operadorResolvido", resolvido);
    await next();
  });

  const nivelDeps = { store, manager: runtime.agentManager };
  /** Conversa salva do Playground: Nível 2 na Organização dela, com a mesma regra de quem atende no WhatsApp. */
  const exigirNaConversa = (c: Context, organizationId: string, acao: string, soNegativas = false) =>
    exigirNivel(c, NIVEL_PLAYGROUND, nivelDeps, { acao, organizationId, soNegativas, regra: "atendimento" });

  /**
   * O turno age como a persona: quem simula precisa do Nível 2, e nunca menos que o da persona, na
   * Organização que o runtime resolve para o turno (não a que o corpo diz). `aoAutorizarOrganizacao`
   * recebe cada Organização liberada.
   */
  function controleDoPlayground(
    c: Context,
    input: SimulateChatInput,
    aoAutorizarOrganizacao: (organizationId: string) => void = () => {},
  ): ControlePlayground {
    const operador = c.get("operadorResolvido");
    const conversa = input.playgroundConversa;
    const conversaId = input.sessionThreadId;
    const dono = operadorDe(c);
    return {
      operadorId: operador?.tipo === "equipe" ? operador.ref.userId : null,
      autorizar: async ({ organizationId, nivelPersona, correlationId }) => {
        const nivel = NivelPermissaoSchema.parse(Math.max(NIVEL_PLAYGROUND, nivelPersona));
        await exigirNivel(c, nivel, nivelDeps, {
          acao: "Simular conversa no Playground",
          // Quem atende com o Papel recortado por Unidade também simula o atendimento. Persona acima desse
          // Nível e número sem cadastro (sem Organização) continuam pedindo o Papel irrestrito.
          ...(organizationId ? { organizationId, ...(nivel === NIVEL_PLAYGROUND ? { regra: "atendimento" as const } : {}) } : {}),
          detalhes: { origem: "playground", correlationIdDoTurno: correlationId },
        });
        if (organizationId) aoAutorizarOrganizacao(organizationId);
      },
      ...(dono && conversa && conversaId && isUuid(conversaId)
        ? {
            textoDoTurno: async (correlationId: string) =>
              (await store.getConversaPlayground(conversa.organizationId, dono, conversaId))?.turnos.find(
                (t) => t.resposta?.correlationId === correlationId,
              )?.texto ?? null,
          }
        : {}),
    };
  }
  /** Corpo válido e Organização onde a conversa seria salva autorizada. */
  async function pedidoDeSimulacao(c: Context): Promise<SimulateChatInput> {
    const input = { ...(await body(c, SimulateChatSchema)), deliver: false };
    if (input.playgroundConversa) await exigirNaConversa(c, input.playgroundConversa.organizationId, "Salvar conversa do Playground", true);
    return input;
  }

  // O Playground é conversa de teste: nada sai pelo WhatsApp, peça o que pedir o corpo.
  // Playground Multi-Persona: resposta completa com Raio-X (PlaygroundSimulateResponse).
  app.post("/api/chat/simulate", async (c) => {
    const input = await pedidoDeSimulacao(c);
    return c.json(await runtime.simulateChat(input, controleDoPlayground(c, input)));
  });

  // Playground ao vivo: NDJSON (um `PlaygroundStreamEvent` por linha) terminando em `final`.
  // Auth, validação do corpo e autorização do turno acontecem ANTES do stream (erros 4xx continuam JSON).
  app.post("/api/chat/simulate/stream", async (c) => {
    const input = await pedidoDeSimulacao(c);
    const gravador = gravadorDeTurno(store, input, operadorDe(c));
    const abort = new AbortController();
    const requestSignal = c.req.raw.signal;
    const onRequestAbort = () => abort.abort();
    if (requestSignal.aborted) abort.abort();
    else requestSignal.addEventListener("abort", onRequestAbort, { once: true });

    // O turno resolve a Organização e confere o Nível antes de rodar o agente. O stream só abre depois:
    // até lá, os eventos esperam; se o turno for recusado, a resposta é o 403 em JSON.
    const emEspera: PlaygroundStreamEvent[] = [];
    let enviar = (event: PlaygroundStreamEvent): void => void emEspera.push(event);
    let recusa: { erro: unknown } | null = null;
    const controle = controleDoPlayground(c, input, (organizationId) => gravador?.autorizada(organizationId));
    let liberar = (): void => {};
    const autorizado = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const execucao = runtime.simulateChatStream(
      input,
      (event) => {
        gravador?.registrar(event);
        enviar(event);
      },
      abort.signal,
      {
        ...controle,
        autorizar: (alvo) =>
          controle.autorizar(alvo).catch((erro: unknown) => {
            recusa = { erro };
            throw erro;
          }),
        aoAutorizar: liberar,
      },
    ) as Promise<PlaygroundSimulateResponse>;
    await Promise.race([autorizado, execucao.then(() => undefined, () => undefined)]);
    const recusado = recusa as { erro: unknown } | null;
    if (recusado) {
      requestSignal.removeEventListener("abort", onRequestAbort);
      throw recusado.erro;
    }
    c.header("content-type", `${PLAYGROUND_STREAM_CONTENT_TYPE}; charset=utf-8`);
    c.header("cache-control", "no-store");
    c.header("x-accel-buffering", "no");
    return stream(c, async (out) => {
      out.onAbort(() => abort.abort());
      // Escritas encadeadas: os eventos chegam síncronos do runtime e não podem esperar o cliente.
      let chain: Promise<unknown> = Promise.resolve();
      const send = (event: PlaygroundStreamEvent) => {
        if (out.aborted || out.closed) return;
        const line = `${JSON.stringify(event)}\n`;
        chain = chain.then(() => out.write(line)).catch(() => abort.abort());
      };
      enviar = send;
      for (const event of emEspera.splice(0)) send(event);
      const ping = setInterval(() => send({ type: "ping" }), STREAM_PING_MS);
      try {
        const response = await execucao;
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
    await exigirNaConversa(c, orgId, "Listar conversas do Playground", true);
    const conversas = await store.listConversasPlayground(orgId, operador, limit ? { limit } : {});
    return c.json({ conversas: conversas.map(resumoConversa) });
  });
  app.get("/api/chat/conversas/:id", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const id = c.req.param("id");
    if (!isUuid(id)) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    await exigirNaConversa(c, orgId, "Ler conversa do Playground", true);
    const conversa = await store.getConversaPlayground(orgId, operador, id);
    if (!conversa) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    // Um turno pela Carteira traz dados de outra Organização: a leitura vale para todas elas.
    const alvos = conversa.turnos.flatMap((t) => [t.resposta?.organizationId, t.resposta?.effectiveOrganizationId, ...(t.erro?.organizacoes ?? [])]);
    for (const alvo of new Set(alvos)) {
      if (alvo && alvo !== orgId) await exigirNaConversa(c, alvo, "Ler conversa do Playground", true);
    }
    // Turno sem resposta e sem as Organizações registradas: não dá para saber de quem são os eventos.
    if (conversa.turnos.some((t) => !t.resposta && t.eventos.length > 0 && !t.erro?.organizacoes?.length)) {
      await exigirNivel(c, 4, nivelDeps, { acao: "Ler conversa do Playground sem Organização registrada", soNegativas: true });
    }
    const { operadorId: _operador, turnos, ...detalhe } = conversa;
    return c.json({ ...detalhe, turnos: turnos.map((t) => ({ ...t, erro: t.erro && { code: t.erro.code, message: t.erro.message } })) });
  });
  app.patch("/api/chat/conversas/:id", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const id = c.req.param("id");
    if (!isUuid(id)) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    const { titulo } = await body(c, RenomearPlaygroundConversaSchema);
    await exigirNaConversa(c, orgId, "Renomear conversa do Playground");
    return c.json(resumoConversa(await store.renomearConversaPlayground(orgId, operador, id, titulo)));
  });
  app.delete("/api/chat/conversas/:id", async (c) => {
    const operador = exigirOperador(c);
    const orgId = exigirOrganizacao(c);
    const id = c.req.param("id");
    if (!isUuid(id)) throw new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
    await exigirNaConversa(c, orgId, "Excluir conversa do Playground");
    await store.deleteConversaPlayground(orgId, operador, id);
    return c.body(null, 204);
  });

  const admin = new Hono();
  registerEscritorioRoutes(admin, runtime, { nivelDeps, operadorDe });
  const manager = runtime.agentManager;
  const orgDaRota = (c: Context) => c.req.param("orgId")!;
  const lerPessoas = (acao: string) => requireLeitura(nivelDeps, acao);
  /** `C4`: Nível do Studio na Organização da rota. Publicar `ativo` exige também o `E4`, conferido no manager. */
  const exigirStudio = (acao: string) =>
    requireNivel(NIVEL_MINIMO_STUDIO, { store, manager }, {
      acao: (c) => (c.req.query("escopo") === "modelo_fazenda" ? `${acao} no Modelo Fazenda` : acao),
      organizationId: orgDaRota,
    });
  /** `E4`: Nível 4 efetivo na Organização da rota; o Nível 4 interno sem Carteira não passa em cliente. */
  const exigirEfetivo = (acao: string) => requireNivel(4, { store, manager }, { acao, organizationId: orgDaRota, regra: "efetivo" });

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
    const camada = camadaDe(c);
    const { agentes, ocultos, equipe } = await manager.listEffectiveAgents(orgId, camada);
    const catalog = await manager.getCatalog(orgId, camada);
    const daEquipe = new Set(catalog.definitions.map((d) => d.id));
    return c.json({
      organizationId: orgId,
      escopo: camada.escopo,
      equipe,
      total: agentes.length,
      agentes,
      ocultos,
      skills: [
        ...new Set(
          [...runtime.canonicalSkills.filter((s) => daEquipe.has(s.frontmatter.agentId)), ...catalog.orgSkills].map((s) => s.frontmatter.name),
        ),
      ],
      arvore: buildHierarchyTree((id) => catalog.byId.get(id)),
    });
  });

  // -------------------------------------------------------------------------
  // Máxima Agent Studio — Agentes (catálogo efetivo por Organização, ZERO restart)
  // -------------------------------------------------------------------------
  // Camada por `?escopo=`: a própria Organização (padrão) ou o Modelo Fazenda (só na interna).
  admin.get("/organizacoes/:orgId/agentes", async (c) => c.json(await manager.listEffectiveAgents(c.req.param("orgId"), camadaDe(c))));
  admin.post("/organizacoes/:orgId/agentes", exigirStudio("Criar agente"), async (c) => {
    const input = await body(c, CreateAgentRequestSchema);
    return c.json(await manager.createAgent(c.req.param("orgId"), input, escritaDe(c)), 201);
  });
  admin.get("/organizacoes/:orgId/agentes/:agentId", async (c) =>
    c.json(await manager.getEffectiveAgent(c.req.param("orgId"), c.req.param("agentId"), camadaDe(c))),
  );
  admin.put("/organizacoes/:orgId/agentes/:agentId", exigirStudio("Editar agente"), async (c) => {
    const raw = await rawBody(c);
    const input = UpdateAgentRequestSchema.parse(raw);
    // `irreversibleActions` não é editável pelo schema (ADR-0017): se vier no corpo tentando
    // remover ações herdadas, o manager recusa com 422 em vez de ignorar silenciosamente.
    const trazAcoes = raw !== null && typeof raw === "object" && "irreversibleActions" in raw;
    const extras = trazAcoes ? { irreversibleActions: (raw as Record<string, unknown>).irreversibleActions } : undefined;
    return c.json(await manager.updateAgent(c.req.param("orgId"), c.req.param("agentId"), input, escritaDe(c), extras));
  });
  // Prévia de impacto de uma mudança no Modelo Fazenda (nada é gravado).
  admin.post("/organizacoes/:orgId/agentes/:agentId/impacto", async (c) => {
    const input = await body(c, UpdateAgentRequestSchema);
    return c.json(await manager.impactoAgente(c.req.param("orgId"), c.req.param("agentId"), input));
  });
  admin.post("/organizacoes/:orgId/agentes/:agentId/clonar", exigirStudio("Clonar agente"), async (c) => {
    const input = await body(c, CloneAgentRequestSchema);
    return c.json(await manager.cloneAgent(c.req.param("orgId"), c.req.param("agentId"), input, escritaDe(c)), 201);
  });
  admin.delete("/organizacoes/:orgId/agentes/:agentId", exigirStudio("Excluir agente"), async (c) => {
    const input = await optionalBody(c, z.object({ ator: AtorRefSchema.optional() }));
    return c.json(await manager.deleteAgent(c.req.param("orgId"), c.req.param("agentId"), input?.ator, escritaDe(c)));
  });
  admin.post("/organizacoes/:orgId/agentes/:agentId/restaurar", exigirStudio("Restaurar agente"), async (c) => {
    const input = await optionalBody(c, RestaurarAgenteRequestSchema);
    return c.json(await manager.restaurarAgent(c.req.param("orgId"), c.req.param("agentId"), input?.ator, escritaDe(c)));
  });
  admin.post("/organizacoes/:orgId/agentes/:agentId/voltar-ao-padrao", exigirStudio("Voltar agente ao padrão"), async (c) => {
    const input = await body(c, VoltarAoPadraoRequestSchema);
    return c.json(await manager.voltarAoPadrao(c.req.param("orgId"), c.req.param("agentId"), input, escritaDe(c)));
  });
  // Agente exclusivo de uma fazenda → Modelo Fazenda (vale para todas as fazendas).
  admin.post("/organizacoes/:orgId/agentes/:agentId/promover", exigirStudio("Promover agente ao Modelo Fazenda"), async (c) => {
    const input = await optionalBody(c, PromoverAgenteRequestSchema);
    return c.json(await manager.promoverAgente(c.req.param("orgId"), c.req.param("agentId"), input?.ator, escritaDe(c)));
  });

  // -------------------------------------------------------------------------
  // Máxima Agent Studio — POPs / Skills (SKILL.md) com versões (mesma `?escopo=`)
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/skills", async (c) => c.json(await manager.listSkills(c.req.param("orgId"), camadaDe(c))));
  admin.post("/organizacoes/:orgId/skills", exigirStudio("Criar POP"), async (c) => {
    const input = await body(c, UpsertSkillRequestSchema);
    return c.json(await manager.createSkill(c.req.param("orgId"), input, escritaDe(c)), 201);
  });
  admin.put("/organizacoes/:orgId/skills/:skillName", exigirStudio("Editar POP"), async (c) => {
    const input = await body(c, UpsertSkillRequestSchema);
    return c.json(await manager.updateSkill(c.req.param("orgId"), c.req.param("skillName"), input, escritaDe(c)));
  });
  admin.post("/organizacoes/:orgId/skills/:skillName/impacto", async (c) =>
    c.json(await manager.impactoSkill(c.req.param("orgId"), c.req.param("skillName"))),
  );
  admin.delete("/organizacoes/:orgId/skills/:skillName", exigirStudio("Excluir POP"), async (c) => {
    const input = await optionalBody(c, z.object({ ator: AtorRefSchema.optional() }));
    return c.json(await manager.deleteSkill(c.req.param("orgId"), c.req.param("skillName"), input?.ator, escritaDe(c)));
  });
  admin.get("/organizacoes/:orgId/skills/:skillName/versoes", async (c) =>
    c.json(await manager.listSkillVersions(c.req.param("orgId"), c.req.param("skillName"), camadaDe(c))),
  );

  // Playground Multi-Persona
  admin.get("/organizacoes/:orgId/personas", lerPessoas("Listar personas"), async (c) => c.json(await manager.listPersonas(c.req.param("orgId"))));

  // Concessões de Ferramenta (segredos nunca retornam)
  admin.get("/organizacoes/:orgId/concessoes", async (c) => {
    const agentId = c.req.query("agentId");
    const orgId = c.req.param("orgId");
    const concessoes = await store.listConcessoes(orgId, agentId ? { agentId } : {});
    const operador = await manager.resolverOperador(operadorDe(c));
    const edita = operador.tipo === "dev" || (await manager.nivelDoOperador(operador, orgId)) >= 4;
    return c.json({ concessoes: edita ? concessoes : concessoes.map(concessaoParaLeitura) });
  });
  admin.post("/organizacoes/:orgId/concessoes", requireNivel(4, { store, manager }, { acao: "Criar concessão" }), async (c) => {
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
    await manager.assertAgenteAtendeOrganizacao(c.req.param("orgId"), input.agentId);
    exigirConfigValido(input);
    // O segredo é cifrado pelo store e nunca volta na resposta (apenas `hasSecret`).
    return c.json(await store.createConcessao(c.req.param("orgId"), input), 201);
  });

  // Telas Vermelhas
  admin.get("/organizacoes/:orgId/telas-vermelhas", lerPessoas("Listar Telas Vermelhas"), async (c) => {
    const status = c.req.query("status");
    const filtro = status === "aberta" || status === "aprovada" || status === "rejeitada" ? { status } : {};
    const telas = await store.listTelasVermelhas(c.req.param("orgId"), filtro as never);
    return c.json({ telasVermelhas: telas.map(telaSemConteudo) });
  });
  admin.get("/organizacoes/:orgId/telas-vermelhas/:id", lerPessoas("Ler Tela Vermelha"), async (c) => {
    const tela = await store.getTelaVermelha(c.req.param("orgId"), c.req.param("id"));
    if (!tela) throw new GovernanceError("NAO_ENCONTRADO", "Tela Vermelha não encontrada.");
    return c.json(telaSemConteudo(tela));
  });
  /** Pedido anterior ao Pedido de Liberação: a decisão fica registrada e nada roda. A resposta diz isso. */
  const comAvisoDoAntigo = (out: ResumeCriticalResult) =>
    out.status !== "sem_workflow"
      ? out
      : {
          ...out,
          mensagem:
            out.tela.status === "aprovada" && out.tela.motivo === "aprovacao_agente_sandbox"
              ? "Decisão registrada. Este pedido é antigo e não ativa o agente: ele segue em Sandbox. Para ativar, mude o Status dele no Agent Studio."
              : "Decisão registrada. Este pedido é antigo e não executa nada.",
        };
  admin.post("/organizacoes/:orgId/telas-vermelhas/:id/decidir", exigirEfetivo("Decidir Tela Vermelha"), async (c) => {
    const input = await body(c, DecisaoSchema);
    const orgId = c.req.param("orgId");
    await exigirDecisaoPeloAdmin(store, orgId);
    // Com login, quem decide é o operador (o Nível dele é conferido no store); sem login (dev), o informado ou o automático.
    const operador = await manager.resolverOperador(operadorDe(c));
    // Com login, Pedido de Liberação tem uma rota só, que também avisa quem espera. Aqui ficam as Telas anteriores a ele.
    if (operador.tipo === "equipe" && (await store.liberacao.obterPedido(orgId, c.req.param("id")))) {
      throw new GovernanceError("CONFLITO", "Este pedido é decidido em Liberações.");
    }
    const aprovador =
      operador.tipo === "equipe"
        ? operador.ref
        : (input.aprovador ??
          (input.aprovadorUserId ? await manager.resolveUserRef(orgId, input.aprovadorUserId) : await operadorSemLogin(store, orgId)));
    if (!aprovador) {
      throw new GovernanceError("NIVEL_INSUFICIENTE", "Nenhum operador da Máxima com Nível 4 nesta Organização para decidir.");
    }
    const out = await runtime.resumeCriticalWorkflow({
      organizationId: orgId,
      telaVermelhaId: c.req.param("id"),
      aprovador,
      decisao: input.decisao,
      ...(input.justificativa ? { justificativa: input.justificativa } : {}),
    });
    return c.json(comAvisoDoAntigo(out));
  });

  // Agentes dinâmicos + arquiteto
  admin.get("/organizacoes/:orgId/agentes-dinamicos", async (c) =>
    c.json({ agentes: await store.listAgentesDinamicos(c.req.param("orgId"), camadaDe(c)) }),
  );
  // Proposta do Arquiteto na camada atual do Studio (`?escopo=`): Máxima, Modelo Fazenda ou fazenda.
  admin.post("/organizacoes/:orgId/arquiteto/propor", exigirStudio("Propor agentes pelo Arquiteto"), async (c) => {
    const input = await body(
      c,
      ArchitectProposalSchema.omit({ organizationId: true, correlationId: true, escopo: true }).extend({ correlationId: z.string().optional() }),
    );
    const orgId = c.req.param("orgId");
    const camada = camadaDe(c);
    await manager.getCatalog(orgId, camada); // confere a camada (o Modelo só na Organização interna principal)
    const operador = await manager.resolverOperador(operadorDe(c));
    const { atorUserId } = await manager.autorizarAcaoStudio(orgId, { operador: operadorDe(c) }, "Propor agentes pelo Arquiteto");
    const out = await runtime.proposeAgent({
      ...input,
      organizationId: orgId,
      escopo: camada.escopo,
      solicitanteUserId: operador.tipo === "equipe" ? atorUserId : (input.solicitanteUserId ?? null),
      correlationId: input.correlationId ?? `admin:arquiteto:${Date.now()}`,
    });
    return c.json(out, 201);
  });
  admin.post("/organizacoes/:orgId/agentes-dinamicos/:id/ativar", exigirEfetivo("Ativar agente dinâmico"), async (c) => {
    const input = await body(c, z.object({ aprovador: AprovadorSchema.optional(), justificativa: z.string().optional() }));
    const orgId = c.req.param("orgId");
    await exigirDecisaoPeloAdmin(store, orgId);
    // Com login, quem aprova é o operador; sem login (dev), o informado ou o automático.
    const operador = await manager.resolverOperador(operadorDe(c));
    const aprovador = operador.tipo === "equipe" ? operador.ref : (input.aprovador ?? (await operadorSemLogin(store, orgId)));
    if (!aprovador) throw new GovernanceError("NIVEL_INSUFICIENTE", "Nenhum operador da Máxima com Nível 4 nesta Organização para decidir.");
    const out = await runtime.activateAgent({
      organizationId: orgId,
      agentId: c.req.param("id"),
      aprovador,
      ...(input.justificativa ? { justificativa: input.justificativa } : {}),
    });
    return c.json(comAvisoDoAntigo(out));
  });

  // -------------------------------------------------------------------------
  // Pedidos de Agente (fazenda → equipe Máxima). ADR-0012.
  // -------------------------------------------------------------------------
  const pedidosDeps = {
    store,
    manager,
    porteiro: runtime.operacao.porteiro,
    ...(options.now ? { now: options.now } : {}),
  };
  admin.get("/pedidos-agente", async (c) =>
    c.json({ pedidos: await listarPedidosDasFazendas(pedidosDeps, operadorDe(c), await leituraPermitida(c, nivelDeps), filtroPedidos(c)) }),
  );
  admin.get("/organizacoes/:orgId/pedidos-agente", lerPessoas("Listar Pedidos de Agente"), async (c) =>
    c.json({ pedidos: await listarPedidosDaFazenda(pedidosDeps, c.req.param("orgId"), filtroPedidos(c)) }),
  );
  admin.put("/organizacoes/:orgId/pedidos-agente/:pedidoId", exigirStudio("Atender Pedido de Agente"), async (c) => {
    const input = await body(c, AtualizarPedidoAgenteRequestSchema);
    return c.json(await atualizarPedido(pedidosDeps, c.req.param("orgId"), c.req.param("pedidoId"), input, operadorDe(c)));
  });
  admin.post("/organizacoes/:orgId/pedidos-agente/:pedidoId/avisar", exigirStudio("Reenviar aviso de Pedido de Agente"), async (c) =>
    c.json(await reenviarAviso(pedidosDeps, c.req.param("orgId"), c.req.param("pedidoId"), operadorDe(c))),
  );

  // Organizações & Unidades (CRUD completo), Usuários & Papéis, Carteiras, Grupos,
  // Sessões WAHA, Concessões (edição/teste), Rotinas, Auditoria e
  // perfil do operador (migrations 0003 e 0004).
  registerProductAdminRoutes(admin, runtime, body, options);
  // Central de IA: Conexões e Funções de IA da plataforma (ADR-0014), só para o Nível 4.
  registerCentralIaRoutes(admin, runtime, body, { ...options, operadorDe });
  // Número da Máxima e Grupos de Área (ADR-0015): Nível 4 da Máxima, ou o CLC na Carteira dele.
  registerWhatsappRoutes(admin, runtime, body, {
    operadorDe,
    ...(options.now ? { now: options.now } : {}),
    ...(options.whatsapp ?? {}),
  });

  app.route("/api/admin", admin);
  return app;
}
