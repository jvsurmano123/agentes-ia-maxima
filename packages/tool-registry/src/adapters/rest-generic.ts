import { createTool } from "@mastra/core/tools";
import { AcaoIrreversivelTipoSchema, ConcessaoModoSchema } from "@maxima/shared-types";
import { z } from "zod";
import { comEscopoDoServidor, EscopoDaConcessaoSchema, pareceCampoDeEscopo, type CodigoDeRecusa } from "../escopo-servidor.js";
import { withHitlGuard } from "../hitl.js";
import {
  emptyBuildResult,
  sanitizeToolId,
  toolError,
  type AdapterBaseOptions,
  type AdapterBuildResult,
  type AnyTool,
} from "../types.js";
import { HttpToolError, httpRequest, resolveFetch } from "./http.js";

/**
 * Adapter REST/Webhook genérico e declarativo. Qualquer Organização pluga APIs legadas
 * (ERP OB, Central Máxima, MaxSync, TOTVS, webhooks…) descrevendo as operações em
 * `ConcessaoFerramenta.config` — sem código novo no núcleo da plataforma.
 *
 * Exemplo de `config`:
 * ```json
 * {
 *   "baseUrl": "https://erp.exemplo.com.br/api/v1",
 *   "auth": { "tipo": "bearer", "secretKey": "token" },
 *   "headersFromSecrets": { "X-Tenant-Id": "tenantId" },
 *   "operations": [
 *     { "id": "consultar_estoque", "description": "Consulta saldo de estoque por produto",
 *       "method": "GET", "path": "/estoque/{produtoId}",
 *       "params": { "produtoId": { "type": "string", "required": true } } },
 *     { "id": "lancar_pedido", "description": "Lança pedido de compra no ERP",
 *       "method": "POST", "path": "/pedidos", "acaoIrreversivel": "fechamento_compra",
 *       "params": { "fornecedorId": { "type": "string", "required": true },
 *                   "valor": { "type": "number", "required": true } } }
 *   ]
 * }
 * ```
 *
 * Regras estritas:
 * - Concessão `leitura`: apenas operações `GET` não marcadas como escrita são expostas
 *   (e o executor recusa qualquer outro método em tempo de execução).
 * - Concessão `escrita_hitl`: operações de escrita passam pelo guard de Aprovação Humana
 *   e devolvem `HITL_REQUIRED` sem aprovação válida.
 * - Fazenda, Organização e tenant vêm do servidor (`escopoServidor`), nunca do modelo.
 * - Segredo referenciado e ausente no cofre ⇒ concessão não exposta (fail-closed).
 */

const ParamTypeSchema = z.enum(["string", "number", "integer", "boolean", "array", "object"]);

export const RestParamSchema = z.object({
  type: ParamTypeSchema.default("string"),
  description: z.string().optional(),
  required: z.boolean().default(false),
  in: z.enum(["path", "query", "body", "header"]).optional(),
  enum: z.array(z.string()).min(1).optional(),
});
export type RestParam = z.infer<typeof RestParamSchema>;

const MethodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export const RestOperationSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/, "Use apenas letras, números, _ ou -"),
  description: z.string().min(5),
  method: MethodSchema.default("GET"),
  path: z.string().default(""),
  modo: ConcessaoModoSchema.optional(),
  acaoIrreversivel: AcaoIrreversivelTipoSchema.nullable().optional(),
  params: z.record(z.string().regex(/^[a-zA-Z0-9_.-]+$/), RestParamSchema).default({}),
  responsePath: z.string().optional(),
  capabilities: z.array(z.string()).default([]),
});
export type RestOperation = z.infer<typeof RestOperationSchema>;

