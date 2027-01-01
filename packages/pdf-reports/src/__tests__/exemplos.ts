import type { DetalhesDoPedido } from "../index.js";

/** Dados fictícios. */
export const PAGAMENTO: DetalhesDoPedido = {
  organizacao: "Fazenda Exemplo São João",
  unidade: "Retiro da Conceição",
  versao: 1,
  assunto: "Pagamento da ração de dezembro",
  acao: "Pagar a nota da ração de engorda entregue em dezembro",
  valor: { valor: 12400, unidade: "R$", origem: { tipo: "ferramenta_externa", fonte: "ERP, contas a pagar", data: "2026-12-12" } },
  destino: "Fornecedor Exemplo Nutrição Animal",
  solicitante: "Ana Conceição, gerente",
  processoDeOrigem: "Contas a pagar e conciliação",
  abertoEm: "2026-12-12T10:40",
  motivo: { texto: "Todo pagamento precisa da liberação do dono antes de sair." },
  limites: [],
  evidencias: [
    { tipo: "Documento", descricao: "Nota fiscal da ração, conferida com o recebimento no galpão", data: "2026-12-10", valor: { valor: 12400, unidade: "R$", origem: { tipo: "ferramenta_externa", fonte: "ERP, nota de entrada", data: "2026-12-10" } } },
    { tipo: "Foto", descricao: "Carga descarregada no galpão, com a etiqueta do lote visível", data: "2026-12-10" },
  ],
  riscoSeFizer: [{ texto: "O caixa previsto para a semana fica em R$ 38.150,00.", origem: { tipo: "ferramenta_deterministica", fonte: "projeção de caixa", data: "2026-12-12" } }],
  riscoSeNaoFizer: [{ texto: "Multa de 2% e juros a partir do vencimento em 15/12/2026.", origem: { tipo: "ferramenta_externa", fonte: "ERP, condições do fornecedor", data: "2026-12-10" } }],
  responsaveis: [{ nome: "João Exemplo", papel: "Dono" }],
  liberacoesNecessarias: 1,
  liberacoesQueFaltam: 1,
  prazo: "2026-12-12T22:40",
  historico: [],
};

