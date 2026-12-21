/**
 * PROVA QA (SAA-226), NÃO MERGEAR. Cada mutante roda num vitest filho, no Postgres 16 do CI, com os
 * testes do PR e os da QA. A prova afirma qual teste cai e por qual asserção.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = fileURLToPath(new URL("../../../../", import.meta.url));
const CONFIG = fileURLToPath(new URL("./qa-saa226/vitest.mutante.config.mjs", import.meta.url));
const ARQUIVOS = [
  "packages/governance-db/src/__tests__/governance-db.test.ts",
  "packages/governance-db/src/__tests__/qa-saa226.test.ts",
  "apps/mastra-server/src/__tests__/admin-produto.test.ts",
  "apps/mastra-server/src/__tests__/cron-claim-atomico.test.ts",
  "apps/mastra-server/src/__tests__/qa-saa226-http.test.ts",
];
const REPO = "packages/governance-db/src/repository.ts";
const ROTAS = "apps/mastra-server/src/admin/product-routes.ts";
const TIPOS = "packages/shared-types/src/admin.ts";
const AUDIT_PG = "await this.audit(tx, organizationId, auditModoEnvio(toAgendamento(row), modo, autorId));";
const FILTRO_ORG =
  "const where = and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId));\n      const [row] = await tx.select().from(agendamentosOrg).where(where).for(\"update\");\n      if (!row) throw new GovernanceError(\"NAO_ENCONTRADO\", \"Agendamento não encontrado.\");\n      const [salvo]";
const semFiltro = { arquivo: REPO, de: FILTRO_ORG, para: FILTRO_ORG.replace("eq(agendamentosOrg.organizationId, organizationId), ", "") };
const semRls = { arquivo: REPO, de: "if (this.runtimeRole) await tx.execute", para: "if (false) await tx.execute" };

interface Mutante {
  nome: string;
  trocas: Array<{ arquivo: string; de: string; para: string }>;
  /** Teste que precisa cair e o texto da asserção; vazio = nenhum teste pode cair. */
  quedas: Array<{ teste: RegExp; causa: RegExp }>;
}

