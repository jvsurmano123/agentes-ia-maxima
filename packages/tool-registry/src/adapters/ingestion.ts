import { createHash } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { z } from "zod";
import { emptyBuildResult, toolError, type AdapterBuildResult, type AnyTool } from "../types.js";
import { XmlParseError, child, findAll, findFirst, parseXml, textAt, type XmlNode } from "./xml-lite.js";

/**
 * Ingestão em tempo real e SEM ESTADO (ADR 0008): extrai dados estruturados de documentos
 * enviados pelo usuário e devolve ao agente. Nada é persistido em banco de negócio — todo
 * output carrega `persistido: false`.
 */

export const INGESTION_TOOL_IDS = {
  XML_NFE: "ingerir_xml_nfe",
  EXTRATO_CSV_OFX: "ingerir_extrato_csv_ofx",
  MIDIA_CAMPO: "preparar_midia_campo",
} as const;
export type IngestionToolId = (typeof INGESTION_TOOL_IDS)[keyof typeof INGESTION_TOOL_IDS];

export const MAX_DOCUMENTO_CHARS = 5_000_000;
export const MAX_TRANSACOES = 20_000;

// ============================================================================ utilidades

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function normalizeHeader(value: string): string {
  return stripAccents(value).toLowerCase().replace(/[^a-z0-9/]+/g, " ").trim();
}

/** Decodifica base64 tentando UTF-8 e caindo para Latin-1 (CSV de bancos em Windows-1252). */
export function decodeBase64Text(base64: string): string {
  const buffer = Buffer.from(base64, "base64");
  const utf8 = buffer.toString("utf8");
  return utf8.includes("\uFFFD") ? buffer.toString("latin1") : utf8;
}

/**
 * Converte valores monetários BR/US: `1.234,56`, `-1.234,56`, `R$ 1.234,56`, `(1.234,56)`,
 * `150,00 D`, `150,00-`, `1234.56`, `1,234.56`.
 */
