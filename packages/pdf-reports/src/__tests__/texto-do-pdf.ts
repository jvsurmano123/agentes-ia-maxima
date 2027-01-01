import { PDFArray, PDFDict, type PDFDocument, PDFName, type PDFPage, type PDFRawStream, decodePDFRawStream } from "pdf-lib";

const conteudo = (fluxo: PDFRawStream) => new TextDecoder("latin1").decode(decodePDFRawStream(fluxo).decode());
const unicode = (hex: string) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((u) => Number.parseInt(u, 16)));

function mapasDasFontes(pagina: PDFPage): Map<string, Map<string, string>> {
  const fontes = pagina.node.Resources()?.lookup(PDFName.of("Font"), PDFDict);
  return new Map((fontes?.entries() ?? []).map(([nome, ref]) => {
    const cmap = pagina.doc.context.lookup(ref, PDFDict).lookup(PDFName.of("ToUnicode")) as PDFRawStream;
    const blocos = [...conteudo(cmap).matchAll(/beginbfchar([\s\S]*?)endbfchar/g)].map(([, bloco]) => bloco).join("\n");
    return [nome.decodeText(), new Map([...blocos.matchAll(/<(\w+)>\s*<(\w+)>/g)].map(([, de = "", para = ""]) => [de.toUpperCase(), unicode(para)]))];
  }));
}

/** Texto de cada página como um leitor de PDF o copia: pelos glifos e pela tabela de cada fonte. */
export function textosDasPaginas(documento: PDFDocument): string[] {
  return documento.getPages().map((pagina) => {
    const mapas = mapasDasFontes(pagina);
    const itens = pagina.node.Contents();
    const fluxos = (itens instanceof PDFArray ? itens.asArray() : [itens]).map((item) => pagina.doc.context.lookup(item) as PDFRawStream);
    let mapa: Map<string, string> | undefined;
    const linhas: string[] = [];
    for (const [, fonte, hex] of fluxos.map(conteudo).join("\n").matchAll(/\/(\S+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]*)>\s*Tj/g)) {
      if (fonte) mapa = mapas.get(fonte);
      else linhas.push((hex?.toUpperCase().match(/.{4}/g) ?? []).map((glifo) => mapa?.get(glifo) ?? "\ufffd").join(""));
    }
    return linhas.join(" ").replace(/\s+/g, " ");
  });
}
