import { z } from "zod";

/**
 * Metodologia Máxima — contratos compartilhados (ADR-0011).
 *
 * - **Indicadores sagrados:** vocabulário único de indicadores (id, unidade, sentido e
 *   Ferramenta Determinística que calcula). A META de cada indicador é sempre da
 *   Organização (fazenda/empresa) — não existe benchmark universal.
 * - **Ficha da Organização:** metas, tolerâncias, organograma real e estilo de
 *   comunicação. Mora em `organizacoes.parametrosMetodologia` (chaves `metas`,
 *   `organograma`, `estiloComunicacao`, `fontesDados`): o agente pergunta, confirma
 *   e grava; o time vê e edita no Admin.
 * - **Plano de Ação:** quem / o quê / quando / prioridade (+ evidência esperada),
 *   registrado como eventos imutáveis no audit log (não é dado de negócio: é o
 *   combinado de governança que a IA cobra).
 */

// ---------------------------------------------------------------------------
// Indicadores sagrados
// ---------------------------------------------------------------------------
export const SentidoIndicadorSchema = z.enum(["maior_melhor", "menor_melhor", "alvo"]);
export type SentidoIndicador = z.infer<typeof SentidoIndicadorSchema>;

export interface IndicadorSagrado {
  id: string;
  nome: string;
  unidade: string;
  sentido: SentidoIndicador;
  /** Ferramenta Determinística que calcula o realizado. */
  ferramenta: string;
  descricao: string;
}

export const INDICADORES_SAGRADOS: readonly IndicadorSagrado[] = [
  { id: "gmd", nome: "GMD (ganho médio diário)", unidade: "kg/cab/dia", sentido: "maior_melhor", ferramenta: "calcularGMD", descricao: "Ganho de peso vivo por cabeça por dia no período." },
  { id: "gdc", nome: "GDC (ganho de carcaça)", unidade: "kg carcaça/cab/dia", sentido: "maior_melhor", ferramenta: "calcularGanhoCarcaca", descricao: "Ganho de carcaça por cabeça por dia; também expresso em @ produzidas." },
  { id: "custo_arroba_produzida", nome: "Custo da @ produzida", unidade: "R$/@", sentido: "menor_melhor", ferramenta: "calcularCustoArroba", descricao: "Custo total do período dividido pelas arrobas de carcaça produzidas." },
  { id: "ebitda", nome: "EBITDA", unidade: "R$", sentido: "maior_melhor", ferramenta: "calcularDreGerencial", descricao: "Lucro bruto menos despesas administrativas, antes de D&A, juros e IR." },
  { id: "margem_ebitda", nome: "Margem EBITDA", unidade: "%", sentido: "maior_melhor", ferramenta: "calcularDreGerencial", descricao: "EBITDA dividido pela receita operacional líquida." },
  { id: "cpv", nome: "CPV (custo do produto vendido)", unidade: "R$", sentido: "menor_melhor", ferramenta: "calcularDreGerencial", descricao: "Compra de animais, nutrição, mão de obra, sanidade, pastagem, máquinas, frete e demais custos de produção." },
  { id: "lucro_por_hectare", nome: "Lucro por hectare", unidade: "R$/ha", sentido: "maior_melhor", ferramenta: "calcularDreGerencial", descricao: "Lucro líquido dividido pela área útil." },
  { id: "custeio_cab_mes", nome: "Custeio por cabeça", unidade: "R$/cab/mês", sentido: "menor_melhor", ferramenta: "calcularResultadoPorCabeca", descricao: "Custo de manter um animal por mês na atividade." },
  { id: "custo_operacional_cab_dia", nome: "Custo operacional por cabeça/dia", unidade: "R$/cab/dia", sentido: "menor_melhor", ferramenta: "calcularCustoDieta", descricao: "Custo diário de dieta + operação por animal (confinamento/semiconfinamento)." },
  { id: "desfrute", nome: "Desfrute", unidade: "%", sentido: "maior_melhor", ferramenta: "calcularIndicadoresRebanho", descricao: "Saídas (vendas + abates) sobre o rebanho médio do período." },
  { id: "mortalidade", nome: "Mortalidade", unidade: "%", sentido: "menor_melhor", ferramenta: "calcularIndicadoresRebanho", descricao: "Mortes sobre o rebanho médio do período." },
  { id: "rendimento_carcaca", nome: "Rendimento de carcaça", unidade: "%", sentido: "maior_melhor", ferramenta: "calcularGanhoCarcaca", descricao: "Peso de carcaça sobre peso vivo." },
  { id: "cms", nome: "Consumo de matéria seca (CMS)", unidade: "% PV", sentido: "alvo", ferramenta: "avaliarCurvaConsumo", descricao: "Consumo de matéria seca em relação ao peso vivo, comparado à curva planejada." },
  { id: "custo_dieta_kg_ms", nome: "Custo da dieta", unidade: "R$/kg MS", sentido: "menor_melhor", ferramenta: "calcularCustoDieta", descricao: "Custo por kg de matéria seca da dieta formulada." },
  { id: "agio", nome: "Ágio de compra × venda", unidade: "%", sentido: "menor_melhor", ferramenta: "calcularResultadoPorCabeca", descricao: "Quanto a @ de compra está acima da @ de venda." },
  { id: "tempo_permanencia", nome: "Tempo de permanência", unidade: "meses", sentido: "alvo", ferramenta: "calcularResultadoPorCabeca", descricao: "Meses entre a entrada e a saída do animal." },
  { id: "saldo_por_cabeca", nome: "Saldo por cabeça", unidade: "R$/cab", sentido: "maior_melhor", ferramenta: "calcularResultadoPorCabeca", descricao: "Venda menos custo final por animal." },
  { id: "lotacao", nome: "Lotação", unidade: "UA/ha", sentido: "alvo", ferramenta: "classificarFarolPasto", descricao: "Unidades animais por hectare no pasto/módulo." },
  { id: "desvio_balanca", nome: "Desvio de balança/trato", unidade: "kg", sentido: "menor_melhor", ferramenta: "validarDesvioBalanca", descricao: "Diferença entre o carregado/fornecido e o previsto." },
  { id: "posicao_caixa", nome: "Posição de caixa", unidade: "R$", sentido: "maior_melhor", ferramenta: "compararPrevistoOcorrido", descricao: "Saldo de caixa realizado contra o orçado/meta." },
  { id: "margem_proposta", nome: "Margem da proposta", unidade: "%", sentido: "maior_melhor", ferramenta: "calcularMargemProposta", descricao: "Margem de contribuição da proposta comercial." },
];

