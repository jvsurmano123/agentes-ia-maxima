import type { PDFDocument, PDFFont, PDFPage, RGB } from "pdf-lib";
import { INTER_REGULAR, INTER_SEMINEGRITO, NEWSREADER_SEMINEGRITO } from "./marca/fontes.js";
import { ALTURA_DO_LOGO, FORMAS_DO_LOGO, LARGURA_DO_LOGO } from "./marca/logo.js";

export const A4 = { largura: 595.28, altura: 841.89 };
/** 18 mm nas laterais e 20 mm no topo e na base (spec §9.1). */
export const MARGEM = 51;
export const LARGURA_UTIL = A4.largura - 2 * MARGEM;
const TOPO = A4.altura - 57;
/** Abaixo daqui só o rodapé. */
const BASE = 74;

export const CORES = {
  papel: "#fafaf5", tinta: "#2b1f14", apoio: "#6b5e4f", oliva: "#4a7c3f", borda: "#d4cec2", cabecalho: "#f0ede6",
  perigo: "#a83a2a", fundoPerigo: "#f6e1dc", branco: "#ffffff",
} as const;

export type Estilo = { fonte: "regular" | "negrito" | "titulo"; tamanho: number; cor?: string };
export type Linha = { texto: string; estilo: Estilo };

const entrelinha = (estilo: Estilo) => estilo.tamanho * (estilo.fonte === "titulo" ? 1.15 : 1.4);
export const alturaDas = (linhas: Linha[]) => linhas.reduce((total, l) => total + entrelinha(l.estilo), 0);

const SUBSTITUTOS: Record<string, string> = { "≥": ">=", "≤": "<=", "≈": "~", "→": "->", "←": "<-", "↑": "subiu", "↓": "caiu" };

/** Página A4 com cursor de cima para baixo. O conteúdo é medido antes de desenhado, para nunca ser cortado. */
export class Folha {
  y = TOPO;
  private pagina: PDFPage;
  private readonly larguras = new Map<string, number>();
  private readonly caracteres: Record<Estilo["fonte"], Set<number>>;

  private constructor(
    readonly documento: PDFDocument,
    private readonly rgb: (vermelho: number, verde: number, azul: number) => RGB,
    private readonly fontes: Record<Estilo["fonte"], PDFFont>,
  ) {
    this.pagina = documento.addPage([A4.largura, A4.altura]);
    const conjunto = (fonte: PDFFont) => new Set(fonte.getCharacterSet());
    this.caracteres = { regular: conjunto(fontes.regular), negrito: conjunto(fontes.negrito), titulo: conjunto(fontes.titulo) };
  }

  static async abrir(): Promise<Folha> {
    // Carregadas só aqui: são pesadas, e a função publicada que as contém também atende mensagens sem PDF.
    const [{ PDFDocument, rgb }, { default: fontkit }] = await Promise.all([import("pdf-lib"), import("@pdf-lib/fontkit")]);
    // Sem a hora do computador nos metadados: a mesma entrada dá os mesmos bytes.
    const documento = await PDFDocument.create({ updateMetadata: false });
    documento.registerFontkit(fontkit);
    // Algarismos da mesma largura; sem as trocas automáticas que mudariam o texto copiado (1x2, ->).
    const embutir = (base64: string, customName: string) =>
      documento.embedFont(Buffer.from(base64, "base64"), { subset: true, customName, features: { tnum: true, calt: false, liga: false } });
    return new Folha(documento, rgb, {
      regular: await embutir(INTER_REGULAR, "MAXIMA+Inter-Regular"),
      negrito: await embutir(INTER_SEMINEGRITO, "MAXIMA+Inter-SemiBold"),
      titulo: await embutir(NEWSREADER_SEMINEGRITO, "MAXIMA+Newsreader-SemiBold"),
    });
  }

  /** Abre outra página se não couber. */
  garantir(altura: number, aoAbrir: () => void): void {
    if (this.y - altura >= BASE) return;
    this.pagina = this.documento.addPage([A4.largura, A4.altura]);
    this.y = TOPO;
    aoAbrir();
  }