/** Dados fictícios: duas pessoas, auditor discordou, valor alto e textos longos. */
export const COMPRA: DetalhesDoPedido = {
  organizacao: "Agropecuária Exemplo Três Irmãos S/A",
  unidade: "Confinamento Água Bonita",
  versao: 2,
  assunto: "Compra de milho para o confinamento, com preço acima do teto da Ficha",
  acao: "Fechar a compra de 18.500 sacas de milho para entrega em três cargas, até o fim de janeiro",
  valor: { valor: 1234567.89, unidade: "R$", origem: { tipo: "ferramenta_externa", fonte: "cotação do Fornecedor Modelo", data: "2026-12-18" } },
  destino: "Cerealista Modelo do Cerrado",
  solicitante: "Conceição Exemplo, compras",
  processoDeOrigem: "Compras e cotações da fazenda",
  abertoEm: "2026-12-19T07:05",
  motivo: { texto: "O preço por saca passou do teto combinado para o milho, e a compra acima de R$ 50 mil precisa de duas pessoas.", origem: { tipo: "ficha_organizacao", fonte: "regra de compras", data: "2026-11-03" } },
  limites: [
    {
      indicador: "Preço da saca de milho",
      valor: { valor: 66.73, unidade: "R$/sc", origem: { tipo: "ferramenta_externa", fonte: "cotação do Fornecedor Modelo", data: "2026-12-18" } },
      meta: { valor: 62, unidade: "R$/sc", origem: { tipo: "ficha_organizacao", fonte: "teto do milho", data: "2026-11-03" } },
      tolerancia: { valor: 3, unidade: "%", origem: { tipo: "ficha_organizacao", fonte: "teto do milho", data: "2026-11-03" } },
    },
    { indicador: "Estoque de milho no silo", valor: { valor: null, origem: { tipo: "sem_acesso", fonte: "medição do silo" } } },
  ],
  divergenciaDoAuditor: { texto: "A conta de consumo usou 9,2 kg por cabeça ao dia, mas a última leitura de cocho indica 8,6 kg. Com o consumo menor, a compra cobre 14 dias a mais do que o período informado.", origem: { tipo: "ferramenta_deterministica", fonte: "consumo por cabeça", data: "2026-12-18" } },
  evidencias: [
    { tipo: "Cotação", descricao: "Cerealista Modelo do Cerrado, entrega em três cargas, frete incluído", data: "2026-12-18", valor: { valor: 66.73, unidade: "R$/sc", origem: { tipo: "ferramenta_externa", fonte: "cotação recebida", data: "2026-12-18" } } },
    { tipo: "Cotação", descricao: "Armazém Fictício, entrega única, frete por conta da fazenda", data: "2026-12-17", valor: { valor: 65.1, unidade: "R$/sc", origem: { tipo: "ferramenta_externa", fonte: "cotação recebida", data: "2026-12-17" } } },
    { tipo: "Cálculo", descricao: "Necessidade de milho até o fechamento do lote", data: "2026-12-18", valor: { valor: 18500, unidade: "sc", origem: { tipo: "ferramenta_deterministica", fonte: "necessidade de grão", data: "2026-12-18" } } },
  ],
  riscoSeFizer: [
    { texto: "Compromete R$ 1.234.567,89 do caixa do trimestre.", origem: { tipo: "ferramenta_externa", fonte: "ERP, fluxo de caixa", data: "2026-12-18" } },
    { texto: "Se o consumo real for o menor, sobra milho para armazenar na época das águas." },
  ],
  riscoSeNaoFizer: [
    { texto: "O milho contratado acaba em 09/01/2027 e a dieta precisa mudar.", origem: { tipo: "ferramenta_deterministica", fonte: "cobertura de estoque", data: "2026-12-18" } },
    { texto: "O vendedor segura o preço só até 22/12/2026.", origem: { tipo: "informado_pessoa", fonte: "Conceição Exemplo", data: "2026-12-18" } },
  ],
  responsaveis: [{ nome: "João Exemplo", papel: "Dono" }, { nome: "Inês Modelo", papel: "Sócia e diretora financeira" }, { nome: "Zé Ficção", papel: "Procurador da fazenda" }],
  liberacoesNecessarias: 2,
  liberacoesQueFaltam: 1,
  prazo: "2026-12-19T19:05",
  historico: [
    { em: "2026-12-18T16:20", nome: "Inês Modelo", decisao: "negou", motivo: "Na versão anterior faltava a segunda cotação." },
    { em: "2026-12-19T08:12", nome: "João Exemplo", decisao: "liberou" },
  ],
};

export const encher = (tamanho: number) => "Verificação do confinamento e ração ".repeat(20).slice(0, tamanho - 1).trim().padEnd(tamanho, "o");
const origemCheia = { tipo: "informado_pessoa" as const, fonte: encher(50), data: "2026-12-18" };
const numeroCheio = { valor: 98765432109.87, unidade: "R$", origem: origemCheia };
const afirmacaoCheia = (n: number) => ({ texto: encher(n), origem: origemCheia });
/** Todos os campos e listas no limite do esquema. */
export const CHEIO: DetalhesDoPedido = {
  ...COMPRA,
  organizacao: encher(80), unidade: encher(60), assunto: encher(100), acao: encher(160), destino: encher(80),
  solicitante: encher(80), processoDeOrigem: encher(80), regraDeDecisao: encher(80),
  valor: numeroCheio, motivo: afirmacaoCheia(220), divergenciaDoAuditor: afirmacaoCheia(220),
  limites: Array.from({ length: 2 }, () => ({ indicador: encher(60), valor: numeroCheio, meta: { ...numeroCheio, origem: { ...origemCheia, data: "2026-12-17" } }, tolerancia: { ...numeroCheio, origem: { ...origemCheia, data: "2026-12-16" } } })),
  evidencias: Array.from({ length: 3 }, () => ({ tipo: "Documento" as const, descricao: encher(100), data: "2026-12-18", valor: numeroCheio })),
  riscoSeFizer: Array.from({ length: 2 }, () => afirmacaoCheia(120)),
  riscoSeNaoFizer: Array.from({ length: 2 }, () => afirmacaoCheia(120)),
  responsaveis: Array.from({ length: 4 }, () => ({ nome: encher(60), papel: encher(40) })),
  historico: Array.from({ length: 3 }, () => ({ em: "2026-12-18T16:20", nome: encher(60), decisao: "negou" as const, motivo: encher(80) })),
};
