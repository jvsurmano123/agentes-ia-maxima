/**
 * SAA-43a · Mapa declarativo capacidade → Central Máxima → contrato/endpoint do PDCA
 * piloto (1ª fonte real padrão). Sem credencial: endpoints relativos ao Supabase da
 * Central. Em sandbox/dry-run leituras resolvem sem execução real e escritas ficam bloqueadas.
 */
import { z } from "zod";
import { pareceCampoDeEscopo } from "./escopo-servidor.js";

export const FONTE_CENTRAL_MAXIMA = "central_maxima" as const;

export const ContratoCentralSchema = z.object({
  metodo: z.enum(["GET", "POST"]),
  endpoint: z.string().regex(/^(\/rest\/v1\/|\/functions\/v1\/)/),
  schema: z.enum(["central", "public"]).optional(),
  operacao: z.enum(["leitura", "escrita"]).default("leitura"),
  descricao: z.string().min(10),
  parametros: z.array(z.string().min(1)).default([]),
  /** Dos `parametros`, os que o servidor resolve; nunca vêm do modelo. */
  parametrosDoServidor: z.array(z.string().min(1)).default([]),
  resposta: z.string().min(3),
  autenticacao: z.enum(["jwt_da_organizacao", "service_role_do_motor"]),
});
export type ContratoCentral = z.input<typeof ContratoCentralSchema>;

export type CapacidadeCentral = {
  fonte: typeof FONTE_CENTRAL_MAXIMA;
  capacidade: string;
  descricao: string;
  contrato: ContratoCentral;
};

type Entrada = Omit<CapacidadeCentral, "fonte">;
const atalho = (metodo: "GET" | "POST", endpoint: string, descricao: string, resposta: string, parametros: string[], autenticacao: ContratoCentral["autenticacao"] = "jwt_da_organizacao", operacao?: "escrita"): ContratoCentral => ({ metodo, endpoint, ...(endpoint.startsWith("/rest/v1/") ? { schema: "central" as const } : {}), ...(operacao ? { operacao } : {}), descricao, parametros, parametrosDoServidor: parametros.map((p) => p.split("=")[0]!).filter(pareceCampoDeEscopo), resposta, autenticacao });
const CAPACIDADES: ReadonlyArray<Entrada> = [
  { capacidade: "central_maxima_planejamento", descricao: "Previsto do PDCA: metas e planejamento publicado da fazenda (documentos versionados).", contrato: atalho("GET", "/rest/v1/documento_versao", "Versões publicadas em central.documento_versao com embed documento!inner(tipo) (tipo fica em central.documento).", "documento_versao[] com entrada publicada (previsto do mês/acumulado).", ["fazenda_id=eq.{fazenda_id}", "select=*,documento!inner(tipo,ano)", "documento.tipo=in.(metas,planejamento_alimentar,plano_tatico)", "estado=eq.publicada"]) },
  { capacidade: "central_maxima_indicadores", descricao: "Ocorrido zootécnico consolidado da fazenda (ex.: mortalidade mensal).", contrato: atalho("POST", "/rest/v1/rpc/realizado_das_metas", "RPC central.realizado_das_metas(p_fazenda_id, p_ano).", "{ indicador, mes, valor }[] (mortalidade implementada na Central).", ["p_fazenda_id", "p_ano"]) },
  { capacidade: "central_maxima_relatorios", descricao: "Entregas e relatórios da fazenda: visitas entregues, meses fechados e PAN entregue.", contrato: atalho("POST", "/rest/v1/rpc/entregas_para_o_motor", "RPC central.entregas_para_o_motor(p_fazenda_id, p_hoje).", "{ visitas, meses_fechados, anos_com_pan_entregue }", ["p_fazenda_id", "p_hoje"], "service_role_do_motor") },
  { capacidade: "central_maxima_visitas", descricao: "Agenda de visitas, roteiro vigente e pessoas ativas para o consultor da fazenda.", contrato: atalho("POST", "/rest/v1/rpc/pacote_do_consultor", "RPC central.pacote_do_consultor(p_fazenda_id).", "{ roteiro, agenda, acoes, pessoas }", ["p_fazenda_id"]) },
  { capacidade: "central_maxima_planos_acao", descricao: "Ações do plano de ação da fazenda (abertas, atrasadas e responsáveis).", contrato: atalho("POST", "/rest/v1/rpc/acoes_do_campo", "RPC central.acoes_do_campo(p_fazenda_id, p_fuso).", "jsonb[] de ações do plano com responsável, prazo e situação.", ["p_fazenda_id", "p_fuso"]) },
  { capacidade: "central_maxima_registrar_acao", descricao: "Registro de ação do plano na Central (escrita; bloqueada no piloto sandbox).", contrato: atalho("POST", "/functions/v1/registrar-acao", "Edge Function registrar-acao: corpo estrito esquemaDoPedidoDaAcao { chave, id, comando: { tipo: 'criar', acao } }.", "resposta da gestão com a ação criada.", ["chave", "id", "comando.tipo=criar", "comando.acao"], "jwt_da_organizacao", "escrita") },
];