  usarPagina(pagina: PDFPage): void {
    this.pagina = pagina;
  }

  /** Quebra em linhas que cabem na largura; parte a palavra que sozinha não cabe. */
  linhas(texto: string, estilo: Estilo, largura: number): Linha[] {
    const linhas: string[] = [];
    let atual = "";
    for (const palavra of this.legivel(texto, estilo.fonte).split(" ")) {
      const tentativa = atual ? `${atual} ${palavra}` : palavra;
      if (this.medir(tentativa, estilo) <= largura) {
        atual = tentativa;
        continue;
      }
      if (atual) linhas.push(atual);
      atual = "";
      for (const caractere of palavra) {
        if (atual && this.medir(atual + caractere, estilo) > largura) {
          linhas.push(atual);
          atual = "";
        }
        atual += caractere;
      }
    }
    if (atual || !linhas.length) linhas.push(atual);
    return linhas.map((linha) => ({ texto: linha.replaceAll("\u00a0", " "), estilo }));
  }

  /** Desenha a partir de `topo` e devolve onde terminou. */
  escrever(linhas: Linha[], x: number, topo: number, direitaEm?: number): number {
    let y = topo;
    for (const { texto, estilo } of linhas) {
      const altura = entrelinha(estilo);
      y -= altura;
      this.pagina.drawText(texto, {
        x: direitaEm === undefined ? x : direitaEm - this.medir(texto, estilo),
        y: y + (altura - estilo.tamanho) / 2 + estilo.tamanho * 0.22,
        size: estilo.tamanho,
        font: this.fontes[estilo.fonte],
        color: this.cor(estilo.cor ?? CORES.tinta),
      });
    }
    return y;
  }

  retangulo(x: number, topo: number, largura: number, altura: number, preenchimento: string): void {
    this.pagina.drawRectangle({ x, y: topo - altura, width: largura, height: altura, color: this.cor(preenchimento) });
  }

  traco(y: number, hex: string = CORES.borda, espessura = 0.5): void {
    this.pagina.drawLine({ start: { x: MARGEM, y }, end: { x: A4.largura - MARGEM, y }, thickness: espessura, color: this.cor(hex) });
  }

  /** Devolve a altura ocupada pelo logo. */
  logo(topo: number, largura: number): number {
    const escala = largura / LARGURA_DO_LOGO;
    for (const forma of FORMAS_DO_LOGO) {
      this.pagina.drawSvgPath(forma.caminho, { x: MARGEM, y: topo, scale: escala, color: this.cor(forma.cor) });
    }
    return ALTURA_DO_LOGO * escala;
  }

  private cor(hex: string): RGB {
    const canal = (inicio: number) => Number.parseInt(hex.slice(inicio, inicio + 2), 16) / 255;
    return this.rgb(canal(1), canal(3), canal(5));
  }

  private medir(texto: string, estilo: Estilo): number {
    let largura = 0;
    for (const caractere of texto) {
      const chave = estilo.fonte + caractere;
      let unitaria = this.larguras.get(chave);
      if (unitaria === undefined) {
        unitaria = this.fontes[estilo.fonte].widthOfTextAtSize(caractere, 1);
        this.larguras.set(chave, unitaria);
      }
      largura += unitaria;
    }
    return largura * estilo.tamanho;
  }

  /** Troca o que a fonte não desenha: símbolo por equivalente, letra pela base, emoji por nada e o resto por "?". */
  private legivel(texto: string, fonte: Estilo["fonte"]): string {
    const tem = (caractere: string) => this.caracteres[fonte].has(caractere.codePointAt(0) ?? 0);
    return Array.from(texto, (caractere) => {
      if (tem(caractere)) return caractere;
      const substituto = SUBSTITUTOS[caractere] ?? Array.from(caractere.normalize("NFD")).filter(tem).join("");
      return substituto || (/[\p{Extended_Pictographic}\p{M}\p{Emoji_Modifier}]/u.test(caractere) ? "" : "?");
    }).join("").replace(/ {2,}/g, " ").trim();
  }
}
