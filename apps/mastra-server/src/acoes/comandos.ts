import { emLinha, frase, limparTexto } from "../conversa/texto.js";

export type FiltroDePendencias = "liberar" | "confirmar" | "fazer";
export type ComandoDeAcao =
  | { tipo: "pendencias"; filtro: FiltroDePendencias | null }
  | { tipo: "mostrar" }
  /** Só o código, em resposta a "qual ação?". */
  | { tipo: "codigo"; acao: number }
  /** `acao: null` = "feito" sozinho: só vale se houver uma única ação cobrada; senão, siga para o agente. */
  | { tipo: "feito"; acao: number | null; prova: string | null }
  | { tipo: "prazo"; acao: number; quando: string | null }
  | { tipo: "passar"; acao: number; para: string | null }
  | { tipo: "aceita"; pedido: number }
  | { tipo: "recusa"; pedido: number; motivo: string | null }
  /** Dois códigos na mesma mensagem ou texto sobrando no ACEITA: nada muda. */
  | { tipo: "um_por_vez" };

const FRASES: Readonly<Record<string, ComandoDeAcao>> = {
  PENDENCIAS: { tipo: "pendencias", filtro: null },
  "MINHAS ACOES": { tipo: "pendencias", filtro: null },
  "O QUE FALTA": { tipo: "pendencias", filtro: null },
  "PENDENCIAS LIBERAR": { tipo: "pendencias", filtro: "liberar" },
  "PENDENCIAS CONFIRMAR": { tipo: "pendencias", filtro: "confirmar" },
  "PENDENCIAS FAZER": { tipo: "pendencias", filtro: "fazer" },
  MOSTRAR: { tipo: "mostrar" },
  FEITO: { tipo: "feito", acao: null, prova: null },
};

const NUMERO = "([1-9]\\d{0,6})";
const SOBRE_ACAO = new RegExp(`^(feito|prazo|passar) a${NUMERO}(?:[.!:,;]*\\s([^]+)|[.!]*)$`, "i");
const SOBRE_PEDIDO = new RegExp(`^(aceita|recusa) p${NUMERO}(?:[.!:,;]*\\s([^]+)|[.!]*)$`, "i");
const SO_CODIGO = new RegExp(`^a${NUMERO}[.!]*$`, "i");
const OUTRO_CODIGO = /^(?:e |, ?)?[ap][1-9]\d*(?![\p{L}\d])/iu;

export const codigoDaAcao = (n: number): string => `A${n}`;
export const codigoDoPedido = (n: number): string => `P${n}`;

/** Lê a mensagem inteira, sem banco nem modelo. `null` = segue para o agente. */
export function lerComandoDeAcao(texto: string): ComandoDeAcao | null {
  const fixa = FRASES[frase(texto)];
  // "feito?" é pergunta de quem cobra.
  if (fixa) return fixa.tipo === "feito" && texto.includes("?") ? null : fixa;
  const linha = emLinha(texto);
  const so = SO_CODIGO.exec(linha);
  if (so) return { tipo: "codigo", acao: Number(so[1]) };

  const partes = SOBRE_ACAO.exec(linha) ?? SOBRE_PEDIDO.exec(linha);
  if (!partes) return null;
  const numero = Number(partes[2]);
  const resto = partes[3]?.normalize("NFC") ?? null;
  if (resto && OUTRO_CODIGO.test(resto)) return { tipo: "um_por_vez" };
  const complemento = (limite: number, tirar = /^$/) => resto && limparTexto(resto.replace(tirar, ""), limite);
  switch (partes[1]?.toLowerCase()) {
    case "feito":
      return { tipo: "feito", acao: numero, prova: complemento(500) };
    case "prazo":
      return { tipo: "prazo", acao: numero, quando: complemento(40, /^(?:(?:para|pra|até|ate) )?(?:o )?(?:dia )?/i) };
    case "passar":
      return { tipo: "passar", acao: numero, para: complemento(60, /^(?:para|pra) (?:[oa] )?/i) };
    case "aceita":
      return resto ? { tipo: "um_por_vez" } : { tipo: "aceita", pedido: numero };
    default:
      return { tipo: "recusa", pedido: numero, motivo: complemento(160) };
  }
}

/** Sem ano, uma data que já passou só pula para o ano que vem se estiver a até meio ano daqui. */
const DIAS_PARA_VIRAR_O_ANO = 183;
const DIA_MS = 86_400_000;

/**
 * Data pedida em `prazo A17 25/12`. `hoje` é o dia (`AAAA-MM-DD`) no fuso da Organização.
 * Aceita `hoje`, `amanhã`, `25/12`, `25/12/26` e `25/12/2026`.
 */
export function lerData(texto: string, hoje: string): { ok: true; dia: string } | { ok: false; motivo: "invalida" | "passada" } {
  const inicio = Date.parse(`${hoje}T00:00:00Z`);
  const comoDia = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const dita = frase(texto);
  if (dita === "HOJE") return { ok: true, dia: hoje };
  if (dita === "AMANHA") return { ok: true, dia: comoDia(inicio + DIA_MS) };

  const partes = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(dita);
  if (!partes) return { ok: false, motivo: "invalida" };
  const [dia, mes, ano] = [Number(partes[1]), Number(partes[2]), partes[3]];
  const em = (a: number): number | null => {
    const data = new Date(Date.UTC(a, mes - 1, dia));
    return data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia ? data.getTime() : null;
  };
  const esteAno = Number(hoje.slice(0, 4));
  let alvo = em(ano ? Number(ano.padStart(4, "20")) : esteAno);
  if (!ano && (alvo === null || alvo < inicio)) {
    const proximo = em(esteAno + 1);
    if (proximo !== null && proximo - inicio <= DIAS_PARA_VIRAR_O_ANO * DIA_MS) alvo = proximo;
  }
  if (alvo === null) return { ok: false, motivo: "invalida" };
  return alvo < inicio ? { ok: false, motivo: "passada" } : { ok: true, dia: comoDia(alvo) };
}
