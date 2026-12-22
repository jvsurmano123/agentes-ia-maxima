import type { AcaoIrreversivelTipo, TelaVermelha } from "@maxima/shared-types";
import { limparCampo, limparTexto } from "../conversa/texto.js";
import { formatarReais, LIMITE_DA_DUPLA_CENTAVOS } from "./valor.js";
import type { Valor } from "./valor.js";

/** Nome da ação para quem decide. */
export const NOME_DA_ACAO: Readonly<Record<AcaoIrreversivelTipo, string>> = {
  pagamento_bancario: "Pagamento",
  emissao_boleto: "Emissão de boleto",
  prorrogacao_boleto: "Prorrogação de boleto",
  fechamento_compra: "Fechamento de compra",
  emissao_fiscal: "Emissão de nota fiscal",
  envio_proposta_abaixo_margem: "Proposta abaixo da margem",
  confirmacao_pedido_b2b: "Pedido à fábrica",
  publicacao_marketing: "Publicação",
  ativacao_agente_sandbox: "Ativação de agente novo",
};

export type MotivoDaTrava = TelaVermelha["motivo"];
/** O motivo é sempre um destes: texto de quem pediu nunca explica a trava a quem decide. */
const POR_QUE_TRAVOU: Readonly<Record<MotivoDaTrava, string>> = {
  acao_irreversivel_hitl: "esse tipo de ação sempre precisa de liberação",
  violacao_margem_minima: "margem abaixo do piso combinado",
  violacao_regra_deterministica: "fora de uma regra combinada",
  dupla_aprovacao_b2b: "pedido entre fazenda e fábrica precisa dos dois lados",
  divergencia_cross_model: "auditor discordou: os números não bateram na conferência",
  aprovacao_agente_sandbox: "agente novo precisa de liberação antes de atender",
};

/** `prazo` já vem de `formatarPrazo`. Os campos de texto são limpos e cortados aqui. */
export interface PedidoNoTexto {
  codigo: string;
  acao: string;
  valor: Valor;
  destino: string | null;
  motivo: MotivoDaTrava;
  prazo: string;
}

type ComCodigo = { codigo: string };
type Resumo = Pick<PedidoNoTexto, "codigo" | "acao" | "valor" | "destino">;
type Exigencia = { b2b: boolean; pessoas: 1 | 2; limiteCentavos?: bigint };

const nome = (texto: string): string => limparCampo(texto, 30);
const reais = (valor: Valor): string | null =>
  valor.situacao === "nao_se_aplica" ? null : valor.situacao === "legivel" ? formatarReais(valor.centavos) : "valor não identificado";

function linhaDaAcao({ acao, valor }: Pick<PedidoNoTexto, "acao" | "valor">): string {
  const quanto = reais(valor);
  return limparCampo(acao, 40) + (quanto ? `: *${quanto}*` : "");
}
/** Uma linha corrida: `Pagamento: R$ 10,00 para Fulano`. */
function emUmaLinha(p: Resumo): string {
  const quanto = reais(p.valor);
  return limparCampo(p.acao, 40) + (quanto ? `: ${quanto}` : "") + (p.destino ? ` para ${limparCampo(p.destino, 50)}` : "");
}
const paraQuem = (destino: string | null): string | null => destino && `Para: ${limparCampo(destino, 50)}`;
const opcoes = (codigo: string): string => `*LIBERA ${codigo}*, *NEGA ${codigo}* ou *DETALHES ${codigo}*.`;
const linhas = (...partes: (string | null | false)[]): string => partes.filter((p) => p !== null && p !== false).join("\n");

function exigencia({ b2b, pessoas, limiteCentavos = LIMITE_DA_DUPLA_CENTAVOS }: Exigencia, valor: Valor): string | null {
  if (b2b) return "Precisa de *1 pessoa da fazenda e 1 da Máxima*.";
  if (pessoas === 1) return null;
  if (valor.situacao === "ilegivel") return "Não consegui confirmar o valor: precisa de *2 pessoas*.";
  if (valor.situacao === "nao_se_aplica") return "Precisa de *2 pessoas*.";
  const limite = formatarReais(limiteCentavos).replace(/\.000,00$/, " mil");
  return `Acima de ${limite}: precisa de *2 pessoas*.`;
}

const comprovante = (protocolo: string | null): string | null => protocolo && `Comprovante: ${limparTexto(protocolo, 60)}.`;

/** Textos da SAA-114 (M01 a M26; o M02 é só um exemplo do M01) e dos resultados que ela não previa. */
/** O que houve com o aviso à equipe Máxima. O texto só afirma o que aconteceu. */
export type EquipeMaxima = "avisada" | "na_fila" | "sem_aviso";
const SOBRE_A_EQUIPE: Readonly<Record<EquipeMaxima, string>> = {
  avisada: "Avisei a equipe Máxima.",
  na_fila: "Vou avisar a equipe Máxima assim que o horário de avisos permitir.",
  sem_aviso: "Fale com a equipe Máxima, porque não consegui avisar daqui.",
};

