/**
 * PROVA QA (SAA-237), NÃO MERGEAR. Cada mutante roda num vitest filho, no Postgres 16 do CI, com os
 * testes do PR e os da QA. A prova afirma qual teste da QA cai e registra quais testes do PR caem.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = fileURLToPath(new URL("../../../../../", import.meta.url));
const CONFIG = fileURLToPath(new URL("./vitest.mutante.config.mjs", import.meta.url));
const ARQUIVOS = [
  "packages/governance-db/src/__tests__/governance-db.test.ts",
  "packages/governance-db/src/__tests__/qa-saa237.test.ts",
  "apps/mastra-server/src/__tests__/admin-produto.test.ts",
  "apps/mastra-server/src/__tests__/qa-saa237-http.test.ts",
];
const REPO = "packages/governance-db/src/repository.ts";
const ROTAS = "apps/mastra-server/src/admin/product-routes.ts";
const LISTA = 'const CAMPOS_SENSIVEIS_ROTINA = ["agentId", "sopId", "cronExpr", "timezone", "payload"] as const;';
const GUARDA = 'requireNivel(4, { store, manager }, { acao, organizationId: (c) => c.req.param("orgId")! });';
const AUDITA_PG = "if (bloqueio) await this.audit(tx, organizationId, bloqueio.audit);";

export interface Mutante {
  nome: string;
  trocas: Array<{ arquivo: string; de: string; para: string }>;
  /** Teste que precisa cair e o texto da asserção; vazio = nenhum teste pode cair. */
  quedas: Array<{ teste: RegExp; causa: RegExp }>;
}
const semGuarda = (acao: string, rotulos: string[]): Mutante => ({
  nome: `requireNivel removido de "${acao}"`,
  trocas: [{ arquivo: ROTAS, de: `exigirNivel4("${acao}"),`, para: "async (_c: any, next: any) => { await next(); }," }],
  quedas: rotulos.flatMap((r) => ["memória", "Postgres real"].map((s) => ({ teste: new RegExp(`${s}.*QA-H1 ${r} C4, interno3`), causa: /to be 403/ }))),
});
const semCampo = (campo: string, rotulo: string): Mutante => ({
  nome: `campo ${campo} fora da comparação`,
  trocas: [{ arquivo: REPO, de: LISTA, para: LISTA.replace(new RegExp(`"${campo}"(, )?`), "") }],
  quedas: ["real", "simulacao"].map((m) => ({ teste: new RegExp(`QA-A1: C1, de ${m}, mudar ${rotulo} bloqueia`), causa: /to match object/ })),
});

export const LOTE_ROTAS: Mutante[] = [
  { nome: "controle, sem mutação", trocas: [], quedas: [] },
  semGuarda("Criar rotina", ["criar"]),
  semGuarda("Editar rotina", ["editar", "religar"]),
  semGuarda("Apagar rotina", ["apagar"]),
  semGuarda("Executar rotina", ["executar"]),
  {
    nome: "Nível 3 aceito (4 vira 3)",
    trocas: [{ arquivo: ROTAS, de: GUARDA, para: GUARDA.replace("4", "3") }],
    quedas: ["criar", "editar", "religar", "apagar", "executar"].map((r) => ({ teste: new RegExp(`Postgres real.*QA-H1 ${r} C4, carteira3`), causa: /to be 403/ })),
  },
  {
    nome: "nível medido na Organização do operador, não na da rota",
    trocas: [{ arquivo: ROTAS, de: GUARDA, para: "requireNivel(4, { store, manager }, { acao });" }],
    quedas: [{ teste: /Postgres real.*QA-H1 editar C4, carteira4 passa/, causa: /expected 403 to be 200/ }],
  },
  {
    nome: "rota não passa o autor",
    trocas: [{ arquivo: ROTAS, de: 'c.req.param("agendamentoId"), input, autorDaMudanca(c));', para: 'c.req.param("agendamentoId"), input, null);' }],
    quedas: [
      { teste: /Postgres real.*QA-H3/, causa: /to match object/ },
      { teste: /Postgres real.*QA-H4/, causa: /to match object/ },
    ],
  },
  {
    nome: "religar passa a bloquear (`ativo` na comparação)",
    trocas: [{ arquivo: REPO, de: LISTA, para: LISTA.replace('"payload"', '"payload", "ativo"') }],
    quedas: [
      { teste: /QA-A5/, causa: /to match object/ },
      { teste: /Postgres real.*QA-H1 religar C4, interno4 passa/, causa: /to match object/ },
    ],
  },
  {
    nome: "memória: edição sensível não bloqueia",
    trocas: [{ arquivo: REPO, de: "...(bloqueio && { ...bloqueio.mudanca, modoAlteradoEm: this.now().toISOString() }),", para: "" }],
    quedas: [{ teste: /memória.*QA-H4/, causa: /to match object/ }],
  },
];

