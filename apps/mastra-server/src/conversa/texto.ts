/** Leitura e escrita de texto comuns às conversas sem modelo. Tudo puro: relógio e fuso vêm de quem chama. */

/** Caractere que não aparece para a pessoa (largura zero, controle, preenchimento). */
export const INVISIVEL = /[\p{Default_Ignorable_Code_Point}\u2800]|(?![\t\n\r])\p{Cc}/gu;
/** Fica no lugar de letra de outro alfabeto, para reconhecer um comando disfarçado sem aceitá-lo. */
export const CORINGA = "\uFFFD";

/** Sem acento e em maiúscula, só para letras comuns: letra de outro alfabeto continua diferente. */
export const dobrar = (texto: string): string =>
  texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[a-z]/g, (letra) => letra.toUpperCase());

/** Tira só espaço comum das pontas: `trim()` também tiraria um caractere invisível. */
const semPontas = (texto: string): string => texto.replace(/^[ \t\r\n\u00a0]+|[ \t\r\n\u00a0]+$/g, "");

/** Espaços repetidos viram um. Quebra de linha continua: comando ocupa uma linha só. */
export const emLinha = (texto: string): string => semPontas(texto).replace(/[ \t\u00a0]+/g, " ");

/** Mensagem inteira para comparar com frase fixa: sem acento, em maiúscula e sem pontuação no fim. */
export const frase = (texto: string): string => dobrar(emLinha(texto)).replace(/ ?[.!?]+$/, "");

/** Como a pessoa enxerga o texto: sem invisíveis e com letra de outro alfabeto trocada pelo coringa. */
export const esqueleto = (texto: string): string =>
  dobrar(texto.replace(INVISIVEL, "").normalize("NFKD")).replace(/(?![A-Z0-9])[\p{L}\p{N}]/gu, CORINGA);

const DADO_SENSIVEL: readonly [RegExp, string][] = [
  // Pede letra ou número antes do "@": "@Fulano" é menção, não e-mail. O limite evita busca lenta em texto longo.
  [/[\p{L}\p{N}][^\s@]{0,64}@\S+/gu, "…"],
  [/\b[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}\b/gi, "…"],
  [/\b(senha)\b\W{0,3}\S+/gi, "$1 …"],
  [/\b(cpf|cnpj|pix|chave|conta(?: corrente)?|c\/c|ag(?:[êe]ncia)?)\b[^\p{L}\d]{0,4}\d[\dx.\-/ ]*/giu, "$1 … "],
  [/\d(?:[ .\-/]?\d){10,}|\d{10}/g, "…"],
];
const PALAVRA_DE_COMANDO = /(?<![\p{L}\d])(?:liberar?|negar?|detalhes|sim)(?![\p{L}\d])/iu;
const pareceCodigo = (t: string): boolean => (/\d/.test(t) && /[a-z]/i.test(t)) || /^[A-Z]{4}$/.test(t);

function semComandoFalso(texto: string): string {
  if (!PALAVRA_DE_COMANDO.test(texto)) return texto;
  return texto.replace(/(?<![\p{L}\d])[a-z0-9]{4}(?![\p{L}\d])/giu, (palavra) => (pareceCodigo(palavra) ? "…" : palavra));
}

export function cortar(texto: string, limite: number): string {
  if (texto.length <= limite) return texto;
  return `${texto.slice(0, limite - 1).replace(/[\ud800-\udbff]$/, "").trimEnd()}…`;
}

/** Texto de fora em uma linha: sem formatação, endereço clicável, comando falso nem letra parecida. */
export function limparTexto(texto: string, limite: number, antes: (t: string) => string = (t) => t): string {
  const simples = texto
    .normalize("NFC")
    .replace(/[\s_]+/g, " ")
    .replace(INVISIVEL, "")
    .replace(/[*~`]/g, "")
    .replace(/(?![\w\u00a0-\u024f])[\p{L}\p{N}\p{M}]/gu, "");
  const inerte = antes(simples)
    .replace(/:\/\//g, " ")
    .replace(/(?<=[\p{L}\p{N}-])\.(?=\p{L}{2})/gu, ". ")
    .replace(/^[\s>#•-]+/, "");
  return cortar(semComandoFalso(inerte).replace(/ {2,}/g, " ").trim(), limite) || "não informado";
}

/** Campo do pedido ou da ação: além de `limparTexto`, some com conta, documento, chave, senha e telefone. */
export const limparCampo = (texto: string, limite: number): string =>
  limparTexto(texto, limite, (t) => DADO_SENSIVEL.reduce((s, [padrao, troca]) => s.replace(padrao, troca), t));

/** Dia (`AAAA-MM-DD`) e hora (`HHhMM`) de parede no fuso. */
export function relogioDeParede(instante: Date, fuso: string): { dia: string; hora: string } {
  const [dia = "", hora = ""] = instante.toLocaleString("sv-SE", { timeZone: fuso }).split(" ");
  return { dia, hora: hora.slice(0, 5).replace(":", "h") };
}

export const diaCurto = (dia: string): string => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;

/** `hoje às 22h40`, `amanhã às 08h15` ou `25/12 às 08h15`. */
export function formatarPrazo(instante: Date, agora: Date, fuso: string): string {
  const { dia, hora } = relogioDeParede(instante, fuso);
  const hoje = relogioDeParede(agora, fuso).dia;
  const amanha = new Date(Date.parse(`${hoje}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const quando = dia === hoje ? "hoje" : dia === amanha ? "amanhã" : diaCurto(dia);
  return `${quando} às ${hora}`;
}

/** `20/12 às 14h05`, para fato que já aconteceu. */
export function formatarDataHora(instante: Date, fuso: string): string {
  const { dia, hora } = relogioDeParede(instante, fuso);
  return `${diaCurto(dia)} às ${hora}`;
}
