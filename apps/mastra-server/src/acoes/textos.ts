import { cortar, diaCurto, limparCampo, limparTexto, relogioDeParede } from "../conversa/texto.js";
import { formatarReais } from "../liberacao/valor.js";
import type { Valor } from "../liberacao/valor.js";
import { codigoDaAcao, codigoDoPedido } from "./comandos.js";
import type { FiltroDePendencias } from "./comandos.js";

export interface PendenciasDaPessoa {
  liberacoes: readonly { codigo: string; acao: string; valor: Valor; expiraEm: Date }[];
  /** Do mais antigo ao mais novo. */
  confirmacoes: readonly { resumo: string }[];
  /** `prazo` é o dia `AAAA-MM-DD`. */
  acoes: readonly { codigo: number; descricao: string; prazo: string }[];
}

const LARGURA = 40;
/** Usada quando a lista cheia passaria do limite da mensagem. */
const LARGURA_APERTADA = 32;
const LIMITE_DO_TEXTO = 600;
const MINIMO_DA_DESCRICAO = 10;
const MAXIMO: Readonly<Record<FiltroDePendencias, number>> = { liberar: 3, confirmar: 2, fazer: 3 };
/** Com filtro cabe mais, ainda abaixo de 600 caracteres. */
const MAXIMO_FILTRADO = 8;

const linha = (inicio: string, descricao: string, fim: string, largura = LARGURA): string =>
  `${inicio}${cortar(limparCampo(descricao, LARGURA), Math.max(MINIMO_DA_DESCRICAO, largura - inicio.length - fim.length))}${fim}`;

function bloco(titulo: string, itens: string[], filtro: FiltroDePendencias, ajuda: string, filtrado: boolean): string {
  const mostra = itens.slice(0, filtrado ? MAXIMO_FILTRADO : MAXIMO[filtro]);
  const resto = itens.length - mostra.length;
  if (resto > 0) mostra.push(filtrado ? `e mais ${resto}, conforme você resolver estes` : `e mais ${resto}: mande *pendências ${filtro}*`);
  return [`*${titulo}*`, ...mostra, ajuda].join("\n");
}

const dia = (iso: string): string => diaCurto(iso);
const nome = (texto: string): string => limparCampo(texto, 30);
const descricao = (texto: string): string => limparCampo(texto, 80);
type SobreAcao = { acao: number };
/** O que se sabe do aviso a outra pessoa. O texto só diz o que aconteceu. `quando`: já em palavras; `null` = não se sabe a hora. */
export type SituacaoDoAviso = { tipo: "enviado" } | { tipo: "adiado"; quando: string | null } | { tipo: "incerto" } | { tipo: "nao_saiu" };
type Mudanca = { tipo: "prazo"; novoPrazo: string } | { tipo: "passar"; para: string } | { tipo: "prova" };

const recebeDepois = (quem: string, quando: string | null): string => `${quem} recebe o aviso ${quando ?? "no próximo horário permitido"}.`;
function avisoEmPalavras(aviso: SituacaoDoAviso, quem: string): string {
  switch (aviso.tipo) {
    case "enviado":
      return `Já avisei ${quem}.`;
    case "adiado":
      return recebeDepois(quem[0]!.toUpperCase() + quem.slice(1), aviso.quando);
    case "incerto":
      return `Mandei o aviso para ${quem}, mas o WhatsApp não confirmou.`;
    case "nao_saiu":
      return `Ainda não consegui avisar ${quem}.`;
  }
}

function pedidoEmPalavras(m: Mudanca): string {
  if (m.tipo === "prazo") return `novo prazo ${dia(m.novoPrazo)}`;
  return m.tipo === "passar" ? `passar para ${nome(m.para)}` : "conferir a prova";
}

type ListaDePendencias = PendenciasDaPessoa & { filtro: FiltroDePendencias | null; agora: Date; fuso: string };

