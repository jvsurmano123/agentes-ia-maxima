/**
 * Vocabulário que o cliente nunca vê: ele só tem a conversa do WhatsApp. Vale para POP,
 * instrução de agente, descrição de ferramenta, resposta fixa e resposta do modelo.
 */
// `\b` do JavaScript não conhece acento: a fronteira de palavra é feita à mão.
const palavra = (alternativas: string) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternativas})(?![\\p{L}\\p{N}_])`, "giu");

const TERMOS: readonly { termo: string; padrao: RegExp }[] = [
  { termo: "tela", padrao: palavra("telas?") },
  { termo: "link", padrao: palavra("links?") },
  { termo: "endereço de página", padrao: /https?:\/\/\S*/giu },
  { termo: "painel", padrao: palavra("painel|pain[eé]is") },
  { termo: "Admin", padrao: palavra("admin") },
  { termo: "portal", padrao: palavra("portal|portais") },
  { termo: "GPS", padrao: palavra("gps|geolocaliza\\p{L}+|(?:as?|com|suas?)\\s+coordenadas?") },
  // Pedir a posição da pessoa. A localização de uma fazenda no cadastro continua permitida.
  {
    termo: "localização da pessoa",
    padrao: palavra(
      "localiza[cç][aã]o\\s+(?:ligada|ativada|do\\s+celular|em\\s+tempo\\s+real)|" +
        "(?:fotos?|mand\\p{L}+|envi\\p{L}+|compartilh\\p{L}+|lig(?:a|ue|ar)|ativ(?:a|e|ar))[^\\p{L}][^.;:\\n]{0,40}localiza[cç][aã]o",
    ),
  },
];

export interface TermoProibido {
  termo: string;
  trecho: string;
}

/** Termos proibidos no texto, com o trecho ao redor. Vazio = pode ir ao cliente. */
export function termosProibidosAoCliente(texto: string): TermoProibido[] {
  const composto = texto.normalize("NFC");
  return TERMOS.flatMap(({ termo, padrao }) =>
    [...composto.matchAll(padrao)].map((m) => ({
      termo,
      trecho: composto.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/\s+/g, " ").trim(),
    })),
  );
}

/** O mesmo para nome de arquivo, em que as palavras vêm coladas (`Max_TelaVermelha_...`). */
export function termosProibidosNoNomeDeArquivo(nome: string): TermoProibido[] {
  return termosProibidosAoCliente(nome.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/[_\-.]+/g, " "));
}
