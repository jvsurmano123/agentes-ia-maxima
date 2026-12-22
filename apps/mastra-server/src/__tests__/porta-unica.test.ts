/**
 * Toda mensagem ativa sai pelo porteiro (SAA-257, item 1). Esta varredura lê o código de produção e quebra
 * quando aparece um envio direto ao canal ou ao provedor fora dos lugares abaixo.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = fileURLToPath(new URL("../../../../", import.meta.url));
const SERVIDOR = "apps/mastra-server/src/";

/** O canal em si: quem implementa o envio. */
const ENCANAMENTO = /^packages\/channel-whatsapp\/src\/(?:adapter|queue|types|drivers\/[\w-]+)\.ts$/;
const DRIVERS = /^packages\/channel-whatsapp\/src\/drivers\//;

interface Excecao {
  arquivo: string;
  /** Início do trecho permitido, até o parêntese que abre. Vale até o parêntese ou o corpo da função fechar. */
  trecho: string;
  /** Quantas vezes o envio aparece ali. Nem mais, nem menos. */
  vezes: number;
}

/** Para sempre: a porta e a resposta imediata a quem acabou de escrever. */
const PERMITIDOS: Excecao[] = [
  { arquivo: "porteiro/entrega.ts", trecho: "export interface DepsDoPorteiro extends", vezes: 1 },
  { arquivo: "porteiro/entrega.ts", trecho: "export async function entregar(", vezes: 1 },
  { arquivo: "runtime.ts", trecho: "async function deliver(", vezes: 2 },
  { arquivo: "runtime.ts", trecho: "async function reagir(", vezes: 2 },
];

/** TEMPORÁRIO: envios de antes da porta. Cada linha sai quando o envio passar por ela. Não acrescente. */
const A_LIGAR_NA_PORTA: Excecao[] = [
  { arquivo: "runtime.ts", trecho: "createFollowUpWorkflow(", vezes: 1 },
  { arquivo: "runtime.ts", trecho: "async function runScheduledJob(", vezes: 1 },
  { arquivo: "app.ts", trecho: "const pedidosDeps =", vezes: 1 },
  { arquivo: "whatsapp/admin.ts", trecho: "async function apresentarNoGrupo(", vezes: 1 },
  { arquivo: "admin/product-routes.ts", trecho: 'admin.post("/organizacoes/:orgId/sessoes-waha/:sessionName/testar-envio"', vezes: 1 },
  { arquivo: "admin/product-routes.ts", trecho: 'admin.post("/organizacoes/:orgId/whatsapp-conversas/:conversaId/responder"', vezes: 1 },
];