const INDICADOR_BY_ID = new Map(INDICADORES_SAGRADOS.map((i) => [i.id, i]));

export function getIndicadorSagrado(id: string): IndicadorSagrado | undefined {
  return INDICADOR_BY_ID.get(id);
}

// ---------------------------------------------------------------------------
// Ficha da Organização (metas, organograma, comunicação, fontes)
// ---------------------------------------------------------------------------
/** Chaves de `parametrosMetodologia` reservadas à Ficha da Organização. */
export const FICHA_ORGANIZACAO_KEYS = ["metas", "organograma", "estiloComunicacao", "fontesDados"] as const;
export type FichaOrganizacaoKey = (typeof FICHA_ORGANIZACAO_KEYS)[number];

export const ToleranciaMetaSchema = z.object({
  tipo: z.enum(["percentual", "absoluta"]),
  valor: z.number().finite().min(0),
});
export type ToleranciaMeta = z.infer<typeof ToleranciaMetaSchema>;

export const MetaIndicadorSchema = z.object({
  /** Id do indicador sagrado (ex.: `gmd`) ou um id próprio da Organização em snake_case. */
  indicador: z.string().trim().regex(/^[a-z][a-z0-9_]{1,48}$/, "Use snake_case (ex.: gmd, custo_arroba_produzida)."),
  valor: z.number().finite(),
  unidade: z.string().trim().min(1).max(32),
  sentido: SentidoIndicadorSchema,
  /** Tolerância de desvio combinada caso a caso; fora dela, a IA cobra. */
  tolerancia: ToleranciaMetaSchema.optional(),
  /** Recorte: atividade, categoria, lote, centro de custo (ex.: "Recria a pasto — machos"). */
  escopo: z.string().trim().max(120).optional(),
  /** Período de validade (ex.: "2027", "jan/2027", "safra 26/27"). */
  periodo: z.string().trim().max(40).optional(),
  /** De onde veio a meta. */
  fonte: z.enum(["gestor", "orcamento", "consultor"]).default("gestor"),
  /** Quem confirmou (nome) — meta só é gravada após confirmação explícita. */
  confirmadoPor: z.string().trim().max(120).optional(),
  atualizadoEm: z.string().datetime({ offset: true }).optional(),
});
export type MetaIndicador = z.infer<typeof MetaIndicadorSchema>;