function listar(d: ListaDePendencias, largura: number): string {
  const hoje = relogioDeParede(d.agora, d.fuso).dia;
  const quer = (f: FiltroDePendencias) => d.filtro === null || d.filtro === f;
  const liberacoes = quer("liberar") ? [...d.liberacoes].sort((a, b) => a.expiraEm.getTime() - b.expiraEm.getTime()) : [];
  const confirmacoes = quer("confirmar") ? d.confirmacoes : [];
  const acoes = quer("fazer") ? [...d.acoes].sort((a, b) => a.prazo.localeCompare(b.prazo)) : [];
  const total = liberacoes.length + confirmacoes.length + acoes.length;
  if (total === 0) return "Nada pendente com você agora.";

  const filtrado = d.filtro !== null;
  const blocos = [`*Esperando você* (${total})`];
  const primeira = liberacoes[0];
  if (primeira) {
    const itens = liberacoes.map((p) => {
      const vence = relogioDeParede(p.expiraEm, d.fuso);
      const quanto = p.valor.situacao === "legivel" ? ` ${formatarReais(p.valor.centavos)}` : "";
      return linha(`${p.codigo} · `, p.acao, `${quanto}, até ${vence.dia === hoje ? "" : `${dia(vence.dia)} `}${vence.hora}`, largura);
    });
    blocos.push(bloco("Liberar", itens, "liberar", `Responda *LIBERA ${primeira.codigo}* ou *DETALHES ${primeira.codigo}*`, filtrado));
  }
  if (confirmacoes.length) {
    blocos.push(bloco("Confirmar", confirmacoes.map((c) => linha("", c.resumo, "", largura)), "confirmar", "Responda *mostrar*", filtrado));
  }
  const atrasada = acoes[0];
  if (atrasada) {
    const itens = acoes.map((a) => linha(`${codigoDaAcao(a.codigo)} · `, a.descricao, `, ${a.prazo < hoje ? "venceu" : "até"} ${dia(a.prazo)}`, largura));
    blocos.push(bloco("Fazer", itens, "fazer", `Responda *feito ${codigoDaAcao(atrasada.codigo)}* quando terminar`, filtrado));
  }
  return blocos.join("\n\n");
}

