/**
 * Demonstração do Escritório 3D: atendimentos fictícios com os agentes reais da Organização, para ver o
 * escritório trabalhando quando não há movimento. A tela avisa o tempo todo que é demonstração.
 */
import type { EffectiveAgent, EscritorioAtendimento, EscritorioDado, EscritorioEvento } from "@maxima/shared-types";
import { ID_MAX } from "./planta";

interface Exemplo {
  especialista: string;
  pessoa: string;
  pedido: string;
  aoDiretor: string;
  aoEspecialista: string;
  ferramentas: Array<{
    id: string;
    classe: "externa" | "deterministica";
    enviados: EscritorioDado[];
    recebidos: EscritorioDado[];
  }>;
  doEspecialista: string;
  doDiretor: string;
  resposta: string;
  auditoria?: boolean;
}
const d = (campo: string, valor: string): EscritorioDado => ({ campo, valor });

const EXEMPLOS: readonly Exemplo[] = [
  {
    especialista: "fazenda-confinamento",
    pessoa: "Gerente do confinamento (exemplo)",
    pedido: "Max, como está o ganho de peso do curral 3 este mês?",
    aoDiretor: "Preciso do ganho médio diário do curral 3 neste mês, com comparação à meta.",
    aoEspecialista: "Levante as pesagens do curral 3 e calcule o GMD do mês.",
    ferramentas: [
      {
        id: "pesagens_do_curral",
        classe: "externa",
        enviados: [d("curral", "3"), d("periodo", "mês atual")],
        recebidos: [d("animais", "120"), d("peso_medio_kg", "452")],
      },
      {
        id: "calcularGMD",
        classe: "deterministica",
        enviados: [d("peso_inicial_kg", "410"), d("peso_final_kg", "452"), d("dias", "28")],
        recebidos: [d("gmd_kg_dia", "1,50")],
      },
    ],
    doEspecialista: "GMD de 1,50 kg por dia em 28 dias, com 120 animais pesados.",
    doDiretor: "Curral 3 está em 1,50 kg por dia, dentro da meta de exemplo.",
    resposta: "O curral 3 está ganhando 1,50 kg por dia neste mês, dentro da meta.",
    auditoria: true,
  },
  {
    especialista: "fazenda-controladoria-matricial",
    pessoa: "Dono da fazenda (exemplo)",
    pedido: "Quanto já gastamos com diesel em relação ao previsto?",
    aoDiretor: "Compare o gasto de diesel do mês com o orçamento.",
    aoEspecialista: "Busque os lançamentos de diesel e compare previsto com ocorrido.",
    ferramentas: [
      {
        id: "lancamentos_financeiros",
        classe: "externa",
        enviados: [d("conta", "Diesel"), d("periodo", "mês atual")],
        recebidos: [d("lancamentos", "14 itens"), d("total", "R$ 38.200")],
      },
      {
        id: "compararPrevistoOcorrido",
        classe: "deterministica",
        enviados: [d("previsto", "R$ 35.000"), d("ocorrido", "R$ 38.200")],
        recebidos: [d("desvio", "9,1% acima")],
      },
    ],
    doEspecialista: "Diesel 9,1% acima do previsto: R$ 38.200 contra R$ 35.000.",
    doDiretor: "Desvio de 9,1% no diesel. Vale abrir um plano de ação.",
    resposta: "O diesel está 9,1% acima do previsto no mês. Quer que eu abra um plano de ação?",
  },
  {
    especialista: "max-pdca-carteira",
    pessoa: "Consultora (exemplo)",
    pedido: "Max, quais fazendas da minha carteira estão com plano de ação atrasado?",
    aoDiretor: "Liste os planos de ação vencidos da carteira da consultora.",
    aoEspecialista: "Traga os planos vencidos por fazenda e o responsável de cada um.",
    ferramentas: [
      {
        id: "consultar_planos_acao",
        classe: "externa",
        enviados: [d("situacao", "atrasado"), d("carteira", "da consultora")],
        recebidos: [d("planos", "4 itens"), d("fazendas", "2")],
      },
    ],
    doEspecialista: "Quatro planos vencidos em duas fazendas, todos com responsável definido.",
    doDiretor: "São quatro atrasos em duas fazendas. O mais antigo é de manejo de pasto.",
    resposta: "Duas fazendas têm quatro planos atrasados. O mais antigo é o de manejo de pasto.",
  },
  {
    especialista: "max-proposta-margem",
    pessoa: "Vendedor (exemplo)",
    pedido: "Consigo fechar 20 toneladas de núcleo com 5% de desconto?",
    aoDiretor: "Confira se 5% de desconto em 20 toneladas mantém a margem mínima.",
    aoEspecialista: "Calcule a margem da proposta com o desconto pedido.",
    ferramentas: [
      {
        id: "tabela_de_precos",
        classe: "externa",
        enviados: [d("produto", "Núcleo"), d("quantidade", "20 t")],
        recebidos: [d("preco_por_t", "R$ 4.100")],
      },
      {
        id: "calcularMargemProposta",
        classe: "deterministica",
        enviados: [d("desconto", "5%"), d("quantidade", "20 t")],
        recebidos: [d("margem", "18,4%")],
      },
    ],
    doEspecialista: "Com 5% de desconto a margem fica em 18,4%, acima do mínimo de exemplo.",
    doDiretor: "Pode seguir com 5%. Abaixo disso precisa de aprovação.",
    resposta: "Pode fechar: com 5% de desconto a margem fica em 18,4%.",
    auditoria: true,
  },
  {
    especialista: "max-custos-estoque-fabrica",
    pessoa: "Encarregado da fábrica (exemplo)",
    pedido: "Temos ureia para a produção da semana que vem?",
    aoDiretor: "Verifique se o estoque de ureia cobre a produção prevista.",
    aoEspecialista: "Consulte o saldo de ureia e o consumo previsto da semana.",
    ferramentas: [
      {
        id: "saldo_de_estoque",
        classe: "externa",
        enviados: [d("insumo", "Ureia")],
        recebidos: [d("saldo", "12 t"), d("consumo_semana", "9 t")],
      },
      {
        id: "calcularEstoqueSeguranca",
        classe: "deterministica",
        enviados: [d("consumo_dia", "1,8 t"), d("prazo", "4 dias")],
        recebidos: [d("estoque_minimo", "7,2 t")],
      },
    ],
    doEspecialista: "Saldo de 12 t para consumo de 9 t. Sobram 3 t, abaixo do mínimo de 7,2 t.",
    doDiretor: "Dá para a semana, mas é preciso comprar já.",
    resposta: "Dá para a semana, mas o saldo final fica abaixo do mínimo. Recomendo comprar agora.",
  },
  {
    especialista: "fazenda-sanidade-rebanho",
    pessoa: "Vaqueiro (exemplo)",
    pedido: "Qual lote tem vacina vencendo?",
    aoDiretor: "Descubra quais lotes têm vacina para vencer.",
    aoEspecialista: "Consulte o calendário sanitário dos lotes ativos.",
    ferramentas: [
      {
        id: "calendario_sanitario",
        classe: "externa",
        enviados: [d("lotes", "ativos"), d("janela", "15 dias")],
        recebidos: [d("lote", "Lote 7"), d("vence_em", "6 dias")],
      },
    ],
    doEspecialista: "Só o Lote 7, com vencimento em seis dias.",
    doDiretor: "Lote 7 em seis dias. O manejo pode ser marcado para esta semana.",
    resposta: "O Lote 7 tem vacina vencendo em seis dias. Dá para marcar o manejo nesta semana.",
  },
];