const MUTANTES: Mutante[] = [
  { nome: "controle, sem mutação", trocas: [], quedas: [] },
  {
    nome: "requireNivel removido da rota",
    trocas: [
      {
        arquivo: ROTAS,
        de: 'requireNivel(4, { store, manager }, { acao: "Mudar modo de envio da rotina", organizationId: (c) => c.req.param("orgId")! }),',
        para: "async (_c, next) => { await next(); },",
      },
    ],
    quedas: [
      { teste: /Nível 3 recebe 403/, causa: /expected 200 to be 403/ },
      { teste: /Postgres real.*QA-H1/, causa: /expected 200 to be 403/ },
      { teste: /Postgres real.*QA-H3/, causa: /expected 404 to be 403/ },
    ],
  },
  {
    nome: "Nível 3 aceito (4 vira 3)",
    trocas: [{ arquivo: ROTAS, de: 'requireNivel(4, { store, manager }, { acao: "Mudar modo de envio da rotina"', para: 'requireNivel(3, { store, manager }, { acao: "Mudar modo de envio da rotina"' }],
    quedas: [
      { teste: /Nível 3 recebe 403/, causa: /expected 200 to be 403/ },
      { teste: /Postgres real.*QA-H1/, causa: /expected 200 to be 403/ },
    ],
  },
  {
    nome: "nível medido na Organização interna, não na da rota",
    trocas: [
      {
        arquivo: ROTAS,
        de: '{ acao: "Mudar modo de envio da rotina", organizationId: (c) => c.req.param("orgId")! }',
        para: '{ acao: "Mudar modo de envio da rotina" }',
      },
    ],
    quedas: [{ teste: /Postgres real.*QA-H2/, causa: /./ }],
  },
  {
    nome: "PG: reivindicação sem a condição do modo",
    trocas: [{ arquivo: REPO, de: 'eq(agendamentosOrg.modoEnvio, "real"),', para: "" }],
    quedas: [
      { teste: /Postgres real.*rotina passa a bloqueada/, causa: /./ },
      { teste: /Postgres real.*rotina passa a simulacao/, causa: /./ },
      { teste: /QA-B1/, causa: /expected true to be false/ },
      { teste: /QA-B2.*troca primeiro/, causa: /expected true to be false/ },
      { teste: /QA-B3/, causa: /to deeply equal/ },
    ],
  },
  {
    nome: "memória: reivindicação sem a condição do modo",
    trocas: [{ arquivo: REPO, de: 'a.modoEnvio !== "real" || ', para: "" }],
    quedas: [{ teste: /memória.*rotina passa a bloqueada/, causa: /./ }],
  },
  {
    nome: "PG: troca sem auditoria",
    trocas: [{ arquivo: REPO, de: AUDIT_PG, para: "" }],
    quedas: [
      { teste: /PostgresGovernanceStore.*mudar o modo de envio/, causa: /./ },
      { teste: /QA-A2/, causa: /resolved/ },
      { teste: /QA-D2/, causa: /to deeply equal/ },
    ],
  },
  {
    nome: "PG: auditoria em outra transação, depois do commit da troca",
    trocas: [
      {
        arquivo: REPO,
        de: `${AUDIT_PG}\n      return toAgendamento(salvo!);\n    });`,
        para: `return { row, salvo };\n    }).then(async (r) => {\n      await this.withTenant(organizationId, (tx) => this.audit(tx, organizationId, auditModoEnvio(toAgendamento(r.row), modo, autorId)));\n      return toAgendamento(r.salvo!);\n    });`,
      },
    ],
    quedas: [
      { teste: /QA-A1/, causa: /to match object/ },
      { teste: /QA-A2/, causa: /to match object/ },
    ],
  },
  {
    nome: "rota não passa o autor",
    trocas: [{ arquivo: ROTAS, de: 'const autorId = operador?.tipo === "equipe" ? operador.ref.userId : null;\n      const ag = await store.alterarModoEnvioAgendamento', para: "const autorId = operador ? null : null;\n      const ag = await store.alterarModoEnvioAgendamento" }],
    quedas: [
      { teste: /Nível 3 recebe 403/, causa: /to match object/ },
      { teste: /Postgres real.*QA-H2/, causa: /to match object/ },
    ],
  },
  { nome: "PG: sem o filtro de Organização, com a RLS ligada (a RLS segura sozinha)", trocas: [semFiltro], quedas: [] },
  { nome: "PG: sem a RLS, com o filtro de Organização (o filtro segura sozinho)", trocas: [semRls], quedas: [] },
  {
    nome: "PG: sem o filtro de Organização e sem a RLS",
    trocas: [semFiltro, semRls],
    quedas: [
      { teste: /PostgresGovernanceStore.*mudar o modo de envio/, causa: /./ },
      { teste: /QA-D1/, causa: /resolved/ },
      { teste: /Postgres real.*QA-H3/, causa: /to be 404/ },
    ],
  },
  {
    nome: "edição comum aceita `modoEnvio` (contrato e PG)",
    trocas: [
      { arquivo: TIPOS, de: "    ativo: z.boolean().optional(),\n  })\n  .refine((v) => Object.keys(v).length > 0, { message: \"Informe ao menos um campo para atualizar.\" });\nexport type UpdateAgendamentoRequest ", para: "    ativo: z.boolean().optional(),\n    modoEnvio: z.string().optional(),\n  })\n  .refine((v) => Object.keys(v).length > 0, { message: \"Informe ao menos um campo para atualizar.\" });\nexport type UpdateAgendamentoRequest " },
      { arquivo: REPO, de: "const dados = prepararPatchAgendamento(toAgendamento(row), patch);", para: "const dados = { ...prepararPatchAgendamento(toAgendamento(row), patch), ...((patch as any).modoEnvio ? { modoEnvio: (patch as any).modoEnvio } : {}) };" },
    ],
    quedas: [
      { teste: /QA-C2/, causa: /to match object/ },
      { teste: /Postgres real.*QA-H6/, causa: /to match object/ },
    ],
  },
  {
    nome: "edição comum aceita `modoEnvio` (contrato e memória)",
    trocas: [
      { arquivo: TIPOS, de: "    ativo: z.boolean().optional(),\n  })\n  .refine((v) => Object.keys(v).length > 0, { message: \"Informe ao menos um campo para atualizar.\" });\nexport type UpdateAgendamentoRequest ", para: "    ativo: z.boolean().optional(),\n    modoEnvio: z.string().optional(),\n  })\n  .refine((v) => Object.keys(v).length > 0, { message: \"Informe ao menos um campo para atualizar.\" });\nexport type UpdateAgendamentoRequest " },
      { arquivo: REPO, de: "...prepararPatchAgendamento(atual, patch) };", para: "...prepararPatchAgendamento(atual, patch), ...((patch as any).modoEnvio ? { modoEnvio: (patch as any).modoEnvio } : {}) };" },
    ],
    quedas: [{ teste: /memória.*QA-H6/, causa: /to match object/ }],
  },
  {
    nome: "contrato aceita campo a mais no corpo",
    trocas: [{ arquivo: TIPOS, de: "AlterarModoEnvioRequestSchema = z.strictObject(", para: "AlterarModoEnvioRequestSchema = z.object(" }],
    quedas: [
      { teste: /Nível 3 recebe 403/, causa: /expected 200 to be 400/ },
      { teste: /Postgres real.*QA-H5.*campo a mais/, causa: /expected 200 to be 400/ },
    ],
  },
  {
    nome: "porteiro dado como `aplicar` (prova que o QA-H8 enxerga o disparo)",
    trocas: [{ arquivo: "apps/mastra-server/src/runtime.ts", de: "porteiroAplicando: false", para: "porteiroAplicando: true" }],
    quedas: [{ teste: /memória.*QA-H8/, causa: /./ }],
  },
];

