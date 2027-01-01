/**
 * O build grava o bundle e `api/index.js` importa esse arquivo: os dois repetem o mesmo caminho. Se
 * divergirem, a Vercel publica com sucesso e a API inteira cai com `ERR_MODULE_NOT_FOUND`.
 * Build e import rodam no Node puro, como na função publicada, e sem nenhuma credencial no ambiente.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const METODOS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function node(...args: string[]) {
  const { PATH } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: app,
    encoding: "utf8",
    env: { PATH, NODE_ENV: "production" },
    timeout: 50_000,
  });
  return { status, stdout, stderr };
}

describe("função publicada na Vercel", () => {
  it("o build gera o bundle que api/index.js importa, com todos os métodos HTTP e o tick fechado", () => {
    // Um bundle antigo esconderia o build que grava em outro lugar.
    rmSync(path.join(app, "dist/vercel-entry.mjs"), { force: true });

    const build = node("scripts/build-vercel.mjs");
    expect(build.status, build.stderr).toBe(0);

    const funcao = pathToFileURL(path.join(app, "api/index.js")).href;
    const script = `const m = await import(${JSON.stringify(funcao)});
      const tipos = Object.fromEntries(${JSON.stringify(METODOS)}.map((k) => [k, typeof m[k]]));
      const tick = (segredo = "errado") => m.GET(new Request("https://max.test/internal/agendador/tick", { headers: { authorization: "Bearer " + segredo } }));
      const semSegredo = (await tick()).status;
      process.env.CRON_SECRET = "segredo-so-deste-teste";
      const segredoErrado = (await tick()).status;
      // Configuração de produção com valores de mentira; nenhum banco atende nesse endereço.
      Object.assign(process.env, {
        DATABASE_URL: "postgres://ninguem@127.0.0.1:1/nada",
        CREDENTIALS_ENCRYPTION_KEY: "0".repeat(64),
        MASTRA_ADMIN_API_TOKEN: "token-so-deste-teste-automatico",
        WHATSAPP_WEBHOOK_SECRET: "webhook-so-deste-teste",
      });
      const desligado = await tick(process.env.CRON_SECRET);
      const { modo } = await desligado.json();
      process.env.MAXIMA_ROTINAS_MODO = "simulacao";
      const semBanco = await tick(process.env.CRON_SECRET);
      process.stdout.write("\\n" + JSON.stringify({ ...tipos, fetch: typeof m.default?.fetch, semSegredo, segredoErrado, desligado: [desligado.status, modo], semBanco: semBanco.status }), () => process.exit(0));`;
    const carga = node("--input-type=module", "--eval", script);
    expect(carga.status, carga.stderr).toBe(0);

    const esperado = Object.fromEntries([...METODOS, "fetch"].map((nome) => [nome, "function"]));
    // Sem banco nem chaves no ambiente, o tick recusa o pedido antes de ler qualquer configuração. Com o
    // segredo certo e tudo desligado, responde mesmo sem banco; ligado, é o banco que ele procura primeiro.
    expect(JSON.parse(carga.stdout.trim().split("\n").at(-1)!)).toEqual({
      ...esperado,
      semSegredo: 503,
      segredoErrado: 401,
      desligado: [200, "desligado"],
      semBanco: 500,
    });
  }, 120_000);

  it("o pacote publicado gera um PDF: fontes no próprio arquivo e bibliotecas achadas a partir do servidor", () => {
    const saida = "dist/prova-pdf.mjs";
    const arquivo = path.join(app, saida);
    try {
      const build = node("scripts/build-vercel.mjs", "../../packages/pdf-reports/src/index.ts", saida);
      expect(build.status, build.stderr).toBe(0);

      const dados = {
        organizacao: "Fazenda Exemplo São João", versao: 1, assunto: "Pagamento da ração", acao: "Pagar a ração",
        processoDeOrigem: "Contas a pagar", abertoEm: "2026-12-12T10:40", motivo: { texto: "Pagamento precisa de liberação." },
        limites: [], evidencias: [], riscoSeFizer: [], riscoSeNaoFizer: [], responsaveis: [{ nome: "João Exemplo", papel: "Dono" }],
        liberacoesNecessarias: 1, liberacoesQueFaltam: 1, prazo: "2026-12-12T22:40", historico: [],
      };
      const script = `const m = await import(${JSON.stringify(pathToFileURL(arquivo).href)});
        const { createRequire } = await import("node:module");
        const carregadas = () => Object.keys(createRequire(import.meta.url).cache).some((arquivo) => arquivo.includes("pdf-lib"));
        const antes = carregadas();
        const { nomeArquivo, bytes } = await m.gerarDetalhesDoPedido(${JSON.stringify(dados)}, "2026-12-12T10:52");
        process.stdout.write(JSON.stringify({ nomeArquivo, inicio: Buffer.from(bytes.slice(0, 5)).toString(), comFontes: bytes.length > 10_000, antes, depois: carregadas() }));`;
      const carga = node("--input-type=module", "--eval", script);
      expect(carga.status, carga.stderr).toBe(0);
      expect(JSON.parse(carga.stdout)).toEqual({
        nomeArquivo: "Max_DetalhesDoPedido_FazendaExemploSaoJoao_20261212_v1.pdf", inicio: "%PDF-", comFontes: true,
        // As bibliotecas só entram na memória quando alguém pede o documento.
        antes: false, depois: true,
      });
    } finally {
      rmSync(arquivo, { force: true });
      rmSync(`${arquivo}.map`, { force: true });
    }
  }, 120_000);
});