export const RestAuthSchema = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("none") }),
  z.object({ tipo: z.literal("bearer"), secretKey: z.string().min(1).default("token") }),
  z.object({
    tipo: z.literal("api_key_header"),
    headerName: z.string().min(1),
    secretKey: z.string().min(1).default("apiKey"),
    prefix: z.string().optional(),
  }),
  z.object({
    tipo: z.literal("api_key_query"),
    paramName: z.string().min(1),
    secretKey: z.string().min(1).default("apiKey"),
  }),
  z.object({
    tipo: z.literal("basic"),
    usernameKey: z.string().min(1).default("username"),
    passwordKey: z.string().min(1).default("password"),
  }),
  z.object({
    tipo: z.literal("oauth2"),
    secretKey: z.string().min(1).default("access_token"),
    issuer: z.string().url().optional(),
    authorizationEndpoint: z.string().url().optional(),
    tokenEndpoint: z.string().url().optional(),
    registrationEndpoint: z.string().url().optional(),
    clientId: z.string().min(1).optional(),
    scopes: z.array(z.string().min(1)).optional(),
    resource: z.string().url().optional(),
  }),
]);
export type RestAuth = z.infer<typeof RestAuthSchema>;

export const RestGrantConfigSchema = z.object({
  baseUrl: z.string().url().optional(),
  auth: RestAuthSchema.default({ tipo: "none" }),
  /** `{ "Nome-Do-Header": "chaveNoCofre" }` — valores vêm dos segredos decifrados. */
  headersFromSecrets: z.record(z.string(), z.string()).default({}),
  staticHeaders: z.record(z.string(), z.string()).default({}),
  timeoutMs: z.number().int().positive().max(120_000).default(15_000),
  maxResponseChars: z.number().int().positive().max(2_000_000).default(200_000),
  allowInsecureHttp: z.boolean().default(false),
  ...EscopoDaConcessaoSchema.shape,
  operations: z.array(RestOperationSchema).min(1).optional(),
  // Atalho para concessão de operação única (id = toolKey).
  description: z.string().optional(),
  method: MethodSchema.optional(),
  path: z.string().optional(),
  params: z.record(z.string(), RestParamSchema).optional(),
  responsePath: z.string().optional(),
  acaoIrreversivel: AcaoIrreversivelTipoSchema.nullable().optional(),
});
export type RestGrantConfig = z.infer<typeof RestGrantConfigSchema>;

export type RestAdapterOptions = AdapterBaseOptions & {
  now?: () => Date;
  aoRecusar?: (recusa: { organizationId: string; concessaoId: string; toolId: string; code: CodigoDeRecusa }) => void | Promise<void>;
};

export function isWriteOperation(op: RestOperation): boolean {
  return op.method !== "GET" || op.modo === "escrita_hitl";
}

function paramLocation(name: string, param: RestParam, op: RestOperation): "path" | "query" | "body" | "header" {
  if (param.in) return param.in;
  if (op.path.includes(`{${name}}`)) return "path";
  return op.method === "GET" || op.method === "DELETE" ? "query" : "body";
}

/** Trechos que não mudam de quem é o id: `/fazendas/detalhe/{id}`, `/fazendas/por-id/{id}`. */
const TRECHO_NEUTRO = /^(?:por|by|id|codigo|code|uuid|slug|nome|name|detalhes?|details?|buscar|consultar|get|show|ver|[-_])+$/i;

/** Em `/fazendas/{id}`, o `id` escolhe a fazenda mesmo com nome genérico. */
function apelidosDeTenant(path: string): Record<string, string> {
  const apelidos: Record<string, string> = {};
  const trechos = path.split(/[/?&]/).filter(Boolean);
  trechos.forEach((trecho, i) => {
    for (const { 1: nome = "", index } of trecho.matchAll(/\{([^{}]+)\}/g)) {
      // O dono do id vem colado (`fazenda-{id}`) ou no trecho fixo anterior.
      const colado = trecho.slice(0, index).replace(/\{[^{}]*\}/g, "").replace(/[^\p{L}\p{N}]+$/u, "");
      const anterior = trechos.slice(0, i).reverse().find((t) => !TRECHO_NEUTRO.test(t)) ?? "";
      const recurso = colado && !TRECHO_NEUTRO.test(colado) ? colado : anterior;
      if (recurso.includes("{") || !pareceCampoDeEscopo(recurso) || pareceCampoDeEscopo(nome)) continue;
      apelidos[nome] = `${recurso}_${/^(id|uuid)$/i.test(nome) ? "id" : nome}`;
    }
  });
  return apelidos;
}

