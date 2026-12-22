import type { Tool } from "@mastra/core/tools";
import type {
  AcaoIrreversivelTipo,
  ConcessaoFerramenta,
  ConcessaoModo,
  ConcessaoTipo,
} from "@maxima/shared-types";

/** Qualquer tool Mastra, independente dos schemas de entrada/saída. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = Tool<any, any, any, any, any, string, any>;

export type ToolSet = Record<string, AnyTool>;

/** Assinatura mínima de `fetch` — injetável para testes sem rede. */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Segredos já decifrados do cofre, indexados pelo `id` da Concessão de Ferramenta
 * (preferencial) ou pelo `toolKey`. Nunca são devolvidos em outputs de tools.
 */
export type DecryptedSecrets = Record<string, Record<string, string>>;

/** Natureza efetiva da operação exposta ao agente. */
export type OperacaoTipo = "leitura" | "escrita";

/** Metadados de governança de cada tool resolvida. */
export interface ResolvedToolMeta {
  toolId: string;
  grantId: string;
  toolKey: string;
  tipo: ConcessaoTipo;
  modo: ConcessaoModo;
  operacao: OperacaoTipo;
  acaoIrreversivel: AcaoIrreversivelTipo | null;
  capabilities: string[];
  /** `true` quando a execução passa pelo guard de Aprovação Humana. */
  hitlGuarded: boolean;
}

export interface SkippedItem {
  grantId: string;
  toolKey: string;
  item?: string;
  reason: string;
  detalhe?: string;
}

/** Resultado comum de todos os adapters. */
export interface AdapterBuildResult {
  tools: ToolSet;
  meta: Record<string, ResolvedToolMeta>;
  skipped: SkippedItem[];
}

/**
 * Aprovação Humana já concedida que libera UMA execução de uma tool de escrita. É fornecida
 * pelo servidor no momento da resolução — nunca pelo LLM — e fica vinculada à Organização, à
 * tool e ao hash do payload.
 */
export interface HitlApproval {
  /** Id do pedido liberado. */
  token: string;
  organizationId: string;
  toolId: string;
  /** sha256 do payload canônico do pedido. Sem ele, ou com outro conteúdo, nada executa. */
  payloadHash: string;
  /**
   * Última conferência antes do efeito externo: a reserva da execução ainda vale no banco. `false` = não
   * execute. Chamada uma vez; se devolveu `true`, a ferramenta começou.
   */
  confirmarReserva?: () => boolean | Promise<boolean>;
  approvedByUserId: string;
  approvedAt: string;
  expiresAt?: string;
}

/** Verificação adicional (ex.: assinatura/consulta à governança). */
export type HitlApprovalVerifier = (approval: HitlApproval) => boolean | Promise<boolean>;

export interface HitlGuardOptions {
  organizationId: string;
  approvals?: readonly HitlApproval[];
  verifier?: HitlApprovalVerifier;
  /** Tokens já consumidos (uso único). Compartilhado pelo ToolRegistry. */
  consumedTokens?: Set<string>;
  now?: () => Date;
}

/** Sinal estruturado devolvido no lugar da execução de uma escrita sem aprovação. */
export interface HitlRequiredResult {
  status: "HITL_REQUIRED";
  acaoIrreversivel: AcaoIrreversivelTipo | null;
  organizationId: string;
  toolId: string;
  toolKey: string;
  payload: unknown;
  payloadHash: string;
  minNivelAprovador: number;
  /** Nome de quem recebe, lido pela própria ferramenta na fonte. */
  destino?: string;
  executado: false;
  mensagemUsuario: string;
}

/** Erro estruturado de ferramenta (nunca inventar dados quando a fonte falha). */
export interface ToolErrorResult {
  status: "ERRO_FERRAMENTA";
  code: string;
  mensagem: string;
  httpStatus?: number;
}

export interface AdapterBaseOptions {
  grant: ConcessaoFerramenta;
  secrets?: Record<string, string>;
  fetch?: FetchLike;
  hitl?: Omit<HitlGuardOptions, "organizationId"> & { organizationId?: string };
}

export function toolError(code: string, mensagem: string, httpStatus?: number): ToolErrorResult {
  return httpStatus === undefined
    ? { status: "ERRO_FERRAMENTA", code, mensagem }
    : { status: "ERRO_FERRAMENTA", code, mensagem, httpStatus };
}

export function emptyBuildResult(): AdapterBuildResult {
  return { tools: {}, meta: {}, skipped: [] };
}

/** Normaliza identificadores para o formato aceito por provedores de LLM. */
export function sanitizeToolId(raw: string): string {
  const cleaned = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return cleaned.slice(0, 64) || "tool";
}
