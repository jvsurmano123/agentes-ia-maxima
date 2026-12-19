/**
 * Formatação e divisão inteligente de mensagens Markdown para o dialeto nativo do WhatsApp.
 *
 * WhatsApp suporta: `*negrito*`, `_itálico_`, `~tachado~`, `` `código` `` e blocos ```` ``` ````.
 * Não suporta títulos `#`, links `[texto](url)` nem tabelas Markdown.
 */

const DEFAULT_MAX_WHATSAPP_CHARS = 3_500;

/**
 * Converte Markdown padrão (gerado pelos LLMs/agentes) em texto nativo legível no WhatsApp,
 * preservando blocos de código e evitando artefatos como `**` ou `###`.
 */
export function formatMarkdownForWhatsApp(markdown: string): string {
  if (!markdown) return "";
  // Preserva blocos de código cercados por ``` para não alterar seu conteúdo.
  const codeBlocks: string[] = [];
  let text = markdown.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codeBlocks.push(block) - 1;
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // Converte tabelas Markdown simples em linhas legíveis com separador `·`.
  text = convertMarkdownTables(text);

  // Links [texto](url) -> texto (url) (ou só url se forem iguais).
  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label: string, url: string) =>
    label.trim() === url.trim() ? url : `${label.trim()} (${url})`,
  );

  // Imagens ![alt](url) -> alt (url)
  text = text.replace(/!\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, alt: string, url: string) =>
    alt.trim() ? `${alt.trim()} (${url})` : url,
  );

  // Títulos `# Título` -> `*Título*`
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*$/gm, (_, heading: string) => {
    const clean = heading.replace(/\*\*/g, "").trim();
    return `*${clean}*`;
  });

  // Negrito `**texto**` ou `__texto__` -> `*texto*`
  text = text.replace(/\*\*([^\n*]+?)\*\*/g, "*$1*");
  text = text.replace(/__([^\n_]+?)__/g, "*$1*");

  // Tachado `~~texto~~` -> `~texto~`
  text = text.replace(/~~([^\n~]+?)~~/g, "~$1~");

  // Linhas horizontais (`---`, `***`) -> separador limpo
  text = text.replace(/^[ \t]*([-*_]){3,}[ \t]*$/gm, "──────────");

  // Listas `- item` ou `* item` -> `• item`
  text = text.replace(/^([ \t]*)[-*][ \t]+/gm, "$1• ");

  // Normaliza excesso de quebras de linha.
  text = text.replace(/\n{3,}/g, "\n\n").trim();

  // Restaura blocos de código.
  text = text.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_, idx: string) => codeBlocks[Number(idx)] ?? "");
  return text;
}

function convertMarkdownTables(input: string): string {
  const lines = input.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const next = lines[i + 1] ?? "";
    if (line.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(next)) {
      const headers = parseTableRow(line);
      i += 2;
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim().length > 0) {
        const cells = parseTableRow(lines[i] ?? "");
        const pairs = cells
          .map((cell, idx) => {
            const header = headers[idx];
            if (!cell) return null;
            return header ? `*${header}:* ${cell}` : cell;
          })
          .filter((v): v is string => v !== null);
        if (pairs.length > 0) out.push(`• ${pairs.join(" · ")}`);
        i += 1;
      }
      continue;
    }
    out.push(line);
    i += 1;
  }
  return out.join("\n");
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * Divide uma mensagem longa em bolhas compatíveis com o limite do WhatsApp,
 * preferindo quebras em parágrafos (`\n\n`), linhas (`\n`) e frases antes de cortar.
 */
export function splitWhatsAppMessage(
  text: string,
  maxChars: number = DEFAULT_MAX_WHATSAPP_CHARS,
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const limit = Math.max(200, maxChars);
  if (trimmed.length <= limit) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > limit) {
    const slice = remaining.slice(0, limit);
    let cut = findSplitPoint(slice, "\n\n", Math.floor(limit * 0.4));
    if (cut === -1) cut = findSplitPoint(slice, "\n", Math.floor(limit * 0.4));
    if (cut === -1) cut = findSplitPoint(slice, ". ", Math.floor(limit * 0.5));
    if (cut === -1) cut = findSplitPoint(slice, " ", Math.floor(limit * 0.5));
    if (cut === -1) cut = limit;

    const piece = remaining.slice(0, cut).trim();
    if (piece.length > 0) chunks.push(piece);
    remaining = remaining.slice(cut).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

function findSplitPoint(slice: string, delimiter: string, minIndex: number): number {
  const idx = slice.lastIndexOf(delimiter);
  if (idx < minIndex) return -1;
  return delimiter === ". " ? idx + 1 : idx;
}
