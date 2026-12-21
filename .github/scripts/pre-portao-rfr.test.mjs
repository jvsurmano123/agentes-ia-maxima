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

const repo = mkdtempSync(join(tmpdir(), "pre-portao-"));
after(() => rmSync(repo, { recursive: true, force: true }));
const autor = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...autor };
const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "base");
const BASE = git("rev-parse", "HEAD");

const EXCECAO = {
  user: { login: "jvsurmano123" },
  created_at: "2026-01-01T00:00:00Z",
  body: `<!-- pre-portao-rfr:excecao-tamanho:v1 -->
PR: #${PR}
Issue: SAA-1
Data UTC: 2026-01-01T00:00:00Z
Limite de linhas: 300
Justificativa: caso de teste
Escopo (arquivos autorizados):
- codigo.ts
`,
};

function criarHead(linhas, adr, extras = {}) {
  git("checkout", "-q", "--detach", BASE);
  const arquivos = { "codigo.ts": "x;\n".repeat(linhas), ...(adr && { "docs/adr/0001-teste.md": adr }), ...extras };
  for (const [nome, texto] of Object.entries(arquivos)) {
    mkdirSync(join(repo, nome, ".."), { recursive: true });
    writeFileSync(join(repo, nome), texto);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "head");
  const total = Object.values(arquivos).join("").split("\n").length - 1;
  return { sha: git("rev-parse", "HEAD"), nomes: Object.keys(arquivos), total };
}

async function rodar({ linhas = 10, adr, extras, corpo, check = {}, semCheck, comentarios = [], headAtual, falha } = {}) {
  const { sha, nomes, total } = criarHead(linhas, adr, extras);
  const valido = `SAA-1\n\nArquivos: ${nomes.length}\n+${total}/-0\nTestes: 1 passed\n\n## Checklist\n\n- [x] C1 critério: passou — \`node --test\`\n`;
  const files = nomes.map((filename) => ({ filename, status: "added" }));
  const rotas = {
    [`/pulls/${PR}`]: { head: { sha: headAtual ?? sha }, base: { sha: BASE }, body: corpo ?? valido },
    [`/pulls/${PR}/files`]: files,
    [`/issues/${PR}/comments`]: comentarios,
    [`/pulls/${PR}/commits`]: [{ sha, parents: [{ sha: BASE }] }],
    [`/commits/${sha}`]: { files, commit: { committer: { date: "2026-01-02T00:00:00Z" } } },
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
const CORPO =
  /Falta link\/identificador da issue[\s\S]*Falta campo Arquivos[\s\S]*Falta campo Testes[\s\S]*Falta bloco de checklist/;
const TAMANHO = /linhas \(251–400\) sem exceção válida/;
const ADR = /falta o bloco ## Checklist de seções/;

test("C1 corpo inválido com CI pendente falha sem consultar checks", async () => {
  bloqueadoSemEsperar(await rodar({ corpo: "nada", check: PENDENTE }), CORPO);
});
test("C2 251 linhas sem exceção com CI pendente falha sem consultar checks", async () => {
  bloqueadoSemEsperar(await rodar({ linhas: 251, check: PENDENTE }), /com 251 linhas/, TAMANHO);
});
test("C3 ADR sem checklist com CI pendente falha sem consultar checks", async () => {
  bloqueadoSemEsperar(await rodar({ adr: ADR_SEM_CHECKLIST, check: PENDENTE }), ADR);
});
test("C4 corpo, tamanho e ADR inválidos saem na mesma execução", async () => {
  const r = await rodar({ corpo: "nada", linhas: 251, adr: ADR_SEM_CHECKLIST });
  for (const m of [CORPO, TAMANHO, ADR]) assert.match(r.saida, m);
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
test("C9 251 linhas com exceção válida segue para os checks", async () => {
  const r = await rodar({ linhas: 251, comentarios: [EXCECAO] });
  assert.deepEqual([r.exit, r.consultas], [0, 1], r.saida);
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
test("SAA-221 C12 401 linhas com exceção válida continua reprovado", async () => {
  const comentarios = [{ ...EXCECAO, body: EXCECAO.body.replace("300", "400") }];
  VERMELHO(await rodar({ linhas: 401, comentarios }), /com 401 linhas > 400/);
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
test("SAA-230 C1 workflow do pré-portão que ainda tem pull_request falha", async () => {
  const extras = { [`${WF}pre-portao-rfr.yml`]: OFICIAL.replace("jobs:", "  pull_request:\n    types: [labeled]\njobs:") };
  bloqueadoSemEsperar(await rodar({ extras, check: PENDENTE }), /gatilho \[pull_request_target, pull_request\]; exige só pull_request_target/);
});
test("SAA-230 C1 o workflow deste repositório só tem pull_request_target", async () => {
  const atual = readFileSync(new URL("../workflows/pre-portao-rfr.yml", import.meta.url), "utf8");
  assert.doesNotMatch(atual, /^\s+pull_request:/m);
  const r = await rodar({ extras: { [`${WF}pre-portao-rfr.yml`]: atual } });
  assert.deepEqual([r.exit, r.consultas], [0, 1], r.saida);
});
test("SAA-221 C14 workflow oficial e CI rodando o teste da trava passam", async () => {
  const ci = "on: pull_request\njobs:\n  t:\n    steps:\n      - run: node --test .github/scripts/pre-portao-rfr.test.mjs\n";
  const r = await rodar({ extras: { [`${WF}pre-portao-rfr.yml`]: OFICIAL, [`${WF}ci.yml`]: ci } });
  assert.deepEqual([r.exit, r.consultas], [0, 1], r.saida);
});