export const TEXTOS_DE_ACAO = {
  /** P01 e P02. Liberação que vence primeiro e ação mais atrasada aparecem antes. */
  pendencias: (d: ListaDePendencias): string => {
    const lista = listar(d, LARGURA);
    return lista.length <= LIMITE_DO_TEXTO ? lista : listar(d, LARGURA_APERTADA);
  },
  /** P03: pedido feito em grupo. */
  pendencias_no_grupo: () => "Te mandei suas pendências no privado.",
  nada_para_mostrar: () => "Não tem nada esperando sua confirmação agora.",

  /** Igual para código errado e ação de outra pessoa. */
  acao_nao_encontrada: (d: SobreAcao) =>
    `Não achei ação aberta sua com o código ${codigoDaAcao(d.acao)}. Mande *pendências* para ver as suas.`,
  qual_acao: (d: { acoes: readonly { codigo: number; descricao: string }[] }) =>
    [
      "Sobre qual ação você está falando?",
      ...d.acoes.slice(0, 5).map((a) => linha(`${codigoDaAcao(a.codigo)} · `, a.descricao, "")),
      d.acoes.length > 5 ? `e mais ${d.acoes.length - 5}: mande *pendências fazer*` : "",
      "Responda só o código.",
    ].filter(Boolean).join("\n"),
  um_por_vez: () =>
    "Um código por mensagem, para eu não me confundir. Nada mudou.\nEx.: *feito A17*, *ACEITA P9* ou *RECUSA P9 motivo*.",

  /** `prova` = o que foi combinado, em palavras. */
  pedir_prova: (d: SobreAcao & { descricao: string; prova: string }) =>
    `*${codigoDaAcao(d.acao)}* · ${descricao(d.descricao)}\nPara dar baixa, me mande a prova combinada: ${limparCampo(d.prova, 80)}.`,
  confirmar_prova: (d: SobreAcao & { descricao: string }) =>
    `Isso é a prova da *${codigoDaAcao(d.acao)}* (${descricao(d.descricao)})?\n*1* Sim  *3* Não`,
  concluida: (d: SobreAcao & { descricao: string }) =>
    `*${codigoDaAcao(d.acao)}* concluída: ${descricao(d.descricao)}.\nGuardei a prova que você mandou.`,
  prova_em_analise: (d: SobreAcao & { gestor: string; aviso: SituacaoDoAviso }) =>
    d.aviso.tipo === "enviado"
      ? `Recebi a prova da *${codigoDaAcao(d.acao)}* e pedi para ${nome(d.gestor)} conferir. A ação segue aberta até a resposta.`
      : `Recebi a prova da *${codigoDaAcao(d.acao)}*. Quem confere é ${nome(d.gestor)}. ${avisoEmPalavras(d.aviso, nome(d.gestor))} A ação segue aberta até a resposta.`,

  pedir_data: (d: SobreAcao) => `Qual o novo prazo da *${codigoDaAcao(d.acao)}*? Ex.: *prazo ${codigoDaAcao(d.acao)} 25/12*.`,
  data_passada: (d: SobreAcao) => `Essa data já passou. Nada mudou.\nMande assim: *prazo ${codigoDaAcao(d.acao)} 25/12*.`,
  pedir_pessoa: (d: SobreAcao) => `Para quem vai a *${codigoDaAcao(d.acao)}*? Ex.: *passar ${codigoDaAcao(d.acao)} Maria*.`,
  pessoa_nao_encontrada: (d: SobreAcao & { nome: string }) =>
    `Não achei ${nome(d.nome)} no cadastro da sua Organização. A *${codigoDaAcao(d.acao)}* continua com você.`,
  /** `opcoes` = nome e cargo de cada homônimo. */
  qual_pessoa: (d: { opcoes: readonly string[] }) =>
    `Achei mais de uma pessoa com esse nome. Qual delas?\n${d.opcoes.slice(0, 5).map((o, i) => `${i + 1}. ${limparCampo(o, 60)}`).join("\n")}`,

  prazo_mudou: (d: SobreAcao & { novoPrazo: string }) => `Novo prazo da *${codigoDaAcao(d.acao)}*: ${dia(d.novoPrazo)}.`,
  passada_adiante: (d: SobreAcao & { para: string; aviso: SituacaoDoAviso }) =>
    `A *${codigoDaAcao(d.acao)}* agora é de ${nome(d.para)}. ${d.aviso.tipo === "enviado" ? "Já avisei." : avisoEmPalavras(d.aviso, nome(d.para))}${d.aviso.tipo === "nao_saiu" ? " Fale com a pessoa." : ""}`,
  recebeu_acao: (d: SobreAcao & { de: string; descricao: string; prazo: string }) =>
    `${nome(d.de)} passou uma ação para você.\n*${codigoDaAcao(d.acao)}* · ${descricao(d.descricao)}, até ${dia(d.prazo)}\nResponda *feito ${codigoDaAcao(d.acao)}* quando terminar.`,

  pedido_enviado: (d: SobreAcao & { gestor: string; mudanca: Mudanca; aviso: SituacaoDoAviso }) =>
    d.aviso.tipo === "enviado"
      ? `Pedi para ${nome(d.gestor)}: ${pedidoEmPalavras(d.mudanca)}, na *${codigoDaAcao(d.acao)}*. Até a resposta, nada muda.`
      : `Seu pedido na *${codigoDaAcao(d.acao)}* está registrado: ${pedidoEmPalavras(d.mudanca)}. ${avisoEmPalavras(d.aviso, nome(d.gestor))} Até a resposta, nada muda.`,
  /** `aviso` = o que aconteceu com quem é da equipe Máxima nas liberações desta Organização. */
  pedido_sem_gestor: (d: SobreAcao & { aviso: SituacaoDoAviso }) =>
    `Não achei um gestor cadastrado para responder sobre a *${codigoDaAcao(d.acao)}*. Seu pedido está registrado para a equipe Máxima. ${avisoEmPalavras(d.aviso, "a equipe Máxima")} Até a resposta, nada muda.`,
  /** O pedido sem gestor, a quem é da equipe Máxima. */
  pedido_para_a_maxima: (d: { fazenda: string; pedido: string }) =>
    `*${limparCampo(d.fazenda, 60)}*: quem pediu não tem gestor cadastrado. Cadastre o gestor ou responda atendendo essa fazenda.\n${d.pedido}`,
  /** P9, a quem decide. `duvida` só no pedido de prova. */
  pedido_ao_gestor: (d: SobreAcao & { pedido: number; solicitante: string; descricao: string; mudanca: Mudanca; duvida: string | null }) =>
    [
      `*Pedido ${codigoDoPedido(d.pedido)}* de ${nome(d.solicitante)}`,
      `${codigoDaAcao(d.acao)} · ${descricao(d.descricao)}`,
      `Pede: ${pedidoEmPalavras(d.mudanca)}`,
      d.duvida ? `Dúvida: ${limparCampo(d.duvida, 90)}` : "",
      `Responda *ACEITA ${codigoDoPedido(d.pedido)}* ou *RECUSA ${codigoDoPedido(d.pedido)} motivo*.`,
    ].filter(Boolean).join("\n"),
  /** Igual para código errado, pedido de outra pessoa ou sem permissão. */
  pedido_nao_encontrado: (d: { pedido: number }) =>
    `Não achei pedido esperando você com o código ${codigoDoPedido(d.pedido)}. Nada mudou.`,
  pedido_ja_respondido: (d: { pedido: number }) => `O pedido *${codigoDoPedido(d.pedido)}* já foi respondido ou não vale mais. Nada mudou.`,
  decisao_registrada: (d: { pedido: number; aceito: boolean; solicitante: string; aviso: SituacaoDoAviso }) =>
    `Pedido *${codigoDoPedido(d.pedido)}* ${d.aceito ? "aceito" : "recusado"}. ${avisoEmPalavras(d.aviso, nome(d.solicitante))}`,
  pedido_aceito: (d: SobreAcao & { gestor: string; mudanca: Mudanca }) =>
    `${nome(d.gestor)} aceitou seu pedido na *${codigoDaAcao(d.acao)}*: ${d.mudanca.tipo === "prova" ? "prova conferida, ação concluída" : pedidoEmPalavras(d.mudanca)}.`,
  pedido_recusado: (d: SobreAcao & { gestor: string; motivo: string | null }) =>
    `${nome(d.gestor)} não aceitou seu pedido na *${codigoDaAcao(d.acao)}*. A ação continua como estava.\nMotivo: ${limparCampo(d.motivo ?? "", 160)}`,

  /** "Avisa o Fulano": prévia a quem pediu, e o aviso que sai. */
  previa_do_aviso: (d: { para: string; texto: string }) =>
    `Vou mandar para ${nome(d.para)}:\n"${limparTexto(d.texto, 300)}"\n*1* Enviar  *3* Não enviar`,
  aviso: (d: { de: string; texto: string }) => `${nome(d.de)} pediu para te avisar:\n${limparTexto(d.texto, 300)}`,

  /** C06 e C12. */
  descartado: () => "Descartado. Nada foi registrado.",
  /** `referencia` vale a qualquer hora; o número, só logo depois da pergunta. */
  resposta_invalida: (d: { referencia: string }) => `Não entendi. Responda *SIM ${d.referencia}* para confirmar ou *NÃO ${d.referencia}* para descartar.`,
};