interface Queda {
  teste: string;
  causa: string;
}

function rodar(m: Mutante) {
  const pasta = mkdtempSync(join(tmpdir(), "qa226-"));
  const saida = join(pasta, "r.json");
  const marca = join(pasta, "aplicado");
  try {
    const filho = spawnSync(
      process.execPath,
      [join(RAIZ, "node_modules/vitest/vitest.mjs"), "run", "--config", CONFIG, "--reporter=json", `--outputFile=${saida}`, "-t", "SAA-226|Rotinas", ...ARQUIVOS.map((a) => join(RAIZ, a))],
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

describe.skipIf(!process.env.GOVERNANCE_DB_TEST_URL)("QA SAA-226 · mutantes", () => {
  it.each(MUTANTES)("$nome", { timeout: 180_000 }, (m) => {
    const r = rodar(m);
    console.log(
      [`[MUTANTE] ${m.nome} | ${r.quedas.length} caíram, ${r.passaram} passaram | saída ${r.status}`, ...r.quedas.map((q) => `[MUTANTE]   CAIU ${q.teste} | ${q.causa}`), ...r.arquivosQuebrados.map((a) => `[MUTANTE]   ARQUIVO QUEBRADO ${a}`)].join("\n"),
    );
    expect(r.arquivosQuebrados).toEqual([]);
    expect(r.aplicado).toEqual([...new Set(m.trocas.map((t) => t.arquivo))].sort());
    expect(r.passaram).toBeGreaterThan(20);
    if (m.quedas.length === 0) expect(r.quedas).toEqual([]);
    for (const q of m.quedas)
      expect(r.quedas.some((x) => q.teste.test(x.teste) && q.causa.test(x.causa)), `esperava cair ${q.teste} com ${q.causa}`).toBe(true);
    expect(r.status).toBe(m.quedas.length === 0 ? 0 : 1);
  });
});
