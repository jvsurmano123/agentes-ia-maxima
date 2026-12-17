/**
 * Parser XML mínimo, tolerante e sem resolução de entidades externas (imune a XXE).
 * Suficiente para documentos fiscais (NF-e) e OFX 2.x. Prefixos de namespace são removidos.
 */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITY_MAP: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITY_MAP[entity] ?? match;
  });
}

function localName(name: string): string {
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

export class XmlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlParseError";
  }
}

export function parseXml(input: string): XmlNode {
  const xml = input.replace(/^\uFEFF/, "");
  const root: XmlNode = { name: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    const current = stack[stack.length - 1]!;
    if (lt < 0) {
      current.text += decodeXmlEntities(xml.slice(i));
      break;
    }
    if (lt > i) current.text += decodeXmlEntities(xml.slice(i, lt));

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new XmlParseError("Comentário XML não fechado.");
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new XmlParseError("CDATA não fechado.");
      current.text += xml.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlParseError("Instrução de processamento não fechada.");
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      // DOCTYPE/ENTITY: rejeitado para evitar expansão de entidades.
      throw new XmlParseError("DOCTYPE/ENTITY não é permitido.");
    }

    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) throw new XmlParseError("Tag XML não fechada.");
    const raw = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (raw.startsWith("/")) {
      const closing = localName(raw.slice(1).trim());
      // Fecha até encontrar a tag correspondente (tolerante a tags não fechadas).
      for (let s = stack.length - 1; s > 0; s--) {
        if (stack[s]!.name === closing) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1).trim() : raw;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) throw new XmlParseError("Nome de tag inválido.");
    const node: XmlNode = { name: localName(nameMatch[1]!), attrs: {}, children: [], text: "" };
    const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    const attrText = body.slice(nameMatch[1]!.length);
    while ((m = attrRe.exec(attrText))) {
      node.attrs[localName(m[1]!)] = decodeXmlEntities(m[3] ?? m[4] ?? "");
    }
    current.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

/** Primeiro descendente (busca em profundidade) com o nome informado. */
export function findFirst(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.name === name) return child;
    const found = findFirst(child, name);
    if (found) return found;
  }
  return undefined;
}

export function findAll(node: XmlNode | undefined, name: string, acc: XmlNode[] = []): XmlNode[] {
  if (!node) return acc;
  for (const child of node.children) {
    if (child.name === name) acc.push(child);
    findAll(child, name, acc);
  }
  return acc;
}

/** Filho direto com o nome informado. */
export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

/** Texto (trim) do caminho de filhos diretos, ex.: `textAt(emit, "enderEmit", "UF")`. */
export function textAt(node: XmlNode | undefined, ...path: string[]): string | null {
  let current = node;
  for (const segment of path) current = child(current, segment);
  if (!current) return null;
  const value = current.text.trim();
  return value.length > 0 ? value : null;
}