/** O que a operação consulta: o último trecho fixo do caminho (`/fazendas?id=`) ou, sem caminho, o id dela. */
function recursoDaOperacao(op: RestOperation): string {
  const ultimo = op.path.split(/[/?]/).filter((t) => t && !TRECHO_NEUTRO.test(t)).at(-1) ?? "";
  if (ultimo.startsWith("{")) return "";
  const fimDoId = op.id.split(/[_-]|(?<=[a-z])(?=[A-Z])/).at(-1) ?? "";
  return `${ultimo} ${pareceCampoDeEscopo(fimDoId) ? op.id : ""}`.trim();
}

function paramToZod(param: RestParam): z.ZodType {
  let schema: z.ZodType;
  switch (param.type) {
    case "number":
      schema = z.number();
      break;
    case "integer":
      schema = z.number().int();
      break;
    case "boolean":
      schema = z.boolean();
      break;
    case "array":
      schema = z.array(z.unknown());
      break;
    case "object":
      schema = z.record(z.string(), z.unknown());
      break;
    default:
      schema = param.enum ? z.enum(param.enum as [string, ...string[]]) : z.string();
  }
  if (param.description) schema = schema.describe(param.description);
  return param.required ? schema : schema.optional();
}

function pick(data: unknown, path?: string): unknown {
  if (!path) return data;
  let current: unknown = data;
  for (const segment of path.split(".").filter(Boolean)) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function hasUnsafeHeaderChars(value: string): boolean {
  return /[\r\n]/.test(value);
}

interface AuthMaterial {
  headers: Record<string, string>;
  query: Record<string, string>;
}

/** Monta cabeçalhos/query de autenticação a partir dos segredos. Lança se faltar segredo. */
export function buildAuthMaterial(
  auth: RestAuth,
  headersFromSecrets: Record<string, string>,
  secrets: Record<string, string>,
): AuthMaterial {
  const headers: Record<string, string> = {};
  const query: Record<string, string> = {};
  const need = (key: string): string => {
    const value = secrets[key];
    if (value === undefined || value === "") {
      throw new HttpToolError(`Segredo "${key}" ausente no cofre.`, "SEGREDO_AUSENTE");
    }
    if (hasUnsafeHeaderChars(value)) {
      throw new HttpToolError(`Segredo "${key}" contém caracteres inválidos.`, "SEGREDO_INVALIDO");
    }
    return value;
  };
  switch (auth.tipo) {
    case "bearer":
      headers.authorization = `Bearer ${need(auth.secretKey)}`;
      break;
    case "api_key_header":
      headers[auth.headerName] = `${auth.prefix ?? ""}${need(auth.secretKey)}`;
      break;
    case "api_key_query":
      query[auth.paramName] = need(auth.secretKey);
      break;
    case "basic":
      headers.authorization = `Basic ${Buffer.from(`${need(auth.usernameKey)}:${need(auth.passwordKey)}`).toString("base64")}`;
      break;
    case "oauth2": {
      const token = secrets[auth.secretKey] ?? secrets.access_token ?? secrets.token;
      if (!token) {
        throw new HttpToolError(
          `Autenticação OAuth pendente: a equipe Máxima precisa refazer o login desta conexão antes do uso.`,
          "SEGREDO_AUSENTE",
        );
      }
      if (hasUnsafeHeaderChars(token)) {
        throw new HttpToolError(`Token OAuth contém caracteres inválidos.`, "SEGREDO_INVALIDO");
      }
      headers.authorization = `Bearer ${token}`;
      break;
    }
    default:
      break;
  }
  for (const [header, secretKey] of Object.entries(headersFromSecrets)) {
    headers[header] = need(secretKey);
  }
  return { headers, query };
}

/**
 * Cria as tools REST/Webhook declaradas numa Concessão `rest_api`. Cada operação vira a
 * tool `${toolKey}_${operation.id}` (ou `${toolKey}` no atalho de operação única).
 */
export function createRestToolFromGrant(options: RestAdapterOptions): AdapterBuildResult {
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

  if (grant.tipo !== "rest_api") {
    skip("TIPO_INCOMPATIVEL", `Concessão do tipo ${grant.tipo} não é rest_api.`);
    return result;
  }
  const parsed = RestGrantConfigSchema.safeParse(grant.config ?? {});
  if (!parsed.success) {
    skip("CONFIG_INVALIDA", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    return result;
  }
  const config = parsed.data;

  const baseUrlRaw = config.baseUrl ?? grant.endpointUrl;
  if (!baseUrlRaw) {
    skip("CONFIG_INVALIDA", "Informe config.baseUrl ou endpointUrl na concessão.");
    return result;
  }
  const baseUrl = new URL(baseUrlRaw);
  if (baseUrl.protocol !== "https:" && !(config.allowInsecureHttp && baseUrl.protocol === "http:")) {
    skip("CONFIG_INVALIDA", "A API externa deve usar HTTPS.");
    return result;
  }

  let operations: RestOperation[];
  let singleOperation = false;
  if (config.operations) {
    operations = config.operations;
  } else if (config.path !== undefined || config.method !== undefined) {
    singleOperation = true;
    const single = RestOperationSchema.safeParse({
      id: sanitizeToolId(grant.toolKey),
      description: config.description ?? grant.nome,
      method: config.method ?? "GET",
      path: config.path ?? "",
      params: config.params ?? {},
      responsePath: config.responsePath,
      acaoIrreversivel: config.acaoIrreversivel,
    });
    if (!single.success) {
      skip("CONFIG_INVALIDA", single.error.issues.map((i) => i.message).join("; "));
      return result;
    }
    operations = [single.data];
  } else {
    skip("CONFIG_INVALIDA", "Nenhuma operação declarada em config.operations.");
    return result;
  }

  let auth: AuthMaterial;
  try {
    auth = buildAuthMaterial(config.auth, config.headersFromSecrets, options.secrets ?? {});
  } catch (error) {
    const e = error as HttpToolError;
    skip(e.code ?? "SEGREDO_AUSENTE", e.message);
    return result;
  }

  const fetchImpl = resolveFetch(options.fetch);
  const now = options.now ?? (() => new Date());
  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  const hitlOptions = {
    ...(options.hitl ?? {}),
    organizationId: options.hitl?.organizationId ?? grant.organizationId,
  };

  for (const op of operations) {
    const toolId = singleOperation ? sanitizeToolId(grant.toolKey) : sanitizeToolId(`${grant.toolKey}_${op.id}`);
    const write = isWriteOperation(op);

    if (write && grant.modo === "leitura") {
      skip(
        "OPERACAO_ESCRITA_EM_CONCESSAO_LEITURA",
        `Operação ${op.method} ${op.path} exige concessão escrita_hitl.`,
        toolId,
      );
      continue;
    }
    if (result.tools[toolId]) {
      skip("ID_DUPLICADO", `Operação duplicada: ${toolId}.`, toolId);
      continue;
    }

    const shape: Record<string, z.ZodType> = {};
    for (const [name, param] of Object.entries(op.params)) shape[name] = paramToZod(param);

    const raw = createTool({
      id: toolId,
      description: `[${grant.nome}] ${op.description}`,
      inputSchema: z.object(shape),
      execute: async (input: Record<string, unknown>) => {
        // Defesa em profundidade: nunca escreve com concessão de leitura.
        if (grant.modo === "leitura" && op.method !== "GET") {
          return toolError("ESCRITA_NAO_CONCEDIDA", "Esta concessão permite apenas leitura.");
        }
        let path = op.path;
        const headers: Record<string, string> = { ...config.staticHeaders };
        const query: Array<[string, string]> = [];
        const body: Record<string, unknown> = {};
        let hasBody = false;

        for (const [name, param] of Object.entries(op.params)) {
          const value = input[name];
          const where = paramLocation(name, param, op);
          if (value === undefined || value === null) {
            if (where === "path") return toolError("PARAMETRO_AUSENTE", `Parâmetro de caminho "${name}" é obrigatório.`);
            continue;
          }
          switch (where) {
            case "path": {
              const text = String(value);
              if (text === "." || text === ".." || text.length === 0) {
                return toolError("PARAMETRO_INVALIDO", `Valor inválido para "${name}".`);
              }
              path = path.split(`{${name}}`).join(encodeURIComponent(text));
              break;
            }
            case "query":
              if (Array.isArray(value)) for (const v of value) query.push([name, String(v)]);
              else query.push([name, typeof value === "object" ? JSON.stringify(value) : String(value)]);
              break;
            case "header": {
              const text = String(value);
              if (hasUnsafeHeaderChars(text)) return toolError("PARAMETRO_INVALIDO", `Cabeçalho "${name}" inválido.`);
              headers[name] = text;
              break;
            }
            default:
              body[name] = value;
              hasBody = true;
          }
        }

        const url = new URL(baseUrl.toString());
        const relative = path ? (path.startsWith("/") ? path : `/${path}`) : "";
        url.pathname = `${basePath}${relative}` || "/";
        for (const [k, v] of query) url.searchParams.append(k, v);
        for (const [k, v] of Object.entries(auth.query)) url.searchParams.set(k, v);
        if (url.origin !== baseUrl.origin || !url.pathname.startsWith(basePath)) {
          return toolError("URL_FORA_DO_ESCOPO", "A URL resultante sai do escopo concedido.");
        }
        // Cabeçalhos de autenticação sempre prevalecem sobre os declarados.
        Object.assign(headers, auth.headers);

        try {
          const res = await httpRequest(fetchImpl, url, {
            method: op.method,
            headers,
            ...(hasBody && op.method !== "GET" ? { body } : {}),
            timeoutMs: config.timeoutMs,
            maxResponseChars: config.maxResponseChars,
          });
          return {
            fonte: grant.toolKey,
            operacao: op.id,
            httpStatus: res.status,
            consultadoEm: now().toISOString(),
            truncado: res.truncado,
            dados: pick(res.data, op.responsePath),
          };
        } catch (error) {
          if (error instanceof HttpToolError) return toolError(error.code, error.message, error.httpStatus);
          return toolError("FALHA_FERRAMENTA", `Falha ao acionar ${grant.nome}.`);
        }
      },
    }) as AnyTool;

    const tool = write
      ? withHitlGuard(
          raw,
          {
            toolId,
            toolKey: grant.toolKey,
            acaoIrreversivel: op.acaoIrreversivel ?? null,
            descricaoAcao: `${op.method} ${grant.nome}: ${op.description}`,
          },
          hitlOptions,
        )
      : raw;

    result.tools[toolId] = comEscopoDoServidor(tool, {
      grant,
      escopo: config,
      recurso: recursoDaOperacao(op),
      apelidos: apelidosDeTenant(op.path),
      camposDeCaminho: Object.entries(op.params).filter(([nome, param]) => paramLocation(nome, param, op) === "path").map(([nome]) => nome),
      nomes: [op.id],
      nomesFixos: [...Object.keys(config.headersFromSecrets), ...Object.keys(config.staticHeaders)],
      aoRecusar: (code) => options.aoRecusar?.({ organizationId: grant.organizationId, concessaoId: grant.id, toolId, code }),
    });
    result.meta[toolId] = {
      toolId,
      grantId: grant.id,
      toolKey: grant.toolKey,
      tipo: grant.tipo,
      modo: grant.modo,
      operacao: write ? "escrita" : "leitura",
      acaoIrreversivel: write ? (op.acaoIrreversivel ?? null) : null,
      capabilities: [...(grant.capabilities ?? []), ...op.capabilities],
      hitlGuarded: write,
    };
  }
  return result;
}