export const LOTE_BANCO: Mutante[] = [
  semCampo("agentId", "agentId"),
  semCampo("sopId", "sopId null"),
  semCampo("cronExpr", "cronExpr"),
  semCampo("timezone", "timezone"),
  semCampo("payload", "payload.destino"),
  {
    nome: "comparação sensível à ordem das chaves",
    trocas: [{ arquivo: REPO, de: "!isDeepStrictEqual(atual[campo], dados[campo])", para: "JSON.stringify(atual[campo]) !== JSON.stringify(dados[campo])" }],
    quedas: [{ teste: /QA-A2: C2, chaves em outra ordem/, causa: /to deeply equal/ }],
  },
  {
    nome: "qualquer edição bloqueia, mesmo sem mudar valor",
    trocas: [{ arquivo: REPO, de: "filter((campo) => !isDeepStrictEqual(atual[campo], dados[campo]))", para: "filter(() => true)" }],
    quedas: [
      { teste: /QA-A2: C2, só desligar/, causa: /to deeply equal/ },
      { teste: /QA-A2: C2, mesmos valores/, causa: /to deeply equal/ },
    ],
  },
  {
    nome: "rebaixamento auditado também em rotina já bloqueada",
    trocas: [{ arquivo: REPO, de: 'atual.modoEnvio === "bloqueada" || campos.length === 0', para: "campos.length === 0" }],
    quedas: [{ teste: /QA-A4: C3/, causa: /./ }],
  },
  {
    nome: "PG: edição sensível não bloqueia, só audita",
    trocas: [{ arquivo: REPO, de: "...(bloqueio && { ...bloqueio.mudanca, modoAlteradoEm: this.now() })", para: "" }],
    quedas: [{ teste: /QA-A1: C1, de real, mudar cronExpr/, causa: /to match object/ }],
  },
  {
    nome: "PG: bloqueio sem auditoria",
    trocas: [{ arquivo: REPO, de: AUDITA_PG, para: "" }],
    quedas: [
      { teste: /QA-A1: C1, de real, mudar cronExpr/, causa: /to have a length of 1/ },
      { teste: /QA-B1.*modo_alterado/, causa: /resolved/ },
    ],
  },
  {
    nome: "PG: auditoria do bloqueio em outra transação, depois do commit",
    trocas: [
      {
        arquivo: REPO,
        de: `${AUDITA_PG}\n      return toAgendamento(salvo!);\n    });`,
        para: "return { bloqueio, salvo };\n    }).then(async (r) => {\n      if (r.bloqueio) await this.withTenant(organizationId, (tx) => this.audit(tx, organizationId, r.bloqueio!.audit));\n      return toAgendamento(r.salvo!);\n    });",
      },
    ],
    quedas: [{ teste: /QA-B1.*modo_alterado/, causa: /to deeply equal/ }],
  },
  {
    nome: "PG: leitura da edição sem travar a linha",
    trocas: [
      {
        arquivo: REPO,
        de: '.for("update");\n      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");\n      const atual = toAgendamento(row);',
        para: ';\n      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");\n      const atual = toAgendamento(row);',
      },
    ],
    quedas: [
      { teste: /QA-C1/, causa: /to match object/ },
      { teste: /QA-C3/, causa: /./ },
    ],
  },
];