export const CAPACIDADES_CENTRAL_PDCA: readonly string[] = CAPACIDADES.map((c) => c.capacidade);
export const MAPA_CAPACIDADES_CENTRAL_MAXIMA: Readonly<Record<string, CapacidadeCentral>> = Object.fromEntries(
  CAPACIDADES.map((c) => [c.capacidade, { ...c, fonte: FONTE_CENTRAL_MAXIMA }]),
);

export type ModoDaCentral = "sandbox_dry_run" | "producao";
export type ResolucaoCapacidadeCentral =
  | {
      capacidade: string;
      disponivel: true;
      fonte: typeof FONTE_CENTRAL_MAXIMA;
      operacao: "leitura" | "escrita";
      execucao: "dry_run" | "real";
      contrato: z.output<typeof ContratoCentralSchema>;
    }
  | {
      capacidade: string;
      disponivel: false;
      motivo: "CAPACIDADE_DESCONHECIDA" | "NAO_CONCEDIDA" | "FONTE_INDISPONIVEL" | "ESCRITA_BLOQUEADA_NO_SANDBOX" | "ESCRITA_SEM_AUTORIZACAO";
      fallback: {
        codigo: "FERRAMENTA_NAO_CONCEDIDA" | "FONTE_INDISPONIVEL" | "MODO_SANDBOX_SOMENTE_LEITURA" | "AUTORIZACAO_ESCRITA_OBRIGATORIA";
        mensagemUsuario: string;
      };
    };

export interface PedidoDeResolucaoCentral {
  capacidades: readonly string[];
  /** Capacidades/toolKeys concedidas à Organização + agente. */
  concedidas: readonly string[];
  modo?: ModoDaCentral;
  /** Em produção, escrita só resolve com autorização explícita. */
  permitirEscrita?: boolean;
  /** `false` simula a Central fora do ar: cai no fallback seguro, sem lançar. */
  fonteDisponivel?: boolean;
}

type Indisponivel = Extract<ResolucaoCapacidadeCentral, { disponivel: false }>;
const fallback = (capacidade: string, motivo: Indisponivel["motivo"], codigo: Indisponivel["fallback"]["codigo"], mensagemUsuario: string): Indisponivel => ({
  capacidade,
  disponivel: false,
  motivo,
  fallback: { codigo, mensagemUsuario },
});

export function resolverCapacidadesDaCentralMaxima(pedido: PedidoDeResolucaoCentral): ResolucaoCapacidadeCentral[] {
  const modo = pedido.modo ?? "sandbox_dry_run";
  const concedidas = new Set(pedido.concedidas);
  const fonteDisponivel = pedido.fonteDisponivel ?? true;
  return pedido.capacidades.map((capacidade): ResolucaoCapacidadeCentral => {
    const item = MAPA_CAPACIDADES_CENTRAL_MAXIMA[capacidade];
    const semNumeros = "Não invente nem estime números.";
    if (!item) return fallback(capacidade, "CAPACIDADE_DESCONHECIDA", "FERRAMENTA_NAO_CONCEDIDA", `Capacidade '${capacidade}' fora do mapa da Central. Sem acesso; ${semNumeros}`);
    if (!concedidas.has(capacidade)) return fallback(capacidade, "NAO_CONCEDIDA", "FERRAMENTA_NAO_CONCEDIDA", `Não tenho acesso a '${capacidade}' nesta Organização. ${semNumeros}`);
    if (!fonteDisponivel) return fallback(capacidade, "FONTE_INDISPONIVEL", "FONTE_INDISPONIVEL", `A Central Máxima está indisponível no momento; siga só com o que tem fonte. ${semNumeros}`);
    const escrita = item.contrato.operacao === "escrita";
    if (escrita && modo === "sandbox_dry_run") {
      return fallback(capacidade, "ESCRITA_BLOQUEADA_NO_SANDBOX", "MODO_SANDBOX_SOMENTE_LEITURA", "Modo sandbox/dry-run: somente leitura. Nenhuma escrita foi enviada à Central Máxima.");
    }
    if (escrita && pedido.permitirEscrita !== true) {
      return fallback(capacidade, "ESCRITA_SEM_AUTORIZACAO", "AUTORIZACAO_ESCRITA_OBRIGATORIA", "Escrita na Central Máxima em produção exige autorização explícita/HITL; nada foi enviado.");
    }
    return {
      capacidade,
      disponivel: true,
      fonte: FONTE_CENTRAL_MAXIMA,
      operacao: item.contrato.operacao ?? "leitura",
      execucao: modo === "sandbox_dry_run" ? "dry_run" : "real",
      contrato: ContratoCentralSchema.parse(item.contrato),
    };
  });
}
