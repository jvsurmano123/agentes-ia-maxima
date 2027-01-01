import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { withHitlGuard } from "../hitl.js";
import {
  emptyBuildResult,
  toolError,
  type AdapterBaseOptions,
  type AdapterBuildResult,
  type FetchLike,
  type ResolvedToolMeta,
} from "../types.js";
import { HttpToolError, httpRequest, resolveFetch } from "./http.js";

/**
 * Adapter Open Finance Brasil via Pluggy.
 *
 * - `pluggy_listar_contas` e `pluggy_consultar_extrato`: somente leitura, restritos aos
 *   `itemIds` concedidos à Organização em `ConcessaoFerramenta.config.itemIds`.
 * - `pluggy_iniciar_pagamento`: **Ação Irreversível** (`pagamento_bancario`). Nunca liquida
 *   um pagamento: sem Aprovação Humana devolve `HITL_REQUIRED`; com aprovação apenas cria a
 *   solicitação de iniciação, que o titular precisa confirmar no app do banco.
 */

export const PLUGGY_TOOL_IDS = {
  LISTAR_CONTAS: "pluggy_listar_contas",
  CONSULTAR_EXTRATO: "pluggy_consultar_extrato",
  INICIAR_PAGAMENTO: "pluggy_iniciar_pagamento",
} as const;

export const PLUGGY_MIN_NIVEL_PAGAMENTO = 3;

/** Sem o nome de quem recebe, ninguém pode decidir: o pedido de liberação não é aberto. */
export const RECEBEDOR_SEM_NOME = "RECEBEDOR_SEM_NOME";
const PRAZO_DO_RECEBEDOR_MS = 5_000;

export const PluggyGrantConfigSchema = z.object({
  baseUrl: z.string().url().default("https://api.pluggy.ai"),
  itemIds: z.array(z.string().min(1)).default([]),
  valorMaximoPagamento: z.number().positive().optional(),
  callbackUrls: z
    .object({ success: z.string().url().optional(), error: z.string().url().optional() })
    .optional(),
  timeoutMs: z.number().int().positive().max(120_000).default(20_000),
});
export type PluggyGrantConfig = z.infer<typeof PluggyGrantConfigSchema>;

export interface PluggyAccount {
  id: string;
  itemId: string;
  type?: string;
  subtype?: string;
  name?: string;
  marketingName?: string | null;
  number?: string;
  balance?: number;
  currencyCode?: string;
  owner?: string | null;
}

export interface PluggyTransaction {
  id: string;
  accountId?: string;
  date: string;
  description: string;
  amount: number;
  type?: "CREDIT" | "DEBIT" | string;
  category?: string | null;
  balance?: number | null;
  currencyCode?: string;
  status?: string;
}

export interface PluggyTransactionsPage {
  results: PluggyTransaction[];
  total?: number;
  page?: number;
  totalPages?: number;
}

export interface PluggyPaymentRequestInput {
  amount: number;
  description: string;
  recipientId: string;
  callbackUrls?: { success?: string; error?: string };
}

export interface PluggyPaymentRequest {
  id: string;
  paymentUrl: string;
  status?: string;
}

/** Cliente Pluggy mínimo — injetável para testes sem credenciais reais. */
export interface PluggyClient {
  listAccounts(itemId: string, type?: "BANK" | "CREDIT"): Promise<PluggyAccount[]>;
  getAccount(accountId: string): Promise<PluggyAccount>;
  listTransactions(params: {
    accountId: string;
    from: string;
    to: string;
    page?: number;
    pageSize?: number;
  }): Promise<PluggyTransactionsPage>;
  /** Recebedor cadastrado. Só leitura. */
  getRecipient(recipientId: string): Promise<{ name?: string | null }>;
  createPaymentRequest(input: PluggyPaymentRequestInput): Promise<PluggyPaymentRequest>;
}

export interface PluggyHttpClientOptions {
  baseUrl?: string;
  clientId?: string;
  clientSecret?: string;
  /** API key já emitida (dispensa o /auth). */
  apiKey?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
}