export const TEXTOS_DE_LIBERACAO = {
  /** `solicitante: null` = veio de uma rotina. */
  M01: (d: PedidoNoTexto & Exigencia & { organizacao: string; solicitante: string | null; origem: string }) =>
    linhas(
      `*Pedido de liberação ${d.codigo}*`,
      limparCampo(d.organizacao, 40),
      "",
      linhaDaAcao(d),
      paraQuem(d.destino),
      `Pedido por: ${d.solicitante === null ? "rotina automática" : nome(d.solicitante)}`,
      `Por que travou: ${POR_QUE_TRAVOU[d.motivo]}`,
      d.valor.situacao !== "nao_se_aplica" && `De onde veio o valor: ${limparCampo(d.origem, 60)}`,
      "",
      exigencia(d, d.valor),
      `*LIBERA ${d.codigo}*`,
      `*NEGA ${d.codigo}*`,
      `*DETALHES ${d.codigo}* (PDF)`,
      "",
      `Sem resposta, nada é feito. Vale até ${d.prazo}.`,
    ),
  M03: (d: ComCodigo & { aprovador: string }) =>
    `Essa ação precisa de liberação. Chamei ${nome(d.aprovador)} no privado.\nPedido *${d.codigo}*. Nada foi feito ainda. Te aviso aqui quando responder.`,
  M04: () => "Isso precisa da liberação do responsável. Já chamei no privado. Nada foi feito ainda.",
  M05: (d: Resumo) =>
    linhas(
      `Você vai liberar o pedido *${d.codigo}*:`,
      linhaDaAcao(d),
      paraQuem(d.destino),
      "",
      "Para confirmar, responda *SIM*.",
      "Para desistir, responda *NÃO*.",
    ),
  M06: (d: ComCodigo & { prazo: string }) =>
    `Não liberei o pedido *${d.codigo}*. Ele continua aberto até ${d.prazo}.\nPara liberar, mande *LIBERA ${d.codigo}* de novo.`,
  M07: (d: Resumo & { protocolo: string | null }) =>
    linhas(`*Pedido ${d.codigo} liberado e concluído*`, `${emUmaLinha(d)}.`, comprovante(d.protocolo)),
  M08_falhou: (d: ComCodigo & { erro: string }) =>
    `Liberei o pedido *${d.codigo}*, mas *não consegui concluir*: ${limparCampo(d.erro, 90)}.\nNada foi feito. Para tentar de novo, é preciso um novo pedido.`,
  M08_incerto: (d: ComCodigo & { onde: string; equipe: EquipeMaxima }) =>
    `Liberei o pedido *${d.codigo}*, mas *não sei se concluiu*.\nNão vou repetir sozinho. Confira em ${limparCampo(d.onde, 40)} antes de pedir de novo.\n${SOBRE_A_EQUIPE[d.equipe]}`,
  /** A trava não tinha ação automática por trás. */
  sem_acao: (d: ComCodigo) =>
    `A liberação do pedido *${d.codigo}* foi registrada. Não existe ação automática ligada a ele, então *nada foi executado* por mim.\nO que falta precisa ser feito por quem pediu.`,
  aguardando_banco: (d: ComCodigo) =>
    `A liberação do pedido *${d.codigo}* foi registrada e o pagamento foi enviado ao banco. *Ainda não foi pago.*\nAguarda confirmação no aplicativo do banco. Não vou enviar de novo.`,
  M09: (d: Omit<Resumo, "destino"> & { aprovador: string; protocolo: string | null }) => {
    const quanto = reais(d.valor);
    return linhas(
      `${nome(d.aprovador)} liberou o pedido *${d.codigo}*.`,
      `${limparCampo(d.acao, 40)}${quanto ? ` de ${quanto}` : ""}: concluído.`,
      comprovante(d.protocolo),
    );
  },
  M10: (d: ComCodigo) =>
    `Pedido *${d.codigo}* negado. Nada foi feito.\nQuer dizer o motivo? Responda em uma frase. Se não quiser, é só ignorar.`,
  M11: (d: ComCodigo & { aprovador: string; justificativa: string | null }) =>
    `${nome(d.aprovador)} negou o pedido *${d.codigo}*. Nada foi feito.\nMotivo: ${limparCampo(d.justificativa ?? "", 160)}`,
  M12: (d: { solicitante: string | null }) =>
    d.solicitante === null ? "Anotado." : `Anotado. Passei o motivo para ${nome(d.solicitante)}.`,
  M13: (d: Resumo & { prazo: string }) => {
    const quanto = reais(d.valor);
    return `Lembrete: o pedido *${d.codigo}* (${limparCampo(d.acao, 40)}${quanto ? `, ${quanto}` : ""}) espera sua resposta.\n${opcoes(d.codigo)}\nVale até ${d.prazo}.`;
  },
  /** `horas` = prazo de subida da Organização (padrão 3). */
  M14: (d: PedidoNoTexto & { organizacao: string; aprovador: string; horas: number }) =>
    linhas(
      `*Pedido de liberação ${d.codigo}*`,
      limparCampo(d.organizacao, 40),
      `${nome(d.aprovador)} não respondeu em ${d.horas}h.`,
      "",
      linhaDaAcao(d),
      paraQuem(d.destino),
      `Por que travou: ${POR_QUE_TRAVOU[d.motivo]}`,
      "",
      opcoes(d.codigo),
      `Vale até ${d.prazo}.`,
    ),
  M15: (d: ComCodigo & { superior: string; prazo: string }) =>
    `Também enviei o pedido *${d.codigo}* para ${nome(d.superior)}. Você ainda pode responder até ${d.prazo}.`,
  M16: (d: ComCodigo) =>
    `O pedido *${d.codigo}* expirou sem resposta. *Nada foi feito.*\nSe ainda for preciso, é só pedir de novo.`,
  M17_registrada: (d: ComCodigo & { falta: { tipo: "pessoa" | "responsavel_da_organizacao"; nome: string } | null }) => {
    const falta = !d.falta
      ? "outra pessoa"
      : d.falta.tipo === "pessoa"
        ? `outra pessoa: ${nome(d.falta.nome)}`
        : `o responsável da ${limparCampo(d.falta.nome, 40)}`;
    return `Sua liberação do pedido *${d.codigo}* está registrada. Falta ${falta}.\n*Nada foi feito ainda.*`;
  },
  M17_falta_voce: (d: Resumo & { primeiro: string; prazo: string }) =>
    `${nome(d.primeiro)} já liberou o pedido *${d.codigo}*. Falta você.\n${linhaDaAcao(d)}\n${opcoes(d.codigo)}\nVale até ${d.prazo}.`,
  M18: (d: ComCodigo & { aprovador: string; decisao: "liberou" | "negou" }) =>
    `${nome(d.aprovador)} ${d.decisao} o pedido *${d.codigo}*. Você não precisa responder.`,
  /** `abertos` do mais antigo ao mais novo. Sem pedido aberto, a resposta é a M20. */
  M19: (d: { abertos: readonly Pick<Resumo, "codigo" | "acao" | "valor">[] }): string => {
    if (d.abertos.length === 0) return TEXTOS_DE_LIBERACAO.M20({ codigo: null });
    const lista = d.abertos.slice(0, 3).map((p) => {
      const quanto = reais(p.valor);
      return `${p.codigo} · ${limparCampo(p.acao, 40)}${quanto ? `, ${quanto}` : ""}`;
    });
    const resto = d.abertos.length - lista.length;
    if (resto > 0) lista.push(`e mais ${resto}: mande *pendências*`);
    return `Preciso do código do pedido. Abertos para você:\n${lista.join("\n")}\nResponda *LIBERA código* ou *NEGA código*.`;
  },
  /** Igual para código errado, alheio ou sem permissão. `null` quando o comando foi recusado: não repita o que veio. */
  M20: (d: { codigo: string | null }): string =>
    `Não achei pedido aberto para você com ${d.codigo ? `o código ${d.codigo}` : "esse código"}. Mande *pendências* para ver os seus.`,
  M21: (d: ComCodigo & { decisao: "liberado" | "negado" | "expirado" | "substituído"; dataHora: string }) =>
    `O pedido *${d.codigo}* já foi ${d.decisao} em ${d.dataHora}. Nada mais a fazer.`,
  M22: (d: { equipe: EquipeMaxima }) =>
    `Isso precisa de liberação, mas não achei responsável com número cadastrado. ${SOBRE_A_EQUIPE[d.equipe]} Nada foi feito.`,
  M23: (d: ComCodigo) =>
    `Detalhes do pedido *${d.codigo}*. Ele continua aberto:\n*LIBERA ${d.codigo}* ou *NEGA ${d.codigo}*.`,
  M23_sem_pdf: (d: PedidoNoTexto & { origem: string }) =>
    linhas(
      `Não consegui mandar o PDF agora. Resumo do pedido *${d.codigo}*:`,
      emUmaLinha(d),
      `Regra: ${POR_QUE_TRAVOU[d.motivo]}`,
      `Fonte: ${limparCampo(d.origem, 60)}`,
      `O pedido continua aberto até ${d.prazo}.`,
    ),
  /** `codigo: null` quando não dá para saber a qual pedido a pessoa respondeu. */
  M24: (d: { codigo: string | null }) =>
    `Para decidir, escreva *LIBERA ${d.codigo ?? "código"}* ou *NEGA ${d.codigo ?? "código"}*. Áudio e reação não valem.`,
  /** Encaminhada, editada, citada, com legenda ou antiga: a pessoa certa precisa digitar de novo. */
  digite_de_novo: () =>
    "Para decidir, escreva o comando você mesmo, em uma mensagem nova. Mensagem encaminhada, editada, antiga ou respondendo a outra não vale. Nada foi feito.",
  M25: (d: { codigo: string | null }) => `Liberação só vale aqui no privado. Responda ${opcoes(d.codigo ?? "código")}`,
  M26: (d: ComCodigo) =>
    `O pedido *${d.codigo}* mudou e não vale mais. Nada foi feito. Confira o novo pedido abaixo.`,
  /** A quem pediu, quando a equipe Máxima precisa conferir antes. */
  auditor_discordou: () =>
    "Os números não bateram na conferência. A equipe Máxima vai revisar antes de seguir. Nada foi feito ainda.",
};