export const PerfilComportamentalSchema = z.enum(["dominante", "influente", "estavel", "conforme"]);
export type PerfilComportamental = z.infer<typeof PerfilComportamentalSchema>;

export const FormatoPreferidoSchema = z.enum(["texto", "audio", "pdf", "planilha"]);
export type FormatoPreferido = z.infer<typeof FormatoPreferidoSchema>;

export const PessoaOrganogramaSchema = z.object({
  cargo: z.string().trim().min(2).max(80),
  nome: z.string().trim().min(2).max(120),
  usuarioId: z.string().uuid().optional(),
  /** Telefone com DDI (ex.: 5564999990000) — usado para enviar e cobrar ações. */
  telefone: z.string().trim().regex(/^\d{10,15}$/, "Telefone só com dígitos, com DDI (ex.: 5564999990000).").optional(),
  /** Cargo do superior imediato (a quem escalar). */
  reportaA: z.string().trim().max(80).optional(),
  responsabilidades: z.array(z.string().trim().min(2).max(160)).max(20).default([]),
  /** A pessoa conversa com a IA? (há quem não converse — a cobrança vai para o superior). */
  falaComIa: z.boolean().default(true),
  perfilComportamental: PerfilComportamentalSchema.optional(),
  formatoPreferido: FormatoPreferidoSchema.optional(),
});
export type PessoaOrganograma = z.infer<typeof PessoaOrganogramaSchema>;

export const EstiloComunicacaoSchema = z.object({
  /** A Máxima é profissional por padrão; humor só se o cliente gostar. */
  tom: z.enum(["profissional", "proximo", "descontraido"]).default("profissional"),
  observacoes: z.string().trim().max(400).optional(),
});
export type EstiloComunicacao = z.infer<typeof EstiloComunicacaoSchema>;

export const FonteDadosSchema = z.object({
  /** Área do dado (ex.: "financeiro", "pesagens", "trato", "estoque"). */
  area: z.string().trim().min(2).max(60),
  /** Sistema ou forma de entrada (ex.: "FarmTell", "ERP OB", "planilha do gerente via WhatsApp"). */
  fonte: z.string().trim().min(2).max(120),
  observacao: z.string().trim().max(240).optional(),
});
export type FonteDados = z.infer<typeof FonteDadosSchema>;

export const FichaOrganizacaoSchema = z.object({
  metas: z.array(MetaIndicadorSchema).max(150).default([]),
  organograma: z.array(PessoaOrganogramaSchema).max(150).default([]),
  estiloComunicacao: EstiloComunicacaoSchema.optional(),
  fontesDados: z.array(FonteDadosSchema).max(30).default([]),
});
export type FichaOrganizacao = z.infer<typeof FichaOrganizacaoSchema>;

/**
 * Extrai a Ficha de `parametrosMetodologia` de forma tolerante: itens inválidos são
 * descartados (e reportados) em vez de derrubar a conversa.
 */
export function lerFichaOrganizacao(parametros: Record<string, unknown> | null | undefined): {
  ficha: FichaOrganizacao;
  descartados: string[];
} {
  const p = parametros ?? {};
  const descartados: string[] = [];
  const lista = <T>(chave: string, schema: z.ZodType<T>): T[] => {
    const bruto = p[chave];
    if (!Array.isArray(bruto)) return [];
    const out: T[] = [];
    bruto.forEach((item, i) => {
      const r = schema.safeParse(item);
      if (r.success) out.push(r.data);
      else descartados.push(`${chave}[${i}]`);
    });
    return out;
  };
  const estilo = EstiloComunicacaoSchema.safeParse(p.estiloComunicacao);
  if (p.estiloComunicacao !== undefined && !estilo.success) descartados.push("estiloComunicacao");
  return {
    ficha: {
      metas: lista("metas", MetaIndicadorSchema),
      organograma: lista("organograma", PessoaOrganogramaSchema),
      ...(estilo.success ? { estiloComunicacao: estilo.data } : {}),
      fontesDados: lista("fontesDados", FonteDadosSchema),
    },
    descartados,
  };
}