export interface Queda {
  teste: string;
  causa: string;
}

export function rodar(m: Mutante) {
  const pasta = mkdtempSync(join(tmpdir(), "qa237-"));
  const saida = join(pasta, "r.json");
  const marca = join(pasta, "aplicado");
  try {
    const filho = spawnSync(
      process.execPath,
      [join(RAIZ, "node_modules/vitest/vitest.mjs"), "run", "--config", CONFIG, "--reporter=json", `--outputFile=${saida}`, "-t", "SAA-237", ...ARQUIVOS.map((a) => join(RAIZ, a))],
      {
        cwd: join(RAIZ, "apps/mastra-server"),
        encoding: "utf8",
        timeout: 170_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, NO_COLOR: "1", QA_RAIZ: RAIZ, QA_MUTANTE: JSON.stringify({ trocas: m.trocas, marca }), VITEST: undefined, VITEST_POOL_ID: undefined, VITEST_WORKER_ID: undefined },
      },
    );
    if (!existsSync(saida)) throw new Error(`QA: o filho não gerou resultado (saída ${filho.status}): ${filho.stderr.slice(-3000)}`);
    const r = JSON.parse(readFileSync(saida, "utf8")) as {
      testResults: Array<{ name: string; status: string; message: string; assertionResults: Array<{ fullName: string; status: string; failureMessages: string[] }> }>;
    };
    const casos = r.testResults.flatMap((a) => a.assertionResults);
    const quedas: Queda[] = casos
      .filter((c) => c.status === "failed")
      .map((c) => ({ teste: c.fullName, causa: (c.failureMessages[0] ?? "").split("\n")[0]!.slice(0, 200) }));
    return {
      status: filho.status,
      passaram: casos.filter((c) => c.status === "passed").length,
      quedas,
      arquivosQuebrados: r.testResults.filter((a) => a.status === "failed" && !a.assertionResults.some((c) => c.status === "failed")).map((a) => `${a.name}: ${a.message}`),
      aplicado: existsSync(marca) ? [...new Set(readFileSync(marca, "utf8").trim().split("\n"))].sort() : [],
    };
  } finally {
    rmSync(pasta, { recursive: true, force: true });
  }
}

export function provar(lote: string, mutantes: Mutante[]) {
  describe.skipIf(!process.env.GOVERNANCE_DB_TEST_URL)(`QA SAA-237 · mutantes ${lote}`, () => {
    it.each(mutantes)("$nome", { timeout: 180_000 }, (m) => {
      const r = rodar(m);
      const doPr = r.quedas.filter((q) => !q.teste.includes("QA SAA-237"));
      console.log(
        [
          `[MUTANTE] ${m.nome} | ${r.quedas.length} caíram (${doPr.length} do PR), ${r.passaram} passaram | saída ${r.status}`,
          ...doPr.map((q) => `[MUTANTE]   CAIU NO PR ${q.teste} | ${q.causa}`),
          ...r.quedas.filter((q) => !doPr.includes(q)).map((q) => `[MUTANTE]   CAIU NA QA ${q.teste} | ${q.causa}`),
          ...r.arquivosQuebrados.map((a) => `[MUTANTE]   ARQUIVO QUEBRADO ${a}`),
        ].join("\n"),
      );
      expect(r.arquivosQuebrados).toEqual([]);
      expect(r.aplicado).toEqual([...new Set(m.trocas.map((t) => t.arquivo))].sort());
      expect(r.passaram).toBeGreaterThan(100);
      if (m.quedas.length === 0) expect(r.quedas).toEqual([]);
      for (const q of m.quedas)
        expect(r.quedas.some((x) => q.teste.test(x.teste) && q.causa.test(x.causa)), `esperava cair ${q.teste} com ${q.causa}`).toBe(true);
      expect(r.status).toBe(m.quedas.length === 0 ? 0 : 1);
    });
  });
}