const GENERICO: Omit<Exemplo, "especialista"> = {
  pessoa: "Pessoa da equipe (exemplo)",
  pedido: "Max, me traz um resumo do que mudou nesta semana?",
  aoDiretor: "Prepare um resumo da semana na sua área.",
  aoEspecialista: "Levante o que mudou na semana e o que precisa de atenção.",
  ferramentas: [
    {
      id: "consulta_de_dados",
      classe: "externa",
      enviados: [d("periodo", "últimos 7 dias")],
      recebidos: [d("registros", "18 itens")],
    },
  ],
  doEspecialista: "Foram 18 registros na semana e nenhum pendente.",
  doDiretor: "Semana sem pendências na área.",
  resposta: "Semana tranquila: 18 registros e nenhuma pendência.",
};

export function atendimentosDeDemonstracao(agentes: readonly EffectiveAgent[], agora = Date.now()): EscritorioAtendimento[] {
  const porId = new Map(agentes.map((a) => [a.id, a]));
  let exemplos: Exemplo[] = EXEMPLOS.filter((e) => porId.has(e.especialista));
  if (exemplos.length === 0) {
    exemplos = agentes
      .filter((a) => a.tier === 2 && a.parentDirectorId)
      .slice(0, 4)
      .map((a) => ({ ...GENERICO, especialista: a.id }));
  }
  return exemplos.map((e, n): EscritorioAtendimento => {
    const diretor = porId.get(e.especialista)!.parentDirectorId;
    const chefe = diretor && porId.has(diretor) ? diretor : ID_MAX;
    const eventos: EscritorioEvento[] = [];
    let t = 0;
    const por = (evento: EscritorioEvento extends infer T ? (T extends { t: number } ? Omit<T, "t"> : never) : never) => {
      t += 900;
      eventos.push({ ...evento, t } as EscritorioEvento);
    };
    por({
      tipo: "agente",
      agenteId: ID_MAX,
      fase: "inicio",
      de: null,
      texto: null,
    });
    por({
      tipo: "rota",
      diretorId: diretor,
      especialistaId: e.especialista,
      arquiteto: false,
    });
    if (chefe !== ID_MAX)
      por({
        tipo: "agente",
        agenteId: chefe,
        fase: "inicio",
        de: ID_MAX,
        texto: e.aoDiretor,
      });
    por({
      tipo: "agente",
      agenteId: e.especialista,
      fase: "inicio",
      de: chefe,
      texto: e.aoEspecialista,
    });
    e.ferramentas.forEach((f, i) => {
      por({
        tipo: "ferramenta",
        id: `demo-${n}-${i}`,
        agenteId: e.especialista,
        ferramenta: f.id,
        classe: f.classe,
        enviados: f.enviados,
      });
      por({
        tipo: "ferramenta_fim",
        id: `demo-${n}-${i}`,
        erro: false,
        recebidos: f.recebidos,
        duracaoMs: 800,
      });
    });
    por({
      tipo: "agente",
      agenteId: e.especialista,
      fase: "fim",
      de: chefe,
      texto: e.doEspecialista,
    });
    if (e.auditoria) {
      por({ tipo: "etapa", etapa: "auditor", estado: "running" });
      por({ tipo: "etapa", etapa: "auditor", estado: "done" });
    }
    if (chefe !== ID_MAX)
      por({
        tipo: "agente",
        agenteId: chefe,
        fase: "fim",
        de: ID_MAX,
        texto: e.doDiretor,
      });
    return {
      id: `demo-${n}`,
      origem: "whatsapp",
      canal: "whatsapp_dm",
      solicitante: e.pessoa,
      pedido: e.pedido,
      resposta: e.resposta,
      estado: "concluido",
      iniciadoEm: new Date(agora).toISOString(),
      duracaoMs: t + 900,
      agenteId: e.especialista,
      eventos,
    };
  });
}
