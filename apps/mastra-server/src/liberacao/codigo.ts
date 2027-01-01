import { randomBytes } from "node:crypto";

/** 31 símbolos: sem `0 O 1 I L`, que se confundem. */
export const ALFABETO_DO_CODIGO = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const TAMANHO = 4;
/** Maior múltiplo de 31 que cabe em um byte: acima dele o resto da divisão favoreceria alguns símbolos. */
const TETO_SEM_VIES = 256 - (256 % ALFABETO_DO_CODIGO.length);

const NO_ALFABETO = new RegExp(`^[${ALFABETO_DO_CODIGO}]{${TAMANHO}}$`);
export const ehCodigo = (texto: string): boolean => NO_ALFABETO.test(texto);

/** `ESSA` e `2345` são palavra e número comuns; `A234` e `P234` são ação e pedido ao gestor. */
const confunde = (codigo: string): boolean => /^(?:\D+|\d+|[AP]\d+)$/.test(codigo);

/** Sorteia um código. A unicidade entre os abertos e o não reuso são do banco: colidiu, sorteie outro. */
export function gerarCodigo(aleatorio: (n: number) => Uint8Array = randomBytes): string {
  for (;;) {
    let codigo = "";
    while (codigo.length < TAMANHO) {
      for (const byte of aleatorio(TAMANHO)) {
        if (byte < TETO_SEM_VIES && codigo.length < TAMANHO) codigo += ALFABETO_DO_CODIGO[byte % ALFABETO_DO_CODIGO.length];
      }
    }
    if (!confunde(codigo)) return codigo;
  }
}
