import type {
  AcaoIrreversivelTipo,
  AgentFront,
  AgentTier,
  ConcessaoModo,
  ConcessaoTipo,
  NivelPermissao,
  OrganizacaoTipo,
  SessionRiskProfile,
  TelaVermelhaStatus,
  Unidade,
} from "@maxima/shared-types";
import type { WahaSessionStatus } from "./types";

export const ROTULOS_TIPO_ORGANIZACAO: Record<OrganizacaoTipo, string> = {
  interna: "Máxima · interna",
  cliente: "Cliente",
};

export const ROTULOS_TIPO_UNIDADE: Record<Unidade["tipo"], string> = {
  fazenda: "Fazenda",
  fabrica: "Fábrica",
  filial: "Filial",
  holding: "Holding",
};

export const ROTULOS_FRONT: Record<AgentFront, string> = {
  estrutural: "Estrutural",
  interna: "Interna Máxima",
  cliente: "Clientes / Fazendas",
  ponte_b2b: "Ponte B2B",
};

export const ROTULOS_TIER: Record<AgentTier, string> = {
  0: "Nível 0 · Estrutural",
  1: "Nível 1 · Diretor de Domínio",
  2: "Nível 2 · Subagente Especialista",
};

export const ROTULOS_NIVEL_CURTO: Record<NivelPermissao, string> = {
  0: "0 · Leitura",
  1: "1 · Coleta",
  2: "2 · Gestão/Técnico",
  3: "3 · Controladoria/Pré-Lançamento",
  4: "4 · Master/Aprovação",
};

export const ROTULOS_MODO_CONCESSAO: Record<ConcessaoModo, string> = {
  leitura: "Leitura",
  escrita_hitl: "Escrita com HITL",
};

export const ROTULOS_TIPO_CONCESSAO: Record<ConcessaoTipo, string> = {
  mcp_http: "MCP HTTP",
  mcp_stdio: "MCP STDIO",
  open_finance_pluggy: "Open Finance (Pluggy)",
  rest_api: "REST / Webhook",
  ingestion_pipeline: "Ingestão de Dados",
  deterministic: "Ferramenta Determinística",
};

export const ROTULOS_MOTIVO_TELA: Record<
  NonNullable<import("@maxima/shared-types").TelaVermelha["motivo"]>,
  string
> = {
  divergencia_cross_model: "Divergência Cross-Model",
  violacao_regra_deterministica: "Violação de Regra Determinística",
  acao_irreversivel_hitl: "Ação Irreversível · HITL",
  violacao_margem_minima: "Violação de Margem Mínima",
  dupla_aprovacao_b2b: "Dupla Aprovação B2B",
  aprovacao_agente_sandbox: "Aprovação de Agente Sandbox",
};

export const ROTULOS_STATUS_TELA: Record<TelaVermelhaStatus | "substituida", string> = {
  aberta: "Aberta",
  aprovada: "Aprovada",
  rejeitada: "Rejeitada",
  expirada: "Expirada",
  substituida: "Substituída",
};

export const ROTULOS_ACAO_IRREVERSIVEL: Record<AcaoIrreversivelTipo, string> = {
  pagamento_bancario: "Pagamento bancário",
  emissao_boleto: "Emissão de boleto",
  prorrogacao_boleto: "Prorrogação de boleto",
  fechamento_compra: "Fechamento de compra",
  emissao_fiscal: "Emissão fiscal",
  envio_proposta_abaixo_margem: "Envio de proposta abaixo da margem",
  confirmacao_pedido_b2b: "Confirmação de pedido B2B",
  publicacao_marketing: "Publicação de marketing",
  ativacao_agente_sandbox: "Ativação de agente sandbox",
};

export const ROTULOS_PERFIL_RISCO: Record<SessionRiskProfile, string> = {
  internal: "Interna Máxima",
  farm: "Fazendas Clientes",
  commercial: "Comercial & B2B",
};

export const DESCRICOES_PERFIL_RISCO: Record<SessionRiskProfile, string> = {
  internal: "Diretoria e backoffice corporativo · cadência equilibrada",
  farm: "Operação de campo, grupos por Unidade e Organização cliente",
  commercial: "Prospecção e Ponte Comercial · pacing mais conservador",
};

export const ROTULOS_STATUS_WAHA: Record<WahaSessionStatus, string> = {
  WORKING: "Conectada",
  SCAN_QR_CODE: "Aguardando QR",
  STARTING: "Iniciando",
  STOPPED: "Parada",
  FAILED: "Falha de sessão",
};

export function tomStatusWaha(status: WahaSessionStatus): "emerald" | "amber" | "neutral" {
  if (status === "WORKING") return "emerald";
  if (status === "SCAN_QR_CODE" || status === "STARTING" || status === "FAILED") return "amber";
  return "neutral";
}

export function tomModoConcessao(modo: ConcessaoModo): "emerald" | "amber" | "neutral" {
  return modo === "escrita_hitl" ? "amber" : "neutral";
}

export function formatarDataHora(iso: string | null | undefined): string {
  if (!iso) return "—";
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(data);
}

export function formatarData(iso: string | null | undefined): string {
  if (!iso) return "—";
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(data);
}

export function formatarMoedaBRL(valor: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(valor);
}

export function formatarPercentual(valor: number): string {
  return `${valor.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`;
}

export function formatarIntervaloMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;
  return `${ms} ms`;
}

/** O que cada Nível de Permissão (0–4) autoriza — usado em Papéis e Carteiras. */
export const DESCRICOES_NIVEL: Record<NivelPermissao, string> = {
  0: "Leitura auditável, sem escrita em Ferramenta Externa",
  1: "Coleta e registro de campo no escopo da Unidade",
  2: "Gestão e execução técnica dos fluxos operacionais",
  3: "Controladoria, conciliação e pré-lançamento",
  4: "Master · Aprovação Humana de Ações Irreversíveis",
};

export const NIVEIS_PERMISSAO: readonly NivelPermissao[] = [0, 1, 2, 3, 4];
