/** Roda o pré-portão num subprocesso, contra um repositório git temporário e uma API falsa local. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./pre-portao-rfr.mjs", import.meta.url));
const CHECKS = ["lint", "Evals determinísticos (pnpm evals:ci)", "Typecheck e testes (Postgres 16)"];
const ADR_SEM_CHECKLIST = "# ADR 1\n\n## Decisão\n\nTexto.\n";
const PR = 7;
const SECOES = ["Contexto e problema", "Decisão", "Alternativas consideradas", "Consequências e riscos", "Dados/PII", "Acesso e permissões", "Retenção e expurgo", "Rollback/reversão", "Dependências e impacto", "Plano de migração/adoção"];

const repo = mkdtempSync(join(tmpdir(), "pre-portao-"));
after(() => rmSync(repo, { recursive: true, force: true }));
const autor = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...autor };
const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "base");
const BASE = git("rev-parse", "HEAD");

function criarHead(linhas, adr, extras = {}) {
  git("checkout", "-q", "--detach", BASE);
  const arquivos = { "codigo.ts": "x;\n".repeat(linhas), ...(adr && { "docs/adr/0001-teste.md": adr }), ...extras };
  for (const [nome, texto] of Object.entries(arquivos)) {
    mkdirSync(join(repo, nome, ".."), { recursive: true });
    writeFileSync(join(repo, nome), texto);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "head");
  return { sha: git("rev-parse", "HEAD"), nomes: Object.keys(arquivos) };
}

async function rodar({ linhas = 10, adr, extras, corpo = "Issue: SAA-1", check = {}, semCheck, headAtual, mudados, falha } = {}) {
  const { sha, nomes } = criarHead(linhas, adr, extras);
  const files = nomes.map((filename) => ({ filename, status: "added" }));
  const rotas = {
    [`/pulls/${PR}`]: { head: { sha: headAtual ?? sha }, base: { sha: BASE }, body: corpo, changed_files: mudados ?? files.length },
    [`/pulls/${PR}/files`]: files,
    [`/commits/${sha}/check-runs`]: {
      check_runs: CHECKS.filter((name) => name !== semCheck).map((name, id) => ({
        id,
        name,
        status: "completed",
        conclusion: "success",
        ...(id === 0 && check),
      })),
    },
  };
  let consultas = 0;
  const api = createServer((req, res) => {
    const rota = req.url.split("?")[0].replace("/repos/dono/repo", "");
    if (rota.endsWith("/check-runs")) consultas += 1;
    if (falha && rota.endsWith(falha)) return res.writeHead(500).end("{}");
    res.writeHead(rotas[rota] ? 200 : 404).end(JSON.stringify(rotas[rota] ?? {}));
  });
  await new Promise((ok) => api.listen(0, "127.0.0.1", ok));
  const processo = spawn(process.execPath, [SCRIPT], {
    cwd: repo,
    env: {
      ...env,
      GITHUB_API_URL: `http://127.0.0.1:${api.address().port}`,
      GITHUB_REPOSITORY: "dono/repo",
      GITHUB_TOKEN: "falso",
      PR_NUMBER: String(PR),
      PR_HEAD_SHA: sha,
      PRE_PORTAO_WAIT_SECONDS: "0",
    },
  });
  let saida = "";
  for (const fluxo of [processo.stdout, processo.stderr]) fluxo.setEncoding("utf8").on("data", (t) => (saida += t));
  const exit = await new Promise((ok) => processo.on("close", ok));
  api.close();
  return { exit, saida, consultas };
}

function bloqueadoSemEsperar(r, ...mensagens) {
  for (const m of mensagens) assert.match(r.saida, m);
  assert.equal(r.exit, 1);
  assert.equal(r.consultas, 0, "não pode consultar check-runs");
}

const PENDENTE = { status: "in_progress", conclusion: null };
const CORPO = /Falta o identificador da issue \(SAA-xxx\)/;
const ADR = /falta o bloco ## Checklist de seções/;

test("C1 corpo inválido com CI pendente falha sem consultar checks", async () => {
  for (const corpo of ["nada", "Closes #12", "SAA-", null]) bloqueadoSemEsperar(await rodar({ corpo, check: PENDENTE }), CORPO);
});
test("C3 ADR sem checklist com CI pendente falha sem consultar checks", async () => {
  bloqueadoSemEsperar(await rodar({ adr: ADR_SEM_CHECKLIST, check: PENDENTE }), ADR);
});
test("C4 corpo e ADR inválidos saem na mesma execução", async () => {
  const r = await rodar({ corpo: "nada", adr: ADR_SEM_CHECKLIST });
  for (const m of [CORPO, ADR]) assert.match(r.saida, m);
  assert.equal(r.exit, 1);
});
test("C5 tudo válido com check vermelho falha e cita o check", async () => {
  const r = await rodar({ check: { conclusion: "failure" } });
  assert.match(r.saida, /CI obrigatório vermelho[^\n]*lint \(failure\)/);
  assert.equal(r.exit, 1);
});
test("C6 tudo válido com CI verde passa", async () => {
  const r = await rodar();
  assert.deepEqual([r.exit, r.consultas], [0, 1], r.saida);
});
test("SAA-265 PR de 5000 linhas passa sem exceção nem formato de corpo", async () => {
  const r = await rodar({ linhas: 5000 });
  assert.deepEqual([r.exit, r.consultas], [0, 1], r.saida);
});
test("SAA-265 seção de ADR sem marcar bloqueia; ADR completo passa", async () => {
  const adr = `# ADR\n\n## Checklist de seções\n\n${SECOES.map((s) => `- [x] ${s}`).join("\n")}\n`;
  assert.equal((await rodar({ adr })).exit, 0);
  bloqueadoSemEsperar(await rodar({ adr: adr.replace("[x] Dados", "[ ] Dados") }), /seção "Dados\/PII" sem/);
});
test("SAA-265 cada check obrigatório ausente bloqueia", async () => {
  for (const nome of CHECKS) assert.match((await rodar({ semCheck: nome })).saida, /pendente\/ausente/);
});
test("SAA-265 lista de arquivos incompleta bloqueia", async () => {
  bloqueadoSemEsperar(await rodar({ mudados: 3001 }), /A API listou 1 de 3001 arquivos/);
});
test("SAA-265 o workflow roda o script da main e não o do PR", () => {
  const wf = readFileSync(new URL("../workflows/pre-portao-rfr.yml", import.meta.url), "utf8");
  assert.match(wf, /actions\/checkout@[^\n]*\n\s+with:\n\s+ref: main\b/);
  assert.equal(wf.match(/actions\/checkout@/g).length, 1);
});
test("C10 head do PR mudado falha sem consultar checks", async () => {
  bloqueadoSemEsperar(await rodar({ headAtual: "f".repeat(40), check: PENDENTE }), /Head do PR mudou/);
});

const VERMELHO = (r, re) => {
  assert.match(r.saida, re);
  assert.equal(r.exit, 1, r.saida);
};
test("SAA-221 C8 check pendente no fim do prazo falha", async () => {
  VERMELHO(await rodar({ check: PENDENTE }), /CI obrigatório pendente\/ausente[^\n]*lint/);
});
test("SAA-221 C9 check ausente com tempo esgotado falha", async () => {
  VERMELHO(await rodar({ semCheck: "lint" }), /CI obrigatório pendente\/ausente[^\n]*lint/);
});
test("SAA-221 C10 erro da API de checks falha", async () => {
  VERMELHO(await rodar({ falha: "/check-runs" }), /Falha ao avaliar[^\n]*HTTP 500/);
});
test("SAA-221 C11 erro inesperado sai com código 1", async () => {
  VERMELHO(await rodar({ falha: `/pulls/${PR}` }), /Falha ao avaliar[^\n]*HTTP 500/);
});
const WF = ".github/workflows/";
const OFICIAL = "on:\n  pull_request_target:\n    types: [opened]\njobs:\n  pre-portao-rfr:\n    name: pre-portao-rfr\n";
const FALSO = /check falso: \.github\/workflows\/falso\.yml/;
test("SAA-221 C14 outro workflow com job pre-portao-rfr falha sem consultar checks", async () => {
  const extras = { [`${WF}falso.yml`]: "on: pull_request\njobs:\n  pre-portao-rfr:\n    steps: []\n" };
  bloqueadoSemEsperar(await rodar({ extras, check: PENDENTE }), FALSO);
});
test("SAA-221 C14 outro workflow com name pre-portao-rfr falha", async () => {
  const extras = { [`${WF}falso.yml`]: "on: push\njobs:\n  x:\n    name: 'pre-portao-rfr'\n" };
  bloqueadoSemEsperar(await rodar({ extras, check: PENDENTE }), FALSO);
});
test("SAA-221 C14 workflow do pré-portão fora de pull_request_target falha", async () => {
  const extras = { [`${WF}pre-portao-rfr.yml`]: OFICIAL.replace("pull_request_target", "pull_request") };
  bloqueadoSemEsperar(await rodar({ extras, check: PENDENTE }), /pre-portao-rfr\.yml[^\n]*pull_request_target/);
});
test("SAA-221 C14 workflow do pré-portão com push falha", async () => {
  const extras = { [`${WF}pre-portao-rfr.yml`]: OFICIAL.replace("on:\n", "on:\n  push:\n") };
  bloqueadoSemEsperar(await rodar({ extras, check: PENDENTE }), /pre-portao-rfr\.yml[^\n]*push/);
});
test("SAA-221 C14 workflow oficial e CI rodando o teste da trava passam", async () => {
  const ci = "on: pull_request\njobs:\n  t:\n    steps:\n      - run: node --test .github/scripts/pre-portao-rfr.test.mjs\n";
  const r = await rodar({ extras: { [`${WF}pre-portao-rfr.yml`]: OFICIAL, [`${WF}ci.yml`]: ci } });
  assert.deepEqual([r.exit, r.consultas], [0, 1], r.saida);
});
