/**
 * Trava de pré-portão RfR (manual v14 §3.11 / contrato TL+Infra v1).
 * Lê PR, diff, corpo, comentários e checks pela API do GitHub; nunca executa texto do PR.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const REPO = process.env.GITHUB_REPOSITORY ?? "";
const TOKEN = process.env.GITHUB_TOKEN ?? "";
const NUM = Number(process.env.PR_NUMBER);
const HEAD = process.env.PR_HEAD_SHA ?? "";
if (!/^[\w.-]+\/[\w.-]+$/.test(REPO) || !Number.isInteger(NUM) || NUM < 1 || !/^[0-9a-f]{40}$/.test(HEAD) || !TOKEN) {
  console.error("::error title=pre-portao-rfr::Contexto do workflow inválido.");
  process.exit(1);
}
const API = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${REPO}`;
const REQUIRED = ["lint", "Evals determinísticos (pnpm evals:ci)", "Typecheck e testes (Postgres 16)"];
const TL = "jvsurmano123";
const MARCADOR = /<!--\s*pre-portao-rfr:excecao-tamanho:v1\s*-->/;
const ADR_RE = /^docs\/adr\/[^/]+\.md$/;
const SECOES = ["Contexto e problema", "Decisão", "Alternativas consideradas", "Consequências e riscos", "Dados/PII", "Acesso e permissões", "Retenção e expurgo", "Rollback/reversão", "Dependências e impacto", "Plano de migração/adoção"];
const CODIGO_RE = /\.(?:tsx?|jsx?|mjs|cjs|sql|json|ya?ml|css|html|sh)$/i;
const EVIDENCIA = /(`[^`]+`|https?:\/\/\S+|[\w./-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|sql|ya?ml|sh|txt|css|html)(?::\d+)?|\b(?:run|job|log)\s+#?\d+|\bexit(?:\s+code)?\s+0\b|\b\d+\s*(?:passed|passaram|verdes?|ok)\b|\b\d+\s*\/\s*\d+\b|\b\d+\s*(?:ms|s)\b|✓|✔)/i;
const TESTES = [
  /\btestes?\s*[:=][^\n]{0,140}?(?:\b\d+\s*\/\s*\d+\b|\b\d+\s+(?:passed|passaram|verdes?|ok)\b|0\s+(?:pulados|skipped)|\b(?:passed|passaram|verdes?|exit\s*0)\b)/i,
  /\btestes?\s*[:=][^\n]{0,140}?(?:https?:\/\/|\brun\s+\d+|\bjob\s+\d+|\blog\s+#?\d+)/i,
  /(\d+)\s+(?:testes?|tests?)\b[^\n]{0,100}?\b(?:passaram|passou|passed|verdes?|ok|0\s+(?:pulados|skipped)|failed|falharam)\b/i,
  /(\d+)\s+(?:passed|passaram|verdes?)\b[^\n]{0,60}?\b(?:testes?|tests?)\b/i,
  /(\d+)\s*\/\s*(\d+)\s+(?:testes?\s+)?(?:passed|passaram|verdes?|ok)\b/i,
];

const limpar = (t) => String(t).replace(/[\r\n\t\u0000-\u001f]+/g, " ").slice(0, 220);
const esc = (s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

async function api(path, init = {}) {
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${TOKEN}`, "X-GitHub-Api-Version": "2022-11-28", ...(init.headers ?? {}) },
  });
  if (!r.ok) throw new Error(`GitHub API ${path.split("?")[0]} respondeu HTTP ${r.status}`);
  return r.json();
}

async function paginas(path) {
  const itens = [];
  for (let p = 1; ; p += 1) {
    const lote = await api(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${p}`);
    itens.push(...lote);
    if (lote.length < 100) return itens;
  }
}

async function checksDoSha() {
  const itens = [];
  for (let p = 1; ; p += 1) {
    const lote = await api(`/commits/${HEAD}/check-runs?per_page=100&page=${p}`);
    itens.push(...lote.check_runs);
    if (lote.check_runs.length < 100) return itens;
  }
}

async function esperarChecks() {
  const limite = Date.now() + Number(process.env.PRE_PORTAO_WAIT_SECONDS ?? 1500) * 1000;
  let pausa = 15_000;
  for (;;) {
    const porNome = new Map();
    for (const c of await checksDoSha()) {
      const antigo = porNome.get(c.name);
      if (!antigo || c.id > antigo.id) porNome.set(c.name, c);
    }
    const pendentes = [];
    const ruins = [];
    for (const nome of REQUIRED) {
      const c = porNome.get(nome);
      if (!c || c.status !== "completed") pendentes.push(nome);
      else if (!["success", "skipped", "neutral"].includes(c.conclusion)) ruins.push(`${nome} (${c.conclusion})`);
    }
    if (ruins.length) return [`CI obrigatório vermelho no SHA ${HEAD.slice(0, 8)}: ${ruins.join(", ")}`];
    if (!pendentes.length) return [];
    if (Date.now() >= limite) return [`CI obrigatório pendente/ausente no SHA ${HEAD.slice(0, 8)}: ${pendentes.join(", ")}`];
    await new Promise((r) => setTimeout(r, Math.min(pausa, Math.max(1000, limite - Date.now()))));
    pausa = Math.min(60_000, Math.round(pausa * 1.5));
  }
}

function diffFormatado(pr) {
  const r = spawnSync("git", ["diff", "--numstat", `${pr.base.sha}...${HEAD}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error("não foi possível calcular git diff --numstat do PR");
  let adds = 0;
  let dels = 0;
  for (const linha of r.stdout.split("\n")) {
    const [a, d] = linha.split("\t");
    if (/^\d+$/.test(a ?? "") && /^\d+$/.test(d ?? "")) { adds += Number(a); dels += Number(d); }
  }
  return { adds, dels };
}

function lerNoGit(rev, caminho) {
  const r = spawnSync("git", ["show", `${rev}:${caminho}`], { maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`não foi possível ler ${caminho} em ${rev.slice(0, 8)}`);
  return r.stdout.includes(0) ? null : r.stdout.toString("utf8");
}

const WF_OFICIAL = ".github/workflows/pre-portao-rfr.yml";
const GATILHOS = ["pull_request_target"]; // SAA-230: pull_request rodaria a versão do próprio PR
const sem = (l) => l.replace(/\s+#.*$/, "").replace(/^\s*#.*$/, "");

function gatilhos(texto) {
  const linhas = texto.split(/\r?\n/).map(sem);
  const i = linhas.findIndex((l) => /^["']?on["']?\s*:/.test(l));
  if (i < 0) return [];
  const inline = linhas[i].replace(/^[^:]+:/, "").trim();
  if (inline) return inline.replace(/[[\]]/g, "").split(",").map((g) => g.trim()).filter(Boolean);
  const filhos = [];
  for (const l of linhas.slice(i + 1)) {
    if (/^\S/.test(l)) break;
    const m = /^(\s+)([\w-]+)\s*:/.exec(l);
    if (m) filhos.push(m);
  }
  const recuo = Math.min(...filhos.map((m) => m[1].length));
  return filhos.filter((m) => m[1].length === recuo).map((m) => m[2]);
}

// C14: só o workflow oficial (pull_request_target, da main) pode produzir o check pre-portao-rfr.
function checksFalsos() {
  const r = spawnSync("git", ["ls-tree", "-r", "--name-only", HEAD, ".github/workflows/"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("não foi possível listar os workflows do head");
  const erros = [];
  for (const caminho of r.stdout.split("\n").filter((c) => /\.ya?ml$/.test(c))) {
    const texto = lerNoGit(HEAD, caminho) ?? "";
    if (caminho === WF_OFICIAL) {
      const g = gatilhos(texto);
      if (!g.includes("pull_request_target") || g.some((x) => !GATILHOS.includes(x))) erros.push(`${WF_OFICIAL} no head com gatilho [${g.join(", ")}]; exige só pull_request_target`);
    } else if (texto.split(/\r?\n/).map(sem).some((l) => /^\s+["']?pre-portao-rfr["']?\s*:|^\s+name\s*:.*pre-portao-rfr/i.test(l))) {
      erros.push(`check falso: ${caminho} declara job ou name pre-portao-rfr, reservado ao workflow oficial`);
    }
  }
  return erros;
}

function validarCorpo(pr, corpo, arquivos, adds, dels) {
  const erros = [];
  if (!/(\bSAA-\d+\b|linear\.app\/\S+\/issue\/[A-Z]+-\d+|github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+|\b(?:closes|fixes|refs?|issue)\s*:?\s*#\d+|(?:^|\s)#\d+\b)/i.test(corpo)) {
    erros.push("Falta link/identificador da issue no corpo (SAA-xxx, URL do Linear ou issue do GitHub)");
  }
  const arqs = [...corpo.matchAll(/\b(\d+)\s+arquivos?\b/gi), ...corpo.matchAll(/arquivos?\s*[:=]\s*(\d+)/gi)].map((m) => Number(m[1]));
  const lins = [...corpo.matchAll(/\+(\d+)\s*[/,]\s*[−–-]\s*(\d+)/g)].map((m) => `${Number(m[1])}/${Number(m[2])}`);
  if (!arqs.length) erros.push(`Falta campo Arquivos no corpo (ex.: ${arquivos} arquivos)`);
  else if (!arqs.includes(arquivos)) erros.push(`Arquivos divergem do diff real: corpo declara [${[...new Set(arqs)].join(", ")}], o PR tem ${arquivos}`);
  if (!lins.length) erros.push(`Falta campo +X/-Y no corpo (ex.: +${adds}/-${dels})`);
  else if (!lins.includes(`${adds}/${dels}`)) erros.push(`Linhas +X/-Y divergem do diff real: corpo declara [${[...new Set(lins)].join(", ")}], o diff formatado tem +${adds}/-${dels}`);
  if (!TESTES.some((re) => re.test(corpo))) erros.push("Falta campo Testes com quantidade e resultado (ex.: `Testes: 14/14 passed`)");
  erros.push(...validarChecklist(corpo));
  return erros;
}

function validarChecklist(corpo) {
  const linhas = corpo.split(/\r?\n/);
  let dentro = false;
  const bloco = [];
  for (const linha of linhas) {
    const h = /^#{1,6}\s+(.*)$/.exec(linha);
    if (h) {
      if (dentro) break;
      if (/checklist/i.test(h[1])) dentro = true;
      continue;
    }
    if (dentro) bloco.push(linha);
  }
  if (!dentro) return ["Falta bloco de checklist fechado (heading com 'Checklist')"];
  const erros = [];
  const texto = bloco.join("\n");
  if (/\betc\b/i.test(texto) || /demais (?:itens|critérios)/i.test(texto)) erros.push("Checklist contém 'etc.', 'demais itens' ou 'demais critérios'");
  const itens = bloco.filter((l) => /^\s*[-*]\s+\[[ xX]\]/.test(l));
  let validos = 0;
  itens.forEach((linha, i) => {
    const n = i + 1;
    const m = /^\s*[-*]\s+\[[ xX]\]\s*(.*)$/.exec(linha);
    const item = (m?.[1] ?? "").trim();
    const estado = /\b(passou|falhou)\b/i.exec(item);
    if (!item) { erros.push(`Item ${n} do checklist vazio`); return; }
    if (!estado) { erros.push(`Item ${n} do checklist sem estado explícito passou/falhou`); return; }
    const criterio = item.replace(/\b(?:passou|falhou)\b/gi, "").replace(/[*_`]/g, "").trim();
    if (criterio.length < 4) { erros.push(`Item ${n} do checklist com critério vazio`); return; }
    if (estado[1].toLowerCase() === "falhou") { erros.push(`Item ${n} do checklist está com estado falhou; resolva ou renegocie a issue com o TL`); return; }
    if (!EVIDENCIA.test(item)) { erros.push(`Item ${n} do checklist sem prova objetiva (comando, URL, arquivo:linha ou run/job/log/exit/passed)`); return; }
    validos += 1;
  });
  if (!itens.length) erros.push("Checklist fechado sem itens Markdown `- [x] ... passou ...` / `- [ ] ... falhou ...`");
  else if (!validos && !erros.some((e) => e.includes("Item"))) erros.push("Checklist fechado sem itens válidos");
  return [...new Set(erros)];
}

function validarAdr(caminho, conteudo) {
  const linhas = conteudo.split(/\r?\n/);
  const inicio = linhas.findIndex((l) => /^##\s+Checklist de seções\s*$/i.test(l.trim()));
  if (inicio < 0) return [`ADR ${caminho}: falta o bloco ## Checklist de seções`];
  let fim = linhas.length;
  for (let i = inicio + 1; i < linhas.length; i += 1) if (/^#{1,2}\s+/.test(linhas[i])) { fim = i; break; }
  const bloco = linhas.slice(inicio + 1, fim);
  const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const erros = [];
  if (bloco.some((l) => /^\s*(?:[-*]|\d+\.)\s*(?:\[[ x]\]\s*)?$/.test(l))) erros.push(`ADR ${caminho}: item vazio no Checklist de seções`);
  for (const secao of SECOES) {
    const chave = norm(secao);
    const achados = bloco.filter((l) => norm(l).includes(chave));
    if (!achados.length) { erros.push(`ADR ${caminho}: falta a seção "${secao}" no Checklist de seções`); continue; }
    if (!achados.some((l) => /\[x\]/i.test(l) || /n[aã]o se aplica\s*:\s*\S/i.test(l))) erros.push(`ADR ${caminho}: seção "${secao}" sem [x] ou não se aplica: motivo`);
  }
  return erros;
}

function casaEscopo(padrao, arquivo) {
  if (!padrao.includes("*")) return padrao.endsWith("/") ? arquivo.startsWith(padrao) : arquivo === padrao;
  const regex = padrao.split("**").map((parte) => parte.split("*").map(esc).join("[^/]*")).join(".*");
  return new RegExp(`^${regex}$`).test(arquivo);
}

function ehCodigo(arquivo) {
  return !arquivo.startsWith("docs/") && CODIGO_RE.test(arquivo);
}

async function primeiroCommitDeCodigo() {
  for (const commit of await paginas(`/pulls/${NUM}/commits`)) {
    if ((commit.parents?.length ?? 0) > 1) continue;
    const detalhe = await api(`/commits/${commit.sha}`);
    if ((detalhe.files ?? []).some((f) => ehCodigo(f.filename))) return detalhe.commit.committer.date;
  }
  return null;
}

async function motivoExcecao(comentarios, arquivos, linhas) {
  const marcados = comentarios.filter((c) => MARCADOR.test(c.body ?? ""));
  if (!marcados.length) return "sem comentário <!-- pre-portao-rfr:excecao-tamanho:v1 --> do Tech Lead";
  const doTl = marcados.filter((c) => c.user?.login === TL);
  if (!doTl.length) return `comentário de exceção não é do Tech Lead (${comentarioLogin(marcados)})`;
  const primeiro = await primeiroCommitDeCodigo();
  const antes = primeiro ? doTl.filter((c) => Date.parse(c.created_at) < Date.parse(primeiro)) : doTl;
  if (!antes.length) return `exceção registrada depois do primeiro commit de código (${primeiro})`;
  const c = antes.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const t = c.body ?? "";
  const pr = Number(/^PR:\s*#(\d+)\s*$/im.exec(t)?.[1] ?? 0);
  const issue = /^Issue:\s*(SAA-\d+)\s*$/im.exec(t)?.[1];
  const limite = Number(/^Limite de linhas:\s*(\d+)\s*$/im.exec(t)?.[1] ?? 0);
  const just = /^Justificativa:\s*(.+)$/im.exec(t)?.[1]?.trim() ?? "";
  const dataUtc = /^Data UTC:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\s*$/im.exec(t)?.[1];
  const escopo = (/^Escopo \(arquivos autorizados\):\s*\n((?:[ \t]*[-*]\s*.+\n?)+)/im.exec(t)?.[1] ?? "")
    .split("\n").map((l) => l.replace(/^\s*[-*]\s*/, "").replace(/`/g, "").trim()).filter(Boolean);
  if (pr !== NUM) return `campo PR inválido no comentário de exceção (esperado #${NUM})`;
  if (!issue) return "campo Issue (SAA-xxx) ausente na exceção";
  if (!dataUtc) return "campo Data UTC ausente ou fora do formato YYYY-MM-DDTHH:MM:SSZ";
  if (!Number.isInteger(limite) || limite < 251 || limite > 400) return "Limite de linhas inválido (use inteiro 251–400)";
  if (just.length < 5) return "Justificativa ausente/curta na exceção";
  if (!escopo.length) return "Escopo (arquivos autorizados) ausente na exceção";
  if (linhas > 400) return `diff formatado ${linhas} > 400 (limite absoluto)`;
  if (linhas > limite) return `diff formatado ${linhas} > limite autorizado ${limite}`;
  const fora = arquivos.filter((a) => !escopo.some((e) => casaEscopo(e, a))).slice(0, 3);
  if (fora.length) return `Escopo da exceção não cobre: ${fora.join(", ")}`;
  return null;
}

const comentarioLogin = (lista) => [...new Set(lista.map((c) => c.user?.login ?? "?"))].join(", ");

async function main() {
  const [pr, arquivos, comentarios] = await Promise.all([
    api(`/pulls/${NUM}`),
    paginas(`/pulls/${NUM}/files`),
    paginas(`/issues/${NUM}/comments`),
  ]);
  const erros = [];
  if (pr.head?.sha !== HEAD) erros.push(`Head do PR mudou (${String(pr.head?.sha).slice(0, 8)}); resultado do SHA ${HEAD.slice(0, 8)} não vale para o SHA atual`);
  const diff = diffFormatado(pr);
  const linhas = diff.adds + diff.dels;
  erros.push(...validarCorpo(pr, pr.body ?? "", arquivos.length, diff.adds, diff.dels));
  if (linhas > 400) erros.push(`Diff formatado com ${linhas} linhas > 400: bloqueado sempre, mesmo com exceção`);
  else if (linhas > 250) {
    const motivo = await motivoExcecao(comentarios, arquivos.map((a) => a.filename), linhas);
    if (motivo) erros.push(`Diff formatado com ${linhas} linhas (251–400) sem exceção válida do Tech Lead: ${motivo}`);
  }
  for (const a of arquivos) {
    if (!ADR_RE.test(a.filename) || a.status === "removed") continue;
    const conteudo = lerNoGit(HEAD, a.filename);
    if (conteudo !== null) erros.push(...validarAdr(a.filename, conteudo));
  }
  erros.push(...checksFalsos());
  // Corpo, tamanho e ADR não dependem do CI: com erro neles, avisa na hora, sem esperar os checks.
  if (!erros.length) erros.push(...(await esperarChecks()));
  const unicos = [...new Set(erros)];
  for (const erro of unicos) console.log(`::error title=pre-portao-rfr::${limpar(erro)}`);
  const resumo = unicos.length
    ? `## pré-portão RfR: bloqueado\n\n- Diff formatado (bruto): ${linhas} linhas em ${arquivos.length} arquivo(s) (+${diff.adds}/-${diff.dels})\n${unicos.map((e) => `- ${limpar(e)}`).join("\n")}\n`
    : `## pré-portão RfR: verde\n\n- Diff formatado (bruto): ${linhas} linhas em ${arquivos.length} arquivo(s) (+${diff.adds}/-${diff.dels})\n- Corpo, checklist, ADRs e checks obrigatórios validados no SHA ${HEAD.slice(0, 8)}.\n`;
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, resumo, { flag: "a" });
  console.log(unicos.length ? `pré-portão RfR bloqueado com ${unicos.length} pendência(s).` : "pré-portão RfR verde.");
  process.exitCode = unicos.length ? 1 : 0;
}

main().catch((erro) => {
  console.log(`::error title=pre-portao-rfr::Falha ao avaliar o pré-portão: ${limpar(erro instanceof Error ? erro.message : erro)}`);
  process.exit(1);
});
