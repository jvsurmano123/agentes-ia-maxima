/**
 * Transforma a mensagem original em prova: tipo, arquivo sem localização, impressão digital e data. As dúvidas por
 * regra fixa ficam em `store.acoes`; aqui o modelo só pode acrescentar uma, e nunca reprova.
 */
import { createHash } from "node:crypto";
import type { NovaProva } from "@maxima/governance-db";
import type { InboundChannelMessage, TipoProva } from "@maxima/shared-types";
import { cortar } from "../conversa/texto.js";
import { chaveDaProva, type GuardaDeProvas } from "./guarda.js";

/** Bytes da mídia pelo próprio provedor, com o destino conferido por quem implementa. `null` = não deu. */
export type BaixarMidia = (msg: InboundChannelMessage) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;

export interface ProvaParaConferir {
  acao: string;
  combinado: string | null;
  tipo: TipoProva;
  texto: string | null;
  arquivo: { bytes: Uint8Array; mime: string } | null;
}
/** `true` = o conteúdo parece não bater com a ação. */
export type DuvidaDoModelo = (prova: ProvaParaConferir) => Promise<boolean>;

export type FalhaDoArquivo = "nao_baixou" | "grande" | "localizacao" | "formato" | "nao_guardou";
export type ProvaCapturada =
  | { ok: true; dados: Omit<NovaProva, "planoId" | "acaoId" | "usuarioId">; arquivo: ProvaParaConferir["arquivo"] }
  | { ok: false; motivo: FalhaDoArquivo };

const TAMANHO_MAXIMO = 15 * 1024 * 1024;
const PRAZO_DO_ARQUIVO_MS = 30_000;
const PRAZO_DO_MODELO_MS = 8_000;

/** Id da mensagem no WhatsApp, sem o chat (que traz o telefone). */
export const idDaMensagem = (msg: InboundChannelMessage): string => msg.idDoProvedor ?? msg.messageId;

// ---------------------------------------------------------------------------
// A mensagem solta é mesmo a prova combinada?
// ---------------------------------------------------------------------------
type Combinado = { acao: { oQue: string; evidenciaEsperada?: string | undefined } };
/** Sem acento nem plural, para comparar "Bebedouros" com "bebedouro". */
const palavrasDe = (texto: string): string[] =>
  (texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z]+|@/g) ?? []).map((p) => (p.length > 3 ? p.replace(/s$/, "") : p));
const palavrasDaAcao = ({ acao }: Combinado): Set<string> => new Set(palavrasDe(`${acao.oQue} ${acao.evidenciaEsperada ?? ""}`));

/** Jeitos de escrever a mesma unidade, já sem plural. */
const UNIDADES: readonly (readonly string[])[] = [
  ["kg", "kgs", "quilo", "kilo", "quilograma"], ["t", "ton", "tonelada"], ["@", "arroba"], ["l", "lt", "litro"], ["sc", "saca", "saco"],
  ["cab", "cabeca"], ["ha", "hectare"], ["un", "und", "unidade"], ["m", "metro"], ["cm", "centimetro"], ["mm", "milimetro"],
];

/** Só um número ou um número com a unidade do combinado. "terminei às 15h" tem número, mas é conversa. */
export function numeroCombinado(texto: string, acao: Combinado): boolean {
  const partes = /^\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[.,]\d+)?\s*([\p{L}@]*)\s*[.!]*\s*$/u.exec(texto);
  if (!partes) return false;
  const [unidade] = palavrasDe(partes[1]!);
  if (!unidade) return true;
  const combinadas = palavrasDaAcao(acao);
  return (UNIDADES.find((u) => u.includes(unidade)) ?? [unidade]).some((u) => combinadas.has(u));
}

const SEM_ASSUNTO = new Set(
  "a o as os e de da do das dos em no na ta esta foi aqui ai segue feito feita pronto pronta terminei terminado concluido ok prova foto imagem nota documento comprovante recibo relatorio".split(" "),
);
/** Sem legenda, ou com uma que só fala da ação. "A cerca caiu" é outro assunto, mesmo logo depois do pedido. */
export function legendaDaProva(texto: string | null, acao: Combinado): boolean {
  const daAcao = palavrasDaAcao(acao);
  return palavrasDe(texto ?? "").every((p) => SEM_ASSUNTO.has(p) || daAcao.has(p));
}