/** Cliente HTTP real da API Pluggy (`X-API-KEY`, cache do token de 2h). */
export function createPluggyHttpClient(options: PluggyHttpClientOptions): PluggyClient {
  const fetchImpl = resolveFetch(options.fetch);
  const baseUrl = (options.baseUrl ?? "https://api.pluggy.ai").replace(/\/+$/, "");
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 20_000;
  let cached: { apiKey: string; expiresAt: number } | null = options.apiKey
    ? { apiKey: options.apiKey, expiresAt: Number.POSITIVE_INFINITY }
    : null;

  async function apiKey(): Promise<string> {
    if (cached && cached.expiresAt > now()) return cached.apiKey;
    if (!options.clientId || !options.clientSecret) {
      throw new HttpToolError("Credenciais Pluggy ausentes no cofre.", "SEGREDO_AUSENTE");
    }
    const res = await httpRequest(fetchImpl, `${baseUrl}/auth`, {
      method: "POST",
      body: { clientId: options.clientId, clientSecret: options.clientSecret },
      timeoutMs,
    });
    const key = (res.data as { apiKey?: string } | null)?.apiKey;
    if (!key) throw new HttpToolError("Pluggy não retornou apiKey.", "AUTH_INVALIDA");
    // Token Pluggy vale 2h; renova com folga de 10 min.
    cached = { apiKey: key, expiresAt: now() + 110 * 60_000 };
    return key;
  }

  async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const key = await apiKey();
    const res = await httpRequest(fetchImpl, `${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: { "X-API-KEY": key },
      body: init.body,
      timeoutMs,
    });
    return res.data as T;
  }

  return {
    async listAccounts(itemId, type) {
      const qs = new URLSearchParams({ itemId });
      if (type) qs.set("type", type);
      const data = await call<{ results?: PluggyAccount[] }>(`/accounts?${qs.toString()}`);
      return data?.results ?? [];
    },
    async getAccount(accountId) {
      return call<PluggyAccount>(`/accounts/${encodeURIComponent(accountId)}`);
    },
    async listTransactions({ accountId, from, to, page, pageSize }) {
      const qs = new URLSearchParams({ accountId, from, to });
      if (page) qs.set("page", String(page));
      if (pageSize) qs.set("pageSize", String(pageSize));
      const data = await call<PluggyTransactionsPage>(`/transactions?${qs.toString()}`);
      return { results: data?.results ?? [], total: data?.total, page: data?.page, totalPages: data?.totalPages };
    },
    async getRecipient(recipientId) {
      return call<{ name?: string | null }>(`/payments/recipients/${encodeURIComponent(recipientId)}`);
    },
    async createPaymentRequest(input) {
      return call<PluggyPaymentRequest>(`/payments/requests`, { method: "POST", body: input });
    },
  };
}

export interface PluggyAdapterOptions extends AdapterBaseOptions {
  client?: PluggyClient;
  now?: () => Date;
  prazoDoRecebedorMs?: number;
}

const DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD");

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function asToolError(error: unknown) {
  if (error instanceof HttpToolError) return toolError(error.code, error.message, error.httpStatus);
  return toolError("FALHA_PLUGGY", `Falha ao consultar o Open Finance: ${(error as Error)?.message ?? String(error)}`);
}

/** Cria as tools Pluggy a partir de uma Concessão `open_finance_pluggy`. */
export function createPluggyTools(options: PluggyAdapterOptions): AdapterBuildResult {
  const { grant } = options;
  const result = emptyBuildResult();
  const skip = (reason: string, detalhe?: string, item?: string) =>
    result.skipped.push({
      grantId: grant.id,
      toolKey: grant.toolKey,
      reason,
      ...(item ? { item } : {}),
      ...(detalhe ? { detalhe } : {}),
    });

  if (grant.tipo !== "open_finance_pluggy") {
    skip("TIPO_INCOMPATIVEL", `Concessão do tipo ${grant.tipo} não é open_finance_pluggy.`);
    return result;
  }
  const parsed = PluggyGrantConfigSchema.safeParse(grant.config ?? {});
  if (!parsed.success) {
    skip("CONFIG_INVALIDA", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    return result;
  }
  const config = parsed.data;
  if (config.itemIds.length === 0) {
    skip("CONFIG_INVALIDA", "Nenhum itemId (conexão bancária) concedido em config.itemIds.");
    return result;
  }

  const secrets = options.secrets ?? {};
  let client = options.client;
  if (!client) {
    if (!secrets.apiKey && !(secrets.clientId && secrets.clientSecret)) {
      skip("SEGREDO_AUSENTE", "Credenciais Pluggy (clientId/clientSecret ou apiKey) não encontradas no cofre.");
      return result;
    }
    client = createPluggyHttpClient({
      baseUrl: config.baseUrl,
      ...(secrets.clientId ? { clientId: secrets.clientId } : {}),
      ...(secrets.clientSecret ? { clientSecret: secrets.clientSecret } : {}),
      ...(secrets.apiKey ? { apiKey: secrets.apiKey } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      timeoutMs: config.timeoutMs,
    });
  }
  const pluggy = client;
  const allowedItems = new Set(config.itemIds);
  const now = options.now ?? (() => new Date());
  const capabilities = grant.capabilities ?? [];

  const meta = (toolId: string, operacao: "leitura" | "escrita"): ResolvedToolMeta => ({
    toolId,
    grantId: grant.id,
    toolKey: grant.toolKey,
    tipo: grant.tipo,
    modo: grant.modo,
    operacao,
    acaoIrreversivel: operacao === "escrita" ? "pagamento_bancario" : null,
    capabilities,
    hitlGuarded: operacao === "escrita",
  });

  async function assertAccountAllowed(accountId: string): Promise<PluggyAccount | null> {
    const account = await pluggy.getAccount(accountId);
    if (!account || !allowedItems.has(account.itemId)) return null;
    return account;
  }

  // ---------------------------------------------------------------- leitura
  const listarContas = createTool({
    id: PLUGGY_TOOL_IDS.LISTAR_CONTAS,
    description:
      "Lista as contas bancárias/cartões das conexões Open Finance (Pluggy) concedidas à Organização, " +
      "com saldo consultado em tempo real. Somente leitura.",
    inputSchema: z.object({
      itemId: z.string().min(1).optional().describe("Conexão bancária específica; omita para todas as concedidas."),
      tipo: z.enum(["BANK", "CREDIT"]).optional(),
    }),
    execute: async (input) => {
      if (input.itemId && !allowedItems.has(input.itemId)) {
        return toolError("ITEM_NAO_CONCEDIDO", "Esta conexão bancária não foi concedida à Organização.");
      }
      const itemIds = input.itemId ? [input.itemId] : [...allowedItems];
      try {
        const contas = [];
        for (const itemId of itemIds) {
          const accounts = await pluggy.listAccounts(itemId, input.tipo);
          for (const a of accounts) {
            contas.push({
              id: a.id,
              itemId: a.itemId ?? itemId,
              tipo: a.type ?? null,
              subtipo: a.subtype ?? null,
              nome: a.marketingName ?? a.name ?? null,
              numero: a.number ?? null,
              titular: a.owner ?? null,
              saldo: typeof a.balance === "number" ? round2(a.balance) : null,
              moeda: a.currencyCode ?? "BRL",
            });
          }
        }
        return { fonte: "pluggy" as const, consultadoEm: now().toISOString(), quantidade: contas.length, contas };
      } catch (error) {
        return asToolError(error);
      }
    },
  });

  const consultarExtrato = createTool({
    id: PLUGGY_TOOL_IDS.CONSULTAR_EXTRATO,
    description:
      "Consulta em tempo real o extrato (transações) de uma conta Open Finance concedida, no período " +
      "informado. Somente leitura; nada é persistido na plataforma.",
    inputSchema: z.object({
      accountId: z.string().min(1),
      de: DateSchema,
      ate: DateSchema,
      pagina: z.number().int().min(1).default(1),
      tamanhoPagina: z.number().int().min(1).max(500).default(200),
    }),
    execute: async (input) => {
      if (input.de > input.ate) {
        return toolError("PERIODO_INVALIDO", "A data inicial é posterior à data final.");
      }
      try {
        const account = await assertAccountAllowed(input.accountId);
        if (!account) {
          return toolError("CONTA_NAO_CONCEDIDA", "Esta conta não pertence às conexões concedidas à Organização.");
        }
        const page = await pluggy.listTransactions({
          accountId: input.accountId,
          from: input.de,
          to: input.ate,
          page: input.pagina,
          pageSize: input.tamanhoPagina,
        });
        let totalCreditos = 0;
        let totalDebitos = 0;
        const transacoes = page.results.map((t) => {
          const debito = t.type ? t.type === "DEBIT" : t.amount < 0;
          const valor = round2(debito ? -Math.abs(t.amount) : Math.abs(t.amount));
          if (valor >= 0) totalCreditos += valor;
          else totalDebitos += valor;
          return {
            id: t.id,
            data: t.date.slice(0, 10),
            descricao: t.description,
            valor,
            tipo: debito ? ("debito" as const) : ("credito" as const),
            categoriaPluggy: t.category ?? null,
            saldoApos: typeof t.balance === "number" ? round2(t.balance) : null,
            status: t.status ?? null,
          };
        });
        return {
          fonte: "pluggy" as const,
          consultadoEm: now().toISOString(),
          accountId: input.accountId,
          periodo: { de: input.de, ate: input.ate },
          pagina: page.page ?? input.pagina,
          totalPaginas: page.totalPages ?? 1,
          totalTransacoes: page.total ?? transacoes.length,
          resumoPagina: {
            totalCreditos: round2(totalCreditos),
            totalDebitos: round2(totalDebitos),
            saldoLiquido: round2(totalCreditos + totalDebitos),
          },
          transacoes,
        };
      } catch (error) {
        return asToolError(error);
      }
    },
  });

  result.tools[listarContas.id] = listarContas;
  result.meta[listarContas.id] = meta(listarContas.id, "leitura");
  result.tools[consultarExtrato.id] = consultarExtrato;
  result.meta[consultarExtrato.id] = meta(consultarExtrato.id, "leitura");

  // ---------------------------------------------------------------- escrita (HITL)
  if (grant.modo !== "escrita_hitl") {
    skip("MODO_LEITURA", "Concessão em modo leitura: iniciação de pagamento não exposta.", PLUGGY_TOOL_IDS.INICIAR_PAGAMENTO);
    return result;
  }
  if ((grant.minNivelPermissao ?? 0) < PLUGGY_MIN_NIVEL_PAGAMENTO) {
    skip(
      "NIVEL_CONCESSAO_INSUFICIENTE",
      `Iniciação de pagamento exige concessão com minNivelPermissao >= ${PLUGGY_MIN_NIVEL_PAGAMENTO}.`,
      PLUGGY_TOOL_IDS.INICIAR_PAGAMENTO,
    );
    return result;
  }

  const iniciarPagamentoRaw = createTool({
    id: PLUGGY_TOOL_IDS.INICIAR_PAGAMENTO,
    description:
      "Prepara a iniciação de um pagamento via Open Finance (Pix/TED). NUNCA liquida o pagamento: " +
      "após Aprovação Humana apenas gera a solicitação que o titular confirma no app do banco.",
    inputSchema: z.object({
      valor: z.number().positive().describe("Valor em reais."),
      descricao: z.string().min(3).max(140),
      recipientId: z.string().min(1).describe("Id do recebedor cadastrado na Pluggy."),
      justificativa: z.string().min(5).describe("Motivo do pagamento para a trilha de auditoria."),
    }),
    execute: async (input) => {
      if (config.valorMaximoPagamento !== undefined && input.valor > config.valorMaximoPagamento) {
        return toolError(
          "VALOR_ACIMA_DO_LIMITE",
          `Valor acima do limite configurado para a Organização (R$ ${config.valorMaximoPagamento.toFixed(2)}).`,
        );
      }
      try {
        const request = await pluggy.createPaymentRequest({
          amount: round2(input.valor),
          description: input.descricao,
          recipientId: input.recipientId,
          ...(config.callbackUrls ? { callbackUrls: config.callbackUrls } : {}),
        });
        return {
          status: "AGUARDANDO_CONFIRMACAO_NO_BANCO" as const,
          acaoIrreversivel: "pagamento_bancario" as const,
          executadoPelaPlataforma: false as const,
          paymentRequestId: request.id,
          paymentUrl: request.paymentUrl,
          statusPluggy: request.status ?? null,
          mensagemUsuario:
            "Pagamento NÃO executado pela plataforma. A solicitação foi criada e precisa ser confirmada " +
            "pelo titular diretamente no app do banco, pelo endereço de confirmação informado.",
        };
      } catch (error) {
        return asToolError(error);
      }
    },
  });

  async function nomeDoRecebedor(recipientId: string): Promise<string | null> {
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<null>((resolve) => {
      relogio = setTimeout(() => resolve(null), options.prazoDoRecebedorMs ?? PRAZO_DO_RECEBEDOR_MS);
    });
    const leitura = pluggy.getRecipient(recipientId).then(
      (r) => (typeof r?.name === "string" && /[a-zà-ÿ]{2}/i.test(r.name) ? r.name.trim() : null),
      () => null,
    );
    try {
      return await Promise.race([leitura, prazo]);
    } finally {
      clearTimeout(relogio);
    }
  }

  const iniciarPagamento = withHitlGuard(
    iniciarPagamentoRaw,
    {
      toolId: iniciarPagamentoRaw.id,
      toolKey: grant.toolKey,
      acaoIrreversivel: "pagamento_bancario",
      minNivelAprovador: 4,
      descricaoAcao: "pagamento bancário via Open Finance",
      lerDestino: async (input) =>
        (await nomeDoRecebedor(String((input as { recipientId?: unknown }).recipientId))) ??
        toolError(RECEBEDOR_SEM_NOME, "O nome de quem vai receber não foi confirmado no cadastro do banco. O pedido de liberação não foi aberto e nada foi feito."),
    },
    {
      ...(options.hitl ?? {}),
      organizationId: options.hitl?.organizationId ?? grant.organizationId,
    },
  );
  result.tools[iniciarPagamento.id] = iniciarPagamento;
  result.meta[iniciarPagamento.id] = meta(iniciarPagamento.id, "escrita");
  return result;
}