/** Parâmetros escalares (sem as chaves da Ficha) — os que personalizam os POPs. */
export function parametrosSemFicha(parametros: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parametros ?? {})) {
    if ((FICHA_ORGANIZACAO_KEYS as readonly string[]).includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Chave natural de uma meta: indicador + escopo + período. */
export function chaveMeta(meta: Pick<MetaIndicador, "indicador" | "escopo" | "periodo">): string {
  const norm = (s?: string) => (s ?? "").trim().toLowerCase();
  return `${meta.indicador}|${norm(meta.escopo)}|${norm(meta.periodo)}`;
}

// ---------------------------------------------------------------------------
// Plano de Ação (quem / o quê / quando / prioridade)
// ---------------------------------------------------------------------------
export const PrioridadeAcaoSchema = z.enum(["alta", "media", "baixa"]);
export type PrioridadeAcao = z.infer<typeof PrioridadeAcaoSchema>;

export const StatusAcaoSchema = z.enum(["aberta", "em_andamento", "concluida", "cancelada"]);
export type StatusAcao = z.infer<typeof StatusAcaoSchema>;

export const ResponsavelAcaoSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  cargo: z.string().trim().max(80).optional(),
  usuarioId: z.string().uuid().optional(),
  telefone: z.string().trim().regex(/^\d{10,15}$/).optional(),
});
export type ResponsavelAcao = z.infer<typeof ResponsavelAcaoSchema>;

const DataIsoSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD.");

export const NovaAcaoPlanoSchema = z.object({
  oQue: z.string().trim().min(5).max(400),
  quem: ResponsavelAcaoSchema,
  quando: DataIsoSchema,
  prioridade: PrioridadeAcaoSchema,
  /** Evidência que comprova a execução (ex.: "foto do bebedouro lavado", "GPS do lançamento"). */
  evidenciaEsperada: z.string().trim().max(200).optional(),
});
export type NovaAcaoPlano = z.infer<typeof NovaAcaoPlanoSchema>;

export const AcaoPlanoSchema = NovaAcaoPlanoSchema.extend({
  id: z.string().min(1),
  status: StatusAcaoSchema,
  evidencias: z.array(z.object({ descricao: z.string(), em: z.string() })).default([]),
  /** `resultado` ausente = enviada. `incerta` = o provedor não confirmou; `falhou` = certamente não saiu. */
  cobrancas: z
    .array(
      z.object({
        em: z.string(),
        para: z.string(),
        escalada: z.boolean().default(false),
        resultado: z.enum(["falhou", "incerta"]).optional(),
      }),
    )
    .default([]),
  /**
   * Início do ciclo de cobrança atual (ISO). Prazo novo, responsável novo ou reabertura
   * recomeçam a contagem: cobranças anteriores ficam no histórico, mas não levam a escalar.
   */
  cobrancaDesde: z.string().optional(),
  concluidaEm: z.string().optional(),
});
export type AcaoPlano = z.infer<typeof AcaoPlanoSchema>;

export const NovoPlanoAcaoSchema = z.object({
  titulo: z.string().trim().min(5).max(160),
  /** Desvio que originou o plano (Check do PDCA): o que foi planejado × o que ocorreu. */
  problema: z.string().trim().min(5).max(600),
  /** Causa(s) identificada(s) na investigação. */
  causaRaiz: z.string().trim().max(600).optional(),
  indicador: z.string().trim().max(60).optional(),
  acoes: z.array(NovaAcaoPlanoSchema).min(1).max(20),
});
export type NovoPlanoAcao = z.infer<typeof NovoPlanoAcaoSchema>;

export const PlanoAcaoSchema = NovoPlanoAcaoSchema.omit({ acoes: true }).extend({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  criadoPor: z.string(),
  agentId: z.string().nullable(),
  criadoEm: z.string(),
  acoes: z.array(AcaoPlanoSchema),
});
export type PlanoAcao = z.infer<typeof PlanoAcaoSchema>;

/** Situação derivada de uma ação em uma data (atrasada = aberta/em andamento após o prazo). */
export function situacaoAcao(acao: Pick<AcaoPlano, "status" | "quando">, hojeIso: string): StatusAcao | "atrasada" {
  if (acao.status === "concluida" || acao.status === "cancelada") return acao.status;
  return acao.quando < hojeIso.slice(0, 10) ? "atrasada" : acao.status;
}

// ---------------------------------------------------------------------------
// Cobrança Ativa (rotina agendada determinística)
// ---------------------------------------------------------------------------
/** Valor de `payload.rotina` do agendamento que dispara a Cobrança Ativa dos Planos de Ação (sem LLM). */
export const ROTINA_COBRANCA_PLANO_ACAO = "cobranca_plano_acao";

/** O agendamento é a rotina determinística de Cobrança Ativa? */
export function ehRotinaCobranca(payload: Record<string, unknown> | null | undefined): boolean {
  return payload?.rotina === ROTINA_COBRANCA_PLANO_ACAO;
}