async function comPrazo<T>(promessa: Promise<T>, ms: number): Promise<T> {
  let relogio: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, falhar) => {
    relogio = setTimeout(() => falhar(new Error("Tempo esgotado.")), ms);
  });
  try {
    return await Promise.race([promessa, limite]);
  } finally {
    clearTimeout(relogio);
  }
}

/** Baixa, tira a localização e guarda o arquivo. `texto` é o que a pessoa escreveu como prova, sem o comando. */
export async function capturarProva(
  deps: { baixarMidia: BaixarMidia; guarda: GuardaDeProvas },
  organizationId: string,
  msg: InboundChannelMessage,
  texto: string | null,
): Promise<ProvaCapturada> {
  const original = { sessao: msg.sessionId, providerMessageId: idDaMensagem(msg), mensagemEm: msg.timestamp, texto: texto && cortar(texto, 500) };
  if (!msg.media) return { ok: true, dados: { ...original, tipo: /\d/.test(texto ?? "") ? "numero" : "texto" }, arquivo: null };
  if (/^video\//i.test(msg.media.mimeType)) return { ok: false, motivo: "formato" };

  const baixado = await comPrazo(deps.baixarMidia(msg), PRAZO_DO_ARQUIVO_MS).catch(() => null);
  if (!baixado?.bytes.length) return { ok: false, motivo: "nao_baixou" };
  if (baixado.bytes.length > TAMANHO_MAXIMO) return { ok: false, motivo: "grande" };

  const mimeDito = (baixado.mimeType || msg.media.mimeType).split(";")[0]!.trim().toLowerCase();
  // Foto mandada como documento continua sendo foto, e é a que chega com a localização.
  const ehFoto = msg.media.kind === "image" || mimeDito.startsWith("image/") || formatoDeImagem(baixado.bytes) !== null;
  const limpa = ehFoto ? fotoSemLocalizacao(baixado.bytes) : null;
  if (ehFoto && !limpa) return { ok: false, motivo: "localizacao" };
  const bytes = limpa?.bytes ?? baixado.bytes;
  const mime = limpa?.mime ?? (/^[\w.+-]+\/[\w.+-]+$/.test(mimeDito) ? mimeDito : "application/octet-stream");

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const arquivoChave = chaveDaProva(organizationId, sha256);
  try {
    await comPrazo(deps.guarda.salvar(arquivoChave, bytes, mime), PRAZO_DO_ARQUIVO_MS);
  } catch {
    return { ok: false, motivo: "nao_guardou" };
  }
  const tipo: TipoProva = ehFoto ? "foto" : msg.media.kind === "audio" ? "audio" : "documento";
  return {
    ok: true,
    dados: { ...original, tipo, sha256, arquivoChave, arquivoStatus: "guardado", mime, bytes: bytes.length },
    arquivo: { bytes, mime },
  };
}

/** Modelo fora do ar, lento ou ausente: valem só as regras fixas. */
export async function perguntarAoModelo(duvida: DuvidaDoModelo | undefined, prova: ProvaParaConferir, prazoMs = PRAZO_DO_MODELO_MS): Promise<boolean> {
  if (!duvida) return false;
  try {
    return (await comPrazo(duvida(prova), prazoMs)) === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Localização embutida na foto
// ---------------------------------------------------------------------------
const trecho = (b: Uint8Array, inicio: number, fim: number): string => String.fromCharCode(...b.subarray(inicio, fim));
const juntar = (partes: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(partes));

type Formato = "image/jpeg" | "image/png" | "image/webp" | "outra";
export function formatoDeImagem(b: Uint8Array): Formato | null {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (trecho(b, 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (trecho(b, 0, 4) === "RIFF" && trecho(b, 8, 12) === "WEBP") return "image/webp";
  const outra = (trecho(b, 4, 8) === "ftyp" && /^(hei|hev|mif1|msf1|avi)/.test(trecho(b, 8, 12))) || ["II*\0", "MM\0*", "GIF8"].includes(trecho(b, 0, 4));
  return outra ? "outra" : null;
}

/**
 * Copia só o que desenha a foto; EXIF, XMP, comentários e o que vier depois do fim ficam de fora. `null` = formato
 * que não sei limpar ou arquivo cortado: não guarde.
 */
export function fotoSemLocalizacao(b: Uint8Array): { bytes: Uint8Array; mime: string } | null {
  const formato = formatoDeImagem(b);
  const bytes = formato === "image/jpeg" ? limparJpeg(b) : formato === "image/png" ? limparPng(b) : formato === "image/webp" ? limparWebp(b) : null;
  return bytes && formato ? { bytes, mime: formato } : null;
}

/** Dos segmentos de aplicação, só os que mudam a cor: JFIF, perfil ICC e Adobe. */
function segmentoDaFoto(marca: number, dados: string): boolean {
  if (marca === 0xfe) return false;
  if (marca < 0xe0 || marca > 0xef) return true;
  return (marca === 0xe0 && dados.startsWith("JFIF")) || (marca === 0xe2 && dados.startsWith("ICC_PROFILE")) || (marca === 0xee && dados.startsWith("Adobe"));
}

function limparJpeg(b: Uint8Array): Uint8Array | null {
  const partes = [b.subarray(0, 2)];
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) return null;
    const marca = b[i + 1]!;
    if (marca === 0xff) {
      i += 1;
      continue;
    }
    if (marca === 0xd9) return juntar([...partes, b.subarray(i, i + 2)]);
    if (i + 4 > b.length) return null;
    let fim = i + 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    if (fim < i + 4 || fim > b.length) return null;
    // Depois do SOS vem a imagem em si, até a próxima marca de verdade.
    if (marca === 0xda) while (fim + 1 < b.length && !(b[fim] === 0xff && b[fim + 1] !== 0 && !(b[fim + 1]! >= 0xd0 && b[fim + 1]! <= 0xd7))) fim += 1;
    if (segmentoDaFoto(marca, trecho(b, i + 4, Math.min(i + 16, fim)))) partes.push(b.subarray(i, fim));
    i = fim;
  }
  return null;
}

const BLOCOS_PNG = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "bKGD", "pHYs", "sPLT", "hIST", "acTL", "fcTL", "fdAT"]);
function limparPng(b: Uint8Array): Uint8Array | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const partes = [b.subarray(0, 8)];
  for (let i = 8; i + 12 <= b.length; ) {
    const fim = i + 12 + v.getUint32(i);
    if (fim > b.length) return null;
    const bloco = trecho(b, i + 4, i + 8);
    if (BLOCOS_PNG.has(bloco)) partes.push(b.subarray(i, fim));
    if (bloco === "IEND") return juntar(partes);
    i = fim;
  }
  return null;
}

const BLOCOS_WEBP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
function limparWebp(b: Uint8Array): Uint8Array | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const total = 8 + v.getUint32(4, true);
  if (total > b.length) return null;
  const partes: Uint8Array[] = [];
  for (let i = 12; i < total; ) {
    if (i + 8 > total) return null;
    const tamanho = v.getUint32(i + 4, true);
    const fim = i + 8 + tamanho + (tamanho % 2);
    if (fim > total) return null;
    const bloco = trecho(b, i, i + 4);
    if (BLOCOS_WEBP.has(bloco)) {
      const copia = b.slice(i, fim);
      // O cabeçalho anuncia EXIF (0x08) e XMP (0x04), que saíram.
      if (bloco === "VP8X") copia[8]! &= ~0x0c;
      partes.push(copia);
    }
    i = fim;
  }
  if (partes.length === 0) return null;
  const saida = juntar([b.subarray(0, 12), ...partes]);
  new DataView(saida.buffer).setUint32(4, saida.length - 8, true);
  return saida;
}
