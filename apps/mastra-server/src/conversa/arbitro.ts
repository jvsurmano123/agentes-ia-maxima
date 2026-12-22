import { lerComandoDeLiberacao } from "../liberacao/gramatica.js";
import { frase, limparCampo } from "./texto.js";

/**
 * O que espera resposta curta de uma pessoa agora. Só entram itens abertos e no prazo.
 * - `confirmacao`: aceita `1`, `sim`, `3`, `não`.
 * - `escolha`: aceita o número da lista.
 * - `conteudo`: espera um dado, como a prova em número.
 */
export interface InteracaoAberta {
  id: string;
  tipo: "confirmacao" | "escolha" | "conteudo";
  /** Palavra única entre as abertas, para desempatar com `SIM A17`. */
  referencia: string;
  /** Completa "Para ...": `confirmar a prova da A17`. */
  paraQue: string;
  /** A pergunta foi a última mensagem do Max para a pessoa, há no máximo 15 minutos. Sem isso, só com o código. */
  recente: boolean;
}

export interface EsperasAbertas {
  /** Códigos com `LIBERA` feito há menos de 10 minutos. */
  liberacoes: readonly string[];
  interacoes: readonly InteracaoAberta[];
  escolhaDeFazenda: boolean;
}

export type DonoDaResposta =
  /** Só nasce de `SIM` ou `NÃO`. Com código escrito, quem decide confere se ele espera por essa pessoa. */
  | { dono: "liberacao"; resposta: "sim" | "nao"; codigo: string }
  | { dono: "interacao"; id: string; resposta: "confirmar" | "corrigir" | "descartar" | "invalida" }
  | { dono: "interacao"; id: string; numero: number }
  | { dono: "fazenda"; numero: number }
  /** Nada é executado: mande `textoDaPergunta`. */
  | { dono: "perguntar" };

const NUMERO = /^(\d{1,2}) ?[.)!]*$/;
const PELO_NUMERO: Readonly<Record<number, "confirmar" | "corrigir" | "descartar">> = { 1: "confirmar", 2: "corrigir", 3: "descartar" };

/**
 * Diz de quem é um "1", "sim" ou "não". Um número nunca chega à liberação.
 * `null` = não é resposta curta ou ninguém espera por ela: siga a ordem normal da conversa.
 */
export function arbitrar(texto: string, abertas: EsperasAbertas): DonoDaResposta | null {
  const { liberacoes, interacoes, escolhaDeFazenda } = abertas;
  const numero = NUMERO.exec(texto.trim())?.[1];
  if (numero !== undefined) return donoDoNumero(Number(numero), abertas);

  const comReferencia = /^(SIM|NAO) (\S+)$/.exec(frase(texto));
  const citada = comReferencia && interacoes.find((i) => i.tipo === "confirmacao" && frase(i.referencia) === comReferencia[2]);
  if (citada) return { dono: "interacao", id: citada.id, resposta: comReferencia[1] === "SIM" ? "confirmar" : "descartar" };

  const comando = lerComandoDeLiberacao(texto);
  if (comando?.tipo !== "sim" && comando?.tipo !== "nao") return null;
  if (comando.codigo) return { dono: "liberacao", resposta: comando.tipo, codigo: comando.codigo };

  const [codigo, ...outros] = liberacoes;
  if (codigo) {
    if (outros.length || interacoes.length || escolhaDeFazenda) return { dono: "perguntar" };
    return { dono: "liberacao", resposta: comando.tipo, codigo };
  }
  const [unica, ...demais] = interacoes.filter((i) => i.tipo === "confirmacao");
  if (!unica) return null;
  if (demais.length || !unica.recente) return { dono: "perguntar" };
  return { dono: "interacao", id: unica.id, resposta: comando.tipo === "sim" ? "confirmar" : "descartar" };
}

function donoDoNumero(numero: number, { interacoes, escolhaDeFazenda }: EsperasAbertas): DonoDaResposta | null {
  const [unica, ...demais] = interacoes;
  if (!unica) return escolhaDeFazenda ? { dono: "fazenda", numero } : null;
  if (demais.length || escolhaDeFazenda || !unica.recente) return { dono: "perguntar" };
  if (unica.tipo !== "confirmacao") return { dono: "interacao", id: unica.id, numero };
  return { dono: "interacao", id: unica.id, resposta: PELO_NUMERO[numero] ?? "invalida" };
}

/** C11: diz como responder a cada coisa sem ambiguidade. Toda saída oferecida aqui é aceita por `arbitrar` ou pelo código da ação. */
export function textoDaPergunta({ liberacoes, interacoes, escolhaDeFazenda }: EsperasAbertas): string {
  const itens = liberacoes.map((codigo) => `Para liberar o pedido *${codigo}*, responda *SIM ${codigo}*.`);
  for (const i of interacoes) {
    const como =
      i.tipo === "confirmacao" ? `responda *SIM ${i.referencia}* ou *NÃO ${i.referencia}*`
      : i.tipo === "escolha" ? (i.referencia === "ACAO" ? "responda o código dela" : `responda *${i.referencia}*`)
      : `comece a mensagem com *feito ${i.referencia}*`;
    itens.push(`Para ${limparCampo(i.paraQue, 60)}, ${como}.`);
  }
  if (escolhaDeFazenda) itens.push("Para escolher a fazenda, responda o nome dela.");
  const mostra = itens.slice(0, 5);
  if (itens.length > mostra.length) mostra.push(`E mais ${itens.length - mostra.length}: mande *pendências*.`);
  if (itens.length > 1) return `Há mais de uma coisa esperando você. Nada foi feito ainda.\n${mostra.join("\n")}`;
  return `Para eu não me confundir, preciso do código. Nada foi feito ainda.\n${mostra.join("\n")}\nSe era outro assunto, me diga em uma frase.`;
}