// ---------------------------------------------------------------------------
// Leitura do código
// ---------------------------------------------------------------------------
/** Apaga comentários (e, em `estrutura`, também textos e expressões regulares) sem mudar as posições. */
function limpar(codigo: string): { texto: string; estrutura: string } {
  const texto = [...codigo].length === codigo.length ? codigo.split("") : Array.from({ length: codigo.length }, (_, i) => codigo[i]!);
  const estrutura = [...texto];
  const apagar = (de: number, ate: number, tambemDoTexto: boolean) => {
    for (let i = de; i < ate && i < texto.length; i += 1) {
      if (texto[i] === "\n") continue;
      estrutura[i] = " ";
      if (tambemDoTexto) texto[i] = " ";
    }
  };
  /** Lê código até o fim ou até a chave que fecha um `${`. Devolve onde parou. */
  const ler = (inicio: number, dentroDeModelo: boolean): number => {
    let chaves = 0;
    let anterior = "";
    let i = inicio;
    while (i < codigo.length) {
      const c = codigo[i]!;
      const par = codigo.slice(i, i + 2);
      if (par === "//" || par === "/*") {
        const fim = par === "//" ? codigo.indexOf("\n", i) : codigo.indexOf("*/", i + 2) + 2;
        const ate = fim <= 1 ? codigo.length : fim;
        apagar(i, ate, true);
        i = ate;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < codigo.length && codigo[j] !== c && codigo[j] !== "\n") j += codigo[j] === "\\" ? 2 : 1;
        apagar(i, j + 1, false);
        i = j + 1;
      } else if (c === "`") {
        let j = i + 1;
        let de = i;
        while (j < codigo.length && codigo[j] !== "`") {
          if (codigo[j] === "\\") j += 2;
          else if (codigo.startsWith("${", j)) {
            apagar(de, j + 2, false);
            j = ler(j + 2, true);
            de = j;
            j += 1;
          } else j += 1;
        }
        apagar(de, j + 1, false);
        i = j + 1;
      } else if (c === "/" && (/^$|[=(,:;!&|?{}[+>]/.test(anterior) || /\b(?:return|case|typeof)\s*$/.test(codigo.slice(Math.max(0, i - 12), i)))) {
        let j = i + 1;
        let classe = false;
        while (j < codigo.length && codigo[j] !== "\n" && (classe || codigo[j] !== "/")) {
          if (codigo[j] === "[") classe = true;
          if (codigo[j] === "]") classe = false;
          j += codigo[j] === "\\" ? 2 : 1;
        }
        // Sem a barra que fecha na mesma linha, era divisão ou JSX.
        if (codigo[j] === "/") apagar(i, j + 1, false);
        i = codigo[j] === "/" ? j + 1 : i + 1;
      } else {
        if (c === "{") chaves += 1;
        if (c === "}") {
          if (dentroDeModelo && chaves === 0) return i;
          chaves -= 1;
        }
        i += 1;
      }
      if (/\S/.test(c)) anterior = c;
    }
    return i;
  };
  ler(0, false);
  return { texto: texto.join(""), estrutura: estrutura.join("") };
}

/** Posição depois do par que abre em `inicio`. */
function fimDoPar(estrutura: string, inicio: number): number {
  let abertos = 0;
  for (let i = inicio; i < estrutura.length; i += 1) {
    if ("([{".includes(estrutura[i]!)) abertos += 1;
    if (")]}".includes(estrutura[i]!) && (abertos -= 1) === 0) return i + 1;
  }
  throw new Error("Trecho sem fim: o código não fecha os parênteses.");
}

function regiao({ texto, estrutura }: ReturnType<typeof limpar>, trecho: string): [number, number] {
  const inicio = texto.indexOf(trecho);
  if (inicio < 0) throw new Error(`Exceção sem dono: "${trecho}" não existe mais. Tire da lista.`);
  if (texto.includes(trecho, inicio + 1)) throw new Error(`Exceção ambígua: "${trecho}" aparece mais de uma vez.`);
  const corpo = /=$|\bextends$/.test(trecho);
  const abre = corpo ? estrutura.indexOf("{", inicio) : texto.indexOf("(", inicio);
  const fim = fimDoPar(estrutura, abre);
  return [inicio, trecho.includes("function ") ? fimDoPar(estrutura, estrutura.indexOf("{", fim)) : fim];
}

/** Os métodos do canal por qualquer caminho (ponto, colchete, desestruturação ou referência) e os endereços do provedor. */
const ENVIO = /(?<![\w$])(?:sendMessage|sendNow|enqueueOutbound|sendDocument|sendMedia|sendFile|sendImage|sendText|sendReaction)(?![\w$])|\/message\/send|\/api\/send/g;

const linhaDe = (codigo: string, posicao: number) => codigo.slice(0, posicao).split("\n").length;

function enviosDiretos(arquivo: string, codigo: string, excecoes: readonly Excecao[]): string[] {
  const limpo = limpar(codigo);
  const regioes = excecoes.map((e) => ({ e, limites: regiao(limpo, e.trecho), vistos: 0 }));
  const problemas: string[] = [];
  for (const { 0: achado, index } of limpo.texto.matchAll(ENVIO)) {
    const dona = regioes.find(({ limites: [de, ate] }) => index >= de && index < ate);
    if (dona) dona.vistos += 1;
    else problemas.push(`${arquivo}:${linhaDe(codigo, index)} usa ${achado}`);
  }
  for (const { e, vistos } of regioes) {
    if (vistos !== e.vezes) problemas.push(`${arquivo}: "${e.trecho}" tem ${vistos} envio(s), e a lista diz ${e.vezes}`);
  }
  return problemas;
}

function arquivosDeProducao(): string[] {
  const saida: string[] = [];
  const entrar = (pasta: string) => {
    for (const item of readdirSync(pasta, { withFileTypes: true })) {
      if (/^(?:node_modules|dist|\.next|\.vercel|__tests__|e2e|test-results|playwright-report)$/.test(item.name)) continue;
      const caminho = join(pasta, item.name);
      if (item.isDirectory()) entrar(caminho);
      else if (/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(item.name) && !/\.(?:test|spec)\.|\.d\.ts$/.test(item.name)) saida.push(relative(RAIZ, caminho));
    }
  };
  entrar(join(RAIZ, "apps"));
  entrar(join(RAIZ, "packages"));
  return saida;
}

const ARQUIVOS = arquivosDeProducao();
const ler = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");
const TODAS = [...PERMITIDOS, ...A_LIGAR_NA_PORTA];

describe("porta única", () => {
  it("nenhum envio direto fora do canal, da porta e da resposta imediata", () => {
    expect(ARQUIVOS.length).toBeGreaterThan(200);
    const problemas = ARQUIVOS.filter((a) => !ENCANAMENTO.test(a)).flatMap((a) =>
      enviosDiretos(a, ler(a), TODAS.filter((e) => SERVIDOR + e.arquivo === a)),
    );
    expect(problemas, "Mande pelo porteiro (porteiro/porta.ts) em vez de chamar o canal.").toEqual([]);
    expect(TODAS.filter((e) => !ARQUIVOS.includes(SERVIDOR + e.arquivo))).toEqual([]);
  });

  it("endereço de envio do provedor só nos drivers", () => {
    const fora = ARQUIVOS.filter((a) => !DRIVERS.test(a) && /\/message\/send|\/api\/send/.test(limpar(ler(a)).texto));
    expect(fora).toEqual([]);
  });

  it("credencial de operador só nasce nas rotas do Admin", () => {
    const usa = ARQUIVOS.filter((a) => /credencialDoOperador/.test(limpar(ler(a)).texto)).map((a) => a.replace(SERVIDOR, ""));
    expect(usa.filter((a) => a !== "porteiro/credencial.ts" && a !== "app.ts" && !a.startsWith("admin/"))).toEqual([]);
  });

  it.each([
    ["ponto", "await runtime.driver.sendMessage({ text });"],
    ["opcional", "canal?.sendNow?.(m);"],
    ["colchete", 'canal["sendMessage"](m);'],
    ["desestruturação", "const { enqueueOutbound: mandar } = canal;"],
    ["referência", "const mandar = canal.sendNow;"],
    ["reação", "driver.sendReaction(s, ref, emoji);"],
    ["documento", "canal.sendDocument(m);"],
    ["endereço do provedor", "fetch(`${base}/message/sendText/${sessao}`);"],
    ["dentro de modelo", "const x = `${await canal.sendNow(m)}`;"],
    ["depois de expressão regular com aspas", "const r = /['\"`]/g;\ncanal.sendNow(m);"],
    ["depois de texto com barra", 'const u = "https://x"; canal.sendNow(m);'],
  ])("acusa envio por %s", (_nome, codigo) => {
    expect(enviosDiretos("x.ts", codigo, [])).toHaveLength(1);
  });

  it("não acusa comentário, nome parecido nem o trecho liberado", () => {
    expect(enviosDiretos("x.ts", "// canal.sendNow(m)\n/* sendMessage */ resendMessage(); sendMessageDraft();", [])).toEqual([]);
    const codigo = "async function deliver(m: M): Promise<void> { await canal.sendNow(m); }\nawait canal.sendNow(outra);";
    const excecao = { arquivo: "x.ts", trecho: "async function deliver(", vezes: 1 };
    expect(enviosDiretos("x.ts", codigo, [excecao])).toEqual(["x.ts:2 usa sendNow"]);
  });

  it("exceção vencida ou com envio a mais quebra", () => {
    const excecao = { arquivo: "x.ts", trecho: "function deliver(", vezes: 1 };
    expect(enviosDiretos("x.ts", "function deliver(m) { return porteiro.enviar(m); }", [excecao])).toHaveLength(1);
    expect(enviosDiretos("x.ts", "function deliver(m) { canal.sendNow(m); canal.sendNow(m); }", [excecao])).toHaveLength(1);
    expect(() => enviosDiretos("x.ts", "nada();", [excecao])).toThrow("Tire da lista");
  });
});