export function parseValorMonetario(raw: string | null | undefined, separadorDecimal?: "," | "."): number | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  const dc = /\s*([DC])$/i.exec(s);
  if (dc && /\d/.test(s.slice(0, dc.index))) {
    if (dc[1]!.toUpperCase() === "D") negative = !negative;
    s = s.slice(0, dc.index);
  }
  s = s.replace(/R\$/gi, "").replace(/[\s\u00a0]/g, "");
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  let normalized: string;
  const commas = (s.match(/,/g) ?? []).length;
  const dots = (s.match(/\./g) ?? []).length;
  if (separadorDecimal === ",") {
    normalized = s.replace(/\./g, "").replace(",", ".");
  } else if (separadorDecimal === ".") {
    normalized = s.replace(/,/g, "");
  } else if (commas > 0 && dots > 0) {
    normalized = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (commas > 0) {
    normalized = commas > 1 ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (dots > 1) {
    normalized = s.replace(/\./g, "");
  } else {
    normalized = s;
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  return round2(negative ? -value : value);
}

export type FormatoData = "dd/mm/aaaa" | "mm/dd/aaaa" | "aaaa-mm-dd";

function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Converte datas BR/ISO/OFX em `AAAA-MM-DD`. */
export function parseDataFlex(raw: string | null | undefined, formato: FormatoData = "dd/mm/aaaa"): string | null {
  if (!raw) return null;
  const s = raw.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(s);
  if (m) {
    let year = Number(m[3]);
    if (m[3]!.length === 2) year += 2000;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return formato === "mm/dd/aaaa" ? isoDate(year, a, b) : isoDate(year, b, a);
  }
  m = /^(\d{4})(\d{2})(\d{2})/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  return null;
}

// ============================================================================ NF-e

function num(text: string | null): number | null {
  if (text === null) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** Valida o dígito verificador (módulo 11) da chave de acesso de 44 dígitos. */
export function validarChaveNfe(chave: string | null): boolean {
  if (!chave || !/^\d{44}$/.test(chave)) return false;
  let peso = 2;
  let soma = 0;
  for (let i = 42; i >= 0; i--) {
    soma += Number(chave[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  const dv = resto < 2 ? 0 : 11 - resto;
  return dv === Number(chave[43]);
}

function parte(node: XmlNode | undefined, enderTag: string) {
  if (!node) return null;
  return {
    cnpj: textAt(node, "CNPJ"),
    cpf: textAt(node, "CPF"),
    nome: textAt(node, "xNome"),
    nomeFantasia: textAt(node, "xFant"),
    inscricaoEstadual: textAt(node, "IE"),
    municipio: textAt(node, enderTag, "xMun"),
    uf: textAt(node, enderTag, "UF"),
  };
}

export interface NfeItem {
  numeroItem: number | null;
  codigo: string | null;
  descricao: string | null;
  ncm: string | null;
  cfop: string | null;
  unidade: string | null;
  quantidade: number | null;
  valorUnitario: number | null;
  valorTotal: number | null;
  valorDesconto: number | null;
}

export interface NfeExtraida {
  tipoDocumento: "NF-e" | "NFC-e" | "desconhecido";
  modelo: string | null;
  chaveAcesso: string | null;
  chaveValida: boolean;
  numero: string | null;
  serie: string | null;
  dataEmissao: string | null;
  dataEmissaoISO: string | null;
  naturezaOperacao: string | null;
  tipoOperacao: "entrada" | "saida" | null;
  emitente: ReturnType<typeof parte>;
  destinatario: ReturnType<typeof parte>;
  itens: NfeItem[];
  totais: {
    valorProdutos: number | null;
    valorFrete: number | null;
    valorDesconto: number | null;
    valorIcms: number | null;
    valorIpi: number | null;
    valorTotal: number | null;
  };
  valorTotal: number | null;
  duplicatas: Array<{ numero: string | null; vencimento: string | null; valor: number | null }>;
  protocolo: { numero: string | null; status: string | null; motivo: string | null; dataRecebimento: string | null } | null;
  inconsistencias: string[];
  persistido: false;
}

/** Extrai os campos fiscais de um XML de NF-e (com ou sem `nfeProc`). Lança em XML inválido. */
export function parseNfeXml(xml: string): NfeExtraida {
  const doc = parseXml(xml);
  const infNFe = findFirst(doc, "infNFe");
  if (!infNFe) throw new XmlParseError("XML não contém o grupo infNFe de uma NF-e.");

  const ide = child(infNFe, "ide");
  const emit = child(infNFe, "emit");
  const dest = child(infNFe, "dest");
  const icmsTot = child(child(infNFe, "total"), "ICMSTot");
  const infProt = findFirst(doc, "infProt");
  const inconsistencias: string[] = [];

  const idAttr = infNFe.attrs.Id ?? infNFe.attrs.id ?? null;
  const chaveAcesso = (idAttr ? idAttr.replace(/^NFe/i, "") : null) ?? textAt(infProt, "chNFe");
  const chaveValida = validarChaveNfe(chaveAcesso);
  if (!chaveAcesso) inconsistencias.push("Chave de acesso ausente.");
  else if (!chaveValida) inconsistencias.push("Chave de acesso com dígito verificador inválido.");

  const modelo = textAt(ide, "mod");
  const dataEmissao = textAt(ide, "dhEmi") ?? textAt(ide, "dEmi");
  const tpNF = textAt(ide, "tpNF");

  const itens: NfeItem[] = findAll(infNFe, "det").map((det) => {
    const prod = child(det, "prod");
    const nItem = det.attrs.nItem;
    return {
      numeroItem: nItem !== undefined ? Number(nItem) : null,
      codigo: textAt(prod, "cProd"),
      descricao: textAt(prod, "xProd"),
      ncm: textAt(prod, "NCM"),
      cfop: textAt(prod, "CFOP"),
      unidade: textAt(prod, "uCom"),
      quantidade: num(textAt(prod, "qCom")),
      valorUnitario: num(textAt(prod, "vUnCom")),
      valorTotal: num(textAt(prod, "vProd")),
      valorDesconto: num(textAt(prod, "vDesc")),
    };
  });

  const totais = {
    valorProdutos: num(textAt(icmsTot, "vProd")),
    valorFrete: num(textAt(icmsTot, "vFrete")),
    valorDesconto: num(textAt(icmsTot, "vDesc")),
    valorIcms: num(textAt(icmsTot, "vICMS")),
    valorIpi: num(textAt(icmsTot, "vIPI")),
    valorTotal: num(textAt(icmsTot, "vNF")),
  };

  if (itens.length === 0) inconsistencias.push("Nenhum item (det) encontrado.");
  if (totais.valorTotal === null) inconsistencias.push("Valor total da nota (vNF) ausente.");
  const somaItens = round2(itens.reduce((acc, it) => acc + (it.valorTotal ?? 0), 0));
  if (totais.valorProdutos !== null && itens.length > 0 && Math.abs(somaItens - totais.valorProdutos) > 0.01) {
    inconsistencias.push(
      `Soma dos itens (${somaItens.toFixed(2)}) diverge do total de produtos (${totais.valorProdutos.toFixed(2)}).`,
    );
  }
  if (!emit) inconsistencias.push("Emitente ausente.");

  const duplicatas = findAll(child(infNFe, "cobr"), "dup").map((dup) => ({
    numero: textAt(dup, "nDup"),
    vencimento: parseDataFlex(textAt(dup, "dVenc")),
    valor: num(textAt(dup, "vDup")),
  }));

  return {
    tipoDocumento: modelo === "55" ? "NF-e" : modelo === "65" ? "NFC-e" : "desconhecido",
    modelo,
    chaveAcesso,
    chaveValida,
    numero: textAt(ide, "nNF"),
    serie: textAt(ide, "serie"),
    dataEmissao,
    dataEmissaoISO: parseDataFlex(dataEmissao),
    naturezaOperacao: textAt(ide, "natOp"),
    tipoOperacao: tpNF === "0" ? "entrada" : tpNF === "1" ? "saida" : null,
    emitente: parte(emit, "enderEmit"),
    destinatario: parte(dest, "enderDest"),
    itens,
    totais,
    valorTotal: totais.valorTotal,
    duplicatas,
    protocolo: infProt
      ? {
          numero: textAt(infProt, "nProt"),
          status: textAt(infProt, "cStat"),
          motivo: textAt(infProt, "xMotivo"),
          dataRecebimento: textAt(infProt, "dhRecbto"),
        }
      : null,
    inconsistencias,
    persistido: false,
  };
}

// ============================================================================ Extratos CSV / OFX

export interface TransacaoNormalizada {
  linhaOrigem: number | null;
  data: string;
  descricao: string;
  valor: number;
  tipo: "credito" | "debito";
  documento: string | null;
  idExterno: string | null;
  saldoApos: number | null;
  tipoOrigem: string | null;
  /** Classificação no Plano de Contas Matricial — preenchida depois (MaxScan), nunca inventada aqui. */
  centroCusto: null;
  contaGerencial: null;
}

export interface ExtratoNormalizado {
  formato: "csv" | "ofx";
  conta: { banco: string | null; agencia: string | null; conta: string | null; tipo: string | null; moeda: string | null } | null;
  saldoFinalInformado: { valor: number | null; data: string | null } | null;
  transacoes: TransacaoNormalizada[];
  resumo: {
    quantidade: number;
    totalCreditos: number;
    totalDebitos: number;
    saldoLiquido: number;
    periodo: { inicio: string | null; fim: string | null };
  };
  avisos: string[];
  persistido: false;
}

export interface ColunasExtrato {
  data?: string;
  descricao?: string;
  valor?: string;
  debito?: string;
  credito?: string;
  documento?: string;
  saldo?: string;
  tipo?: string;
}

export interface ExtratoParseOptions {
  delimitador?: string;
  separadorDecimal?: "," | ".";
  formatoData?: FormatoData;
  colunas?: ColunasExtrato;
}

const SINONIMOS: Record<keyof ColunasExtrato, string[]> = {
  data: ["data", "date", "dt", "data lancamento", "data movimento", "data mov", "data do lancamento", "dt lancamento"],
  descricao: ["descricao", "historico", "memo", "lancamento", "description", "detalhe", "detalhes", "descricao do lancamento"],
  valor: ["valor", "value", "amount", "valor r", "valor rs", "valor do lancamento", "montante"],
  debito: ["debito", "saida", "saidas", "debitos", "valor debito"],
  credito: ["credito", "entrada", "entradas", "creditos", "valor credito"],
  documento: ["documento", "doc", "n documento", "no documento", "numero documento", "num doc", "id", "identificador"],
  saldo: ["saldo", "balance", "saldo r", "saldo apos"],
  tipo: ["tipo", "d/c", "dc", "natureza", "c/d"],
};

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

function detectDelimiter(lines: string[]): string {
  const candidates = [";", "\t", ",", "|"];
  let best = ";";
  let bestScore = 0;
  for (const d of candidates) {
    const score = lines.slice(0, 10).reduce((acc, l) => acc + splitCsvLine(l, d).length - 1, 0);
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

function matchColumn(headers: string[], key: keyof ColunasExtrato, explicit?: string): number {
  if (explicit) {
    const target = normalizeHeader(explicit);
    return headers.findIndex((h) => h === target);
  }
  const synonyms = SINONIMOS[key];
  let idx = headers.findIndex((h) => synonyms.includes(h));
  if (idx < 0) idx = headers.findIndex((h) => synonyms.some((s) => h.startsWith(`${s} `)));
  return idx;
}

function summarize(transacoes: TransacaoNormalizada[]): ExtratoNormalizado["resumo"] {
  let totalCreditos = 0;
  let totalDebitos = 0;
  let inicio: string | null = null;
  let fim: string | null = null;
  for (const t of transacoes) {
    if (t.valor >= 0) totalCreditos += t.valor;
    else totalDebitos += t.valor;
    if (!inicio || t.data < inicio) inicio = t.data;
    if (!fim || t.data > fim) fim = t.data;
  }
  return {
    quantidade: transacoes.length,
    totalCreditos: round2(totalCreditos),
    totalDebitos: round2(totalDebitos),
    saldoLiquido: round2(totalCreditos + totalDebitos),
    periodo: { inicio, fim },
  };
}

function transacao(partial: Omit<TransacaoNormalizada, "tipo" | "centroCusto" | "contaGerencial">): TransacaoNormalizada {
  return { ...partial, tipo: partial.valor < 0 ? "debito" : "credito", centroCusto: null, contaGerencial: null };
}

/** Converte um extrato CSV (layouts de bancos brasileiros) em transações normalizadas. */
export function parseExtratoCsv(content: string, options: ExtratoParseOptions = {}): ExtratoNormalizado {
  const avisos: string[] = [];
  const lines = content.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) throw new Error("Arquivo CSV vazio.");
  const delimiter = options.delimitador ?? detectDelimiter(nonEmpty);
  const formatoData = options.formatoData ?? "dd/mm/aaaa";

  // Localiza a linha de cabeçalho (bancos costumam incluir linhas de título antes).
  let headerLine = -1;
  let cols: Record<keyof ColunasExtrato, number> | null = null;
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const headers = splitCsvLine(line, delimiter).map(normalizeHeader);
    const found = {} as Record<keyof ColunasExtrato, number>;
    for (const key of Object.keys(SINONIMOS) as Array<keyof ColunasExtrato>) {
      found[key] = matchColumn(headers, key, options.colunas?.[key]);
    }
    if (found.data >= 0 && (found.valor >= 0 || found.debito >= 0 || found.credito >= 0)) {
      headerLine = i;
      cols = found;
      break;
    }
  }
  if (!cols || headerLine < 0) {
    throw new Error(
      "Não foi possível identificar as colunas de data e valor do CSV. Informe o mapeamento em `colunas`.",
    );
  }

  const transacoes: TransacaoNormalizada[] = [];
  let ignoradas = 0;
  let saldos = 0;
  const cell = (row: string[], idx: number) => (idx >= 0 ? (row[idx] ?? "").trim() : "");

  for (let i = headerLine + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const row = splitCsvLine(line, delimiter);
    const data = parseDataFlex(cell(row, cols.data), formatoData);
    const descricao = cell(row, cols.descricao);
    if (!data) {
      ignoradas++;
      continue;
    }
    if (/^\s*s\s*a\s*l\s*d\s*o\b/i.test(stripAccents(descricao))) {
      saldos++;
      continue;
    }
    let valor: number | null = null;
    if (cols.valor >= 0) {
      valor = parseValorMonetario(cell(row, cols.valor), options.separadorDecimal);
    } else {
      const deb = parseValorMonetario(cell(row, cols.debito), options.separadorDecimal);
      const cred = parseValorMonetario(cell(row, cols.credito), options.separadorDecimal);
      if (deb !== null || cred !== null) valor = round2((cred ?? 0) - Math.abs(deb ?? 0));
    }
    if (valor === null) {
      ignoradas++;
      continue;
    }
    if (cols.tipo >= 0) {
      const tipo = stripAccents(cell(row, cols.tipo)).toUpperCase();
      if (tipo.startsWith("D")) valor = -Math.abs(valor);
      else if (tipo.startsWith("C")) valor = Math.abs(valor);
    }
    if (transacoes.length >= MAX_TRANSACOES) {
      avisos.push(`Limite de ${MAX_TRANSACOES} transações atingido; o restante foi ignorado.`);
      break;
    }
    transacoes.push(
      transacao({
        linhaOrigem: i + 1,
        data,
        descricao,
        valor,
        documento: cell(row, cols.documento) || null,
        idExterno: null,
        saldoApos: cols.saldo >= 0 ? parseValorMonetario(cell(row, cols.saldo), options.separadorDecimal) : null,
        tipoOrigem: cols.tipo >= 0 ? cell(row, cols.tipo) || null : null,
      }),
    );
  }
  if (ignoradas > 0) avisos.push(`${ignoradas} linha(s) sem data ou valor válidos foram ignoradas.`);
  if (saldos > 0) avisos.push(`${saldos} linha(s) de saldo (não são transações) foram ignoradas.`);

  return {
    formato: "csv",
    conta: null,
    saldoFinalInformado: null,
    transacoes,
    resumo: summarize(transacoes),
    avisos,
    persistido: false,
  };
}

function ofxTag(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>\\s*([^<\\r\\n]*)`, "i").exec(block);
  const value = m?.[1]?.trim();
  return value ? value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : null;
}

/** Converte um extrato OFX (SGML 1.x ou XML 2.x) em transações normalizadas. */
export function parseExtratoOfx(content: string, options: ExtratoParseOptions = {}): ExtratoNormalizado {
  if (!/<OFX>/i.test(content)) throw new Error("Conteúdo não parece ser um arquivo OFX (tag <OFX> ausente).");
  const avisos: string[] = [];
  const transacoes: TransacaoNormalizada[] = [];
  const seen = new Set<string>();
  let duplicadas = 0;
  let invalidas = 0;

  const chunks = content.split(/<STMTTRN>/i).slice(1);
  for (const rawChunk of chunks) {
    const block = rawChunk.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0] ?? rawChunk;
    const data = parseDataFlex(ofxTag(block, "DTPOSTED"));
    const valor = parseValorMonetario(ofxTag(block, "TRNAMT"), options.separadorDecimal);
    if (!data || valor === null) {
      invalidas++;
      continue;
    }
    const fitid = ofxTag(block, "FITID");
    if (fitid) {
      if (seen.has(fitid)) {
        duplicadas++;
        continue;
      }
      seen.add(fitid);
    }
    if (transacoes.length >= MAX_TRANSACOES) {
      avisos.push(`Limite de ${MAX_TRANSACOES} transações atingido; o restante foi ignorado.`);
      break;
    }
    const memo = ofxTag(block, "MEMO");
    const name = ofxTag(block, "NAME");
    transacoes.push(
      transacao({
        linhaOrigem: null,
        data,
        descricao: [name, memo].filter(Boolean).join(" - ") || "(sem descrição)",
        valor,
        documento: ofxTag(block, "CHECKNUM") ?? ofxTag(block, "REFNUM"),
        idExterno: fitid,
        saldoApos: null,
        tipoOrigem: ofxTag(block, "TRNTYPE"),
      }),
    );
  }
  if (duplicadas > 0) avisos.push(`${duplicadas} transação(ões) com FITID duplicado foram descartadas.`);
  if (invalidas > 0) avisos.push(`${invalidas} transação(ões) sem data ou valor válidos foram ignoradas.`);

  const ledger = /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|$)/i.exec(content)?.[1] ?? null;
  return {
    formato: "ofx",
    conta: {
      banco: ofxTag(content, "BANKID"),
      agencia: ofxTag(content, "BRANCHID"),
      conta: ofxTag(content, "ACCTID"),
      tipo: ofxTag(content, "ACCTTYPE"),
      moeda: ofxTag(content, "CURDEF"),
    },
    saldoFinalInformado: ledger
      ? { valor: parseValorMonetario(ofxTag(ledger, "BALAMT"), options.separadorDecimal), data: parseDataFlex(ofxTag(ledger, "DTASOF")) }
      : null,
    transacoes,
    resumo: summarize(transacoes),
    avisos,
    persistido: false,
  };
}

export function parseExtrato(
  content: string,
  formato: "auto" | "csv" | "ofx" = "auto",
  options: ExtratoParseOptions = {},
): ExtratoNormalizado {
  const isOfx = formato === "ofx" || (formato === "auto" && (/OFXHEADER/i.test(content) || /<OFX>/i.test(content)));
  return isOfx ? parseExtratoOfx(content, options) : parseExtratoCsv(content, options);
}

// ============================================================================ Mídia de campo

export const MIDIA_LIMITES = {
  audioMaxBytes: 25 * 1024 * 1024,
  imagemMaxBytes: 20 * 1024 * 1024,
  audioMaxSegundos: 15 * 60,
} as const;

const MIME_ALIASES: Record<string, string> = {
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
};

const MIME_PERMITIDOS: Record<string, { kind: "audio" | "image"; extensao: string }> = {
  "audio/ogg": { kind: "audio", extensao: "ogg" },
  "audio/opus": { kind: "audio", extensao: "opus" },
  "audio/mpeg": { kind: "audio", extensao: "mp3" },
  "audio/mp4": { kind: "audio", extensao: "m4a" },
  "audio/aac": { kind: "audio", extensao: "aac" },
  "audio/wav": { kind: "audio", extensao: "wav" },
  "audio/webm": { kind: "audio", extensao: "webm" },
  "audio/amr": { kind: "audio", extensao: "amr" },
  "audio/flac": { kind: "audio", extensao: "flac" },
  "image/jpeg": { kind: "image", extensao: "jpg" },
  "image/png": { kind: "image", extensao: "png" },
  "image/webp": { kind: "image", extensao: "webp" },
  "image/heic": { kind: "image", extensao: "heic" },
  "image/heif": { kind: "image", extensao: "heif" },
};

/** Detecta o MIME real pelos "magic bytes". */
export function detectarMimePorAssinatura(bytes: Uint8Array): string | null {
  const b = bytes;
  const ascii = (start: number, end: number) => String.fromCharCode(...b.subarray(start, end));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "audio/wav";
  if (b.length >= 4 && ascii(0, 4) === "OggS") return "audio/ogg";
  if (b.length >= 6 && ascii(0, 6) === "#!AMR\n") return "audio/amr";
  if (b.length >= 4 && ascii(0, 4) === "fLaC") return "audio/flac";
  if (b.length >= 3 && ascii(0, 3) === "ID3") return "audio/mpeg";
  if (b.length >= 2 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) return "audio/mpeg";
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  if (b.length >= 12 && ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (/^hei[cx]|^mif1|^heim|^heis/.test(brand)) return "image/heic";
    return "audio/mp4";
  }
  return null;
}

export const MidiaCampoItemSchema = z
  .object({
    kind: z.enum(["audio", "image", "document"]),
    mimeType: z.string().min(3),
    url: z.string().url().optional(),
    base64: z.string().min(4).optional(),
    filename: z.string().optional(),
    tamanhoBytes: z.number().int().nonnegative().optional(),
    duracaoSegundos: z.number().nonnegative().optional(),
    capturadoEm: z.string().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
    caption: z.string().optional(),
    unidadeId: z.string().optional(),
  })
  .describe("Mídia recebida do campo (WhatsApp/app).");
export type MidiaCampoItem = z.infer<typeof MidiaCampoItemSchema>;

export interface MidiaPreparada {
  indice: number;
  valido: boolean;
  kind: "audio" | "image" | "document";
  mimeType: string;
  mimeDetectado: string | null;
  codec: string | null;
  extensao: string | null;
  tamanhoBytes: number | null;
  sha256: string | null;
  origem: "url" | "base64" | null;
  url: string | null;
  pipelineDestino: "transcricao" | "visao" | null;
  metadados: {
    filename: string | null;
    capturadoEm: string | null;
    duracaoSegundos: number | null;
    geolocalizacao: { latitude: number; longitude: number } | null;
    caption: string | null;
    unidadeId: string | null;
  };
  erros: string[];
  avisos: string[];
}

export interface MidiaCampoResultado {
  status: "PRONTO" | "PARCIAL" | "REJEITADO";
  itens: MidiaPreparada[];
  persistido: false;
  conteudoRetido: false;
}

/** Valida e normaliza metadados de mídia de campo para transcrição/visão. Não armazena nada. */
export function prepararMidiaCampo(midias: MidiaCampoItem[]): MidiaCampoResultado {
  const itens = midias.map((m, indice): MidiaPreparada => {
    const erros: string[] = [];
    const avisos: string[] = [];
    const [baseMime, ...params] = m.mimeType.toLowerCase().split(";").map((p) => p.trim());
    const mimeType = MIME_ALIASES[baseMime!] ?? baseMime!;
    const codecParam = params.find((p) => p.startsWith("codecs="));
    let codec = codecParam ? codecParam.slice(7).replace(/"/g, "") : null;
    const permitido = MIME_PERMITIDOS[mimeType];

    if (m.kind === "document") {
      erros.push("Documentos não são mídia de campo: use ingerir_xml_nfe ou ingerir_extrato_csv_ofx.");
    } else if (!permitido) {
      erros.push(`Formato ${mimeType} não suportado para ${m.kind === "audio" ? "transcrição" : "visão"}.`);
    } else if (permitido.kind !== m.kind) {
      erros.push(`MIME ${mimeType} não corresponde ao tipo declarado (${m.kind}).`);
    }

    let origem: MidiaPreparada["origem"] = null;
    let tamanhoBytes: number | null = m.tamanhoBytes ?? null;
    let sha256: string | null = null;
    let mimeDetectado: string | null = null;
    let url: string | null = null;

    if (m.base64 && m.url) avisos.push("URL e base64 informados; o conteúdo base64 foi priorizado.");
    if (m.base64) {
      origem = "base64";
      const clean = m.base64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
        erros.push("Conteúdo base64 inválido.");
      } else {
        const buffer = Buffer.from(clean, "base64");
        tamanhoBytes = buffer.length;
        sha256 = createHash("sha256").update(buffer).digest("hex");
        mimeDetectado = detectarMimePorAssinatura(buffer.subarray(0, 32));
        if (mimeDetectado && mimeDetectado !== mimeType && !(mimeDetectado === "audio/ogg" && mimeType === "audio/opus")) {
          const detectado = MIME_PERMITIDOS[mimeDetectado];
          if (detectado && detectado.kind === m.kind) {
            avisos.push(`MIME declarado ${mimeType} difere do conteúdo (${mimeDetectado}); usando o detectado.`);
          } else {
            erros.push(`Conteúdo real (${mimeDetectado}) não corresponde ao MIME declarado (${mimeType}).`);
          }
        }
      }
    } else if (m.url) {
      origem = "url";
      try {
        const parsed = new URL(m.url);
        if (parsed.protocol !== "https:") erros.push("A URL da mídia deve usar HTTPS.");
        else url = parsed.toString();
      } catch {
        erros.push("URL da mídia inválida.");
      }
    } else {
      erros.push("Informe a mídia por URL (HTTPS) ou base64.");
    }

    const efetivo = mimeDetectado && MIME_PERMITIDOS[mimeDetectado]?.kind === m.kind ? mimeDetectado : mimeType;
    const info = MIME_PERMITIDOS[efetivo];
    if (efetivo === "audio/ogg" && !codec) codec = "opus";

    if (tamanhoBytes !== null) {
      const limite = m.kind === "audio" ? MIDIA_LIMITES.audioMaxBytes : MIDIA_LIMITES.imagemMaxBytes;
      if (tamanhoBytes === 0) erros.push("Arquivo vazio.");
      else if (tamanhoBytes > limite) erros.push(`Arquivo excede o limite de ${Math.round(limite / 1024 / 1024)} MB.`);
    } else if (origem === "url") {
      avisos.push("Tamanho desconhecido; será validado no download.");
    }
    if (m.kind === "audio" && m.duracaoSegundos !== undefined && m.duracaoSegundos > MIDIA_LIMITES.audioMaxSegundos) {
      erros.push(`Áudio excede ${MIDIA_LIMITES.audioMaxSegundos / 60} minutos.`);
    }

    let geolocalizacao: MidiaPreparada["metadados"]["geolocalizacao"] = null;
    if (m.latitude !== undefined || m.longitude !== undefined) {
      if (
        m.latitude !== undefined &&
        m.longitude !== undefined &&
        Math.abs(m.latitude) <= 90 &&
        Math.abs(m.longitude) <= 180
      ) {
        geolocalizacao = { latitude: m.latitude, longitude: m.longitude };
      } else {
        avisos.push("Geolocalização inválida ou incompleta foi descartada.");
      }
    }

    let capturadoEm: string | null = null;
    if (m.capturadoEm) {
      const dt = new Date(m.capturadoEm);
      if (Number.isNaN(dt.getTime())) avisos.push("Data de captura inválida foi descartada.");
      else capturadoEm = dt.toISOString();
    }

    return {
      indice,
      valido: erros.length === 0,
      kind: m.kind,
      mimeType: efetivo,
      mimeDetectado,
      codec,
      extensao: info?.extensao ?? null,
      tamanhoBytes,
      sha256,
      origem,
      url,
      pipelineDestino: erros.length > 0 ? null : m.kind === "audio" ? "transcricao" : "visao",
      metadados: {
        filename: m.filename ?? null,
        capturadoEm,
        duracaoSegundos: m.duracaoSegundos ?? null,
        geolocalizacao,
        caption: m.caption ?? null,
        unidadeId: m.unidadeId ?? null,
      },
      erros,
      avisos,
    };
  });
  const validos = itens.filter((i) => i.valido).length;
  return {
    status: validos === itens.length ? "PRONTO" : validos === 0 ? "REJEITADO" : "PARCIAL",
    itens,
    persistido: false,
    conteudoRetido: false,
  };
}

// ============================================================================ Tools Mastra

export function createIngerirXmlNfeTool(): AnyTool {
  return createTool({
    id: INGESTION_TOOL_IDS.XML_NFE,
    description:
      "Lê o XML de uma NF-e enviada pelo usuário e extrai emitente, destinatário, número, série, data, " +
      "itens, totais, duplicatas e protocolo, apontando inconsistências. Não persiste nada.",
    inputSchema: z
      .object({
        xml: z.string().min(10).max(MAX_DOCUMENTO_CHARS).optional(),
        xmlBase64: z.string().min(10).optional(),
      })
      .refine((v) => !!v.xml !== !!v.xmlBase64, { message: "Informe exatamente um entre xml e xmlBase64." }),
    execute: async (input) => {
      const xml = input.xml ?? decodeBase64Text(input.xmlBase64!);
      if (xml.length > MAX_DOCUMENTO_CHARS) return toolError("DOCUMENTO_GRANDE_DEMAIS", "XML excede o limite de 5 MB.");
      try {
        return parseNfeXml(xml);
      } catch (error) {
        return toolError("XML_INVALIDO", (error as Error).message);
      }
    },
  }) as AnyTool;
}

export function createIngerirExtratoTool(): AnyTool {
  return createTool({
    id: INGESTION_TOOL_IDS.EXTRATO_CSV_OFX,
    description:
      "Converte um extrato bancário CSV ou OFX enviado pelo usuário em transações normalizadas " +
      "(data, descrição, valor com sinal, tipo) e resumo do período, prontas para classificação no " +
      "Plano de Contas Matricial (MaxScan). Processamento em memória; nada é persistido.",
    inputSchema: z.object({
      conteudo: z.string().min(1).max(MAX_DOCUMENTO_CHARS * 2),
      base64: z.boolean().default(false),
      formato: z.enum(["auto", "csv", "ofx"]).default("auto"),
      delimitador: z.string().length(1).optional(),
      separadorDecimal: z.enum([",", "."]).optional(),
      formatoData: z.enum(["dd/mm/aaaa", "mm/dd/aaaa", "aaaa-mm-dd"]).optional(),
      colunas: z
        .object({
          data: z.string().optional(),
          descricao: z.string().optional(),
          valor: z.string().optional(),
          debito: z.string().optional(),
          credito: z.string().optional(),
          documento: z.string().optional(),
          saldo: z.string().optional(),
          tipo: z.string().optional(),
        })
        .optional(),
    }),
    execute: async (input) => {
      const content = input.base64 ? decodeBase64Text(input.conteudo) : input.conteudo;
      if (content.length > MAX_DOCUMENTO_CHARS) {
        return toolError("DOCUMENTO_GRANDE_DEMAIS", "Extrato excede o limite de 5 MB.");
      }
      try {
        return parseExtrato(content, input.formato, {
          ...(input.delimitador ? { delimitador: input.delimitador } : {}),
          ...(input.separadorDecimal ? { separadorDecimal: input.separadorDecimal } : {}),
          ...(input.formatoData ? { formatoData: input.formatoData } : {}),
          ...(input.colunas ? { colunas: input.colunas } : {}),
        });
      } catch (error) {
        return toolError("EXTRATO_INVALIDO", (error as Error).message);
      }
    },
  }) as AnyTool;
}

export function createPrepararMidiaCampoTool(): AnyTool {
  return createTool({
    id: INGESTION_TOOL_IDS.MIDIA_CAMPO,
    description:
      "Valida e normaliza metadados de áudios e fotos de campo (formato, tamanho, duração, geolocalização, " +
      "hash) e indica o pipeline de transcrição ou visão. Não armazena a mídia nem estado de negócio.",
    inputSchema: z.object({ midias: z.array(MidiaCampoItemSchema).min(1).max(20) }),
    execute: async (input) => prepararMidiaCampo(input.midias),
  }) as AnyTool;
}

const FACTORIES: Record<IngestionToolId, () => AnyTool> = {
  [INGESTION_TOOL_IDS.XML_NFE]: createIngerirXmlNfeTool,
  [INGESTION_TOOL_IDS.EXTRATO_CSV_OFX]: createIngerirExtratoTool,
  [INGESTION_TOOL_IDS.MIDIA_CAMPO]: createPrepararMidiaCampoTool,
};

const IngestionGrantConfigSchema = z.object({
  tools: z.array(z.enum([INGESTION_TOOL_IDS.XML_NFE, INGESTION_TOOL_IDS.EXTRATO_CSV_OFX, INGESTION_TOOL_IDS.MIDIA_CAMPO])).optional(),
});

/**
 * Cria as tools de ingestão de uma Concessão `ingestion_pipeline`. `config.tools` restringe
 * quais pipelines a Organização/Agente recebe (padrão: todos).
 */
export function createIngestionTools(options: { grant: ConcessaoFerramenta }): AdapterBuildResult {
  const { grant } = options;
  const result = emptyBuildResult();
  if (grant.tipo !== "ingestion_pipeline") {
    result.skipped.push({ grantId: grant.id, toolKey: grant.toolKey, reason: "TIPO_INCOMPATIVEL" });
    return result;
  }
  const parsed = IngestionGrantConfigSchema.safeParse(grant.config ?? {});
  if (!parsed.success) {
    result.skipped.push({
      grantId: grant.id,
      toolKey: grant.toolKey,
      reason: "CONFIG_INVALIDA",
      detalhe: parsed.error.issues.map((i) => i.message).join("; "),
    });
    return result;
  }
  const ids = parsed.data.tools ?? (Object.keys(FACTORIES) as IngestionToolId[]);
  for (const id of ids) {
    const tool = FACTORIES[id]();
    result.tools[id] = tool;
    result.meta[id] = {
      toolId: id,
      grantId: grant.id,
      toolKey: grant.toolKey,
      tipo: grant.tipo,
      modo: grant.modo,
      operacao: "leitura",
      acaoIrreversivel: null,
      capabilities: grant.capabilities ?? [],
      hitlGuarded: false,
    };
  }
  return result;
}
