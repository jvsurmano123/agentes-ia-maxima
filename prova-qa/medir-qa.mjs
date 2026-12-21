// QA SAA-210: medição própria. main e PR em next start (build de produção), um navegador, API simulada na rede.
// Uso: node medir-qa.mjs <pastaSaida> main=<porta> pr=<porta>. Sai com 0 se C1, C2, C3, C5 e o critério extra passam; 1 se algum falha; 2 se a medição não terminou.
// PLAYWRIGHT_DE: pasta de onde resolver playwright-core (padrão: a pasta atual). CHROME: executável (padrão: /usr/bin/google-chrome).
import { createRequire } from "node:module"; import { mkdirSync, readFileSync, writeFileSync } from "node:fs"; import { resolve } from "node:path";
process.on("unhandledRejection", (e) => { console.error("NAO CONCLUIDA:", e); process.exit(2); }); process.on("uncaughtException", (e) => { console.error("NAO CONCLUIDA:", e); process.exit(2); });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DE ?? ".", "x.js"))("playwright-core");
const [dir, ...alvos] = process.argv.slice(2); mkdirSync(dir, { recursive: true });
const dados = JSON.parse(readFileSync(new URL("./dados-preview.json", import.meta.url), "utf8")); const org = dados.organizacoes[0].id;
const ags = dados.agentes.filter((a) => !a.isStructural), iso = "2026-12-21T12:00:00.000Z", LONGO = "Agente de acompanhamento de estoque e reposição de sal mineral do retiro";
const agendamentos = ags.slice(0, 12).map((a, i) => ({ id: `00000000-0000-4000-8000-0000000000${10 + i}`, organizationId: org, agentId: a.id, sopId: null, cronExpr: "0 7 * * *", timezone: "America/Sao_Paulo", payload: {}, ativo: true, ultimaExecucaoEm: null }));
const pedidos = ["novo", "em_analise", "atendido", "recusado"].map((status, i) => ({ id: `p${i}`, organizationId: org, organizacaoNome: "Fazenda Exemplo", solicitanteUsuarioId: null, solicitanteNome: "Pessoa Exemplo", solicitanteTelefone: null, canal: "admin_web", chatId: null, sessionId: null, descricao: LONGO, status, motivo: null, agenteId: null, agenteEscopo: null, avisoStatus: null, avisoEm: null, criadoEm: iso, atualizadoEm: iso, atualizadoPor: null }));
const ocultosDetalhe = [0, 1].map((i) => ({ agentId: `oculto-${i}`, nome: LONGO, ocultoEm: i ? "modelo_fazenda" : "organizacao", podeRestaurar: !i }));
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
async function abrir(base, rota, espera, { largura = 500, altura = 900, toque = true, tema = "light", ocultos = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: largura, height: altura }, hasTouch: toque, isMobile: toque }); const page = await ctx.newPage(); let clone = null;
  await page.route("**/api/studio/**", (r) => { const u = new URL(r.request().url()).pathname, j = (o) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
    if (u.endsWith("/clonar")) { const b = r.request().postDataJSON(); clone = { ...ags[0], id: b.novoAgentId, nome: b.novoNome, status: "sandbox" }; return j({ agente: clone }); }
    if (u.endsWith("/api/admin/organizacoes")) return j({ organizacoes: dados.organizacoes });
    if (/organizacoes\/[^/]+\/agentes$/.test(u)) return j({ agentes: clone ? [...dados.agentes, clone] : dados.agentes, ocultos: ocultos ? ocultosDetalhe.map((o) => o.agentId) : [], ...(ocultos ? { ocultosDetalhe } : {}) });
    if (u.endsWith("/agendamentos")) return j({ agendamentos }); if (u.endsWith("/pedidos-agente")) return j({ pedidos });
    return r.fulfill({ status: 503, contentType: "application/json", body: "{}" }); });
  await page.goto(base + rota); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, tema);
  await page.locator(espera).first().waitFor({ timeout: 40000 }); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(400); return page;
}
// Mede todos os .collapse-btn da página, sem filtrar por seletor de cabeçalho, e o que cada cabeçalho perde.
const medir = () => { const de = document.documentElement, vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  return { coarse: matchMedia("(any-pointer: coarse)").matches, pagina: [de.scrollWidth, de.clientWidth], barra: (() => { const s = document.querySelector('.segmented[aria-label="Visão"]'), h = document.querySelector(".list-group-header"); if (!s || !h) return null; const a = s.getBoundingClientRect(), b = h.getBoundingClientRect(); return { barra: [a.left, a.top, a.right, a.bottom].map(Math.round), linha1: [b.left, b.top, b.right, b.bottom].map(Math.round), cobre: a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top }; })(), botoes: [...document.querySelectorAll(".collapse-btn")].filter(vis).map((b) => { const h = b.closest(".list-group-header"), r = b.getBoundingClientRect(), hr = h.getBoundingClientRect(), t = h.querySelector(".list-group-title"), tr = t.getBoundingClientRect(), cs = getComputedStyle(b);
    return { grupo: h.innerText.replace(/\s+/g, " ").slice(0, 60), w: +r.width.toFixed(2), h: +r.height.toFixed(2), shrink: cs.flexShrink, oculto: !!h.closest(".ocultos-panel"), cab: [h.scrollWidth, h.clientWidth], filhosFora: [...h.children].filter((c) => c.getBoundingClientRect().right > hr.right + 0.5).length, tituloW: +tr.width.toFixed(1), idW: h.querySelector('.id-mono') ? +h.querySelector('.id-mono').getBoundingClientRect().width.toFixed(1) : null, idCortado: (() => { const i = h.querySelector('.id-mono'); return !!i && i.scrollWidth > i.clientWidth; })(), sobrepoe: tr.left < r.right - 0.5 }; }) }; };
// Critério extra: parte visível do "+" de cada Diretor, descontando a janela e todo ancestral que corta; e toque no centro do botão.
const LARGURAS = [320, 344, 360, 375, 390, 412, 430, 460, 500];
const medirMais = () => [...document.querySelectorAll('.list-group-header button[aria-label^="Novo especialista sob "]')].map((e) => { e.scrollIntoView({ block: "center" }); for (let p = e.parentElement; p; p = p.parentElement) p.scrollLeft = 0; // sem rolagem lateral: ela esconderia o corte
  const r = e.getBoundingClientRect(); let l = Math.max(r.left, 0), t = Math.max(r.top, 0), d = Math.min(r.right, innerWidth), b = Math.min(r.bottom, innerHeight);
  for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const c = getComputedStyle(p), q = p.getBoundingClientRect(); if (c.overflowX !== "visible") { l = Math.max(l, q.left); d = Math.min(d, q.right); } if (c.overflowY !== "visible") { t = Math.max(t, q.top); b = Math.min(b, q.bottom); } }
  const alvo = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), n = (x) => +x.toFixed(2);
  return { botao: e.getAttribute("aria-label").slice(22), w: n(r.width), h: n(r.height), visW: n(Math.max(0, d - l)), visH: n(Math.max(0, b - t)), recebeToque: !!alvo && e.contains(alvo) }; });
// Desktop: posição e tamanho de todo elemento da página, para comparar main x PR.
const geometria = () => [...document.body.querySelectorAll("*")].filter((e) => !e.closest("script,style,next-route-announcer")).map((e) => { const r = e.getBoundingClientRect(); return `${e.tagName}.${e.getAttribute("class") ?? ""} ${[r.left, r.top, r.width, r.height].map((x) => x.toFixed(1)).join(" ")}`; });
const LUG = [["hierarquia", "/hierarquia"], ["rotinas", "/rotinas"], ["telas-vermelhas", "/telas-vermelhas"], ["pedidos", "/pedidos"]];
async function versao(rotulo, base) {
  const out = { toque500: {}, mouse1280: {}, mouse821: {}, foco: [], compartilhada: null, mais: {}, desktop: {}, estreito: {} };
  const tarefas = LUG.flatMap(([n, rota]) => [["toque500", { largura: 500 }], ["mouse1280", { largura: 1280, toque: false }], ["mouse821", { largura: 821, toque: false }]].map(([k, o]) => async () => {
    const p = await abrir(base, rota, ".list-group-header .collapse-btn", o); out[k][n] = await p.evaluate(medir); if (k !== "toque500") out.desktop[`${n}-${o.largura}`] = await p.evaluate(geometria);
    if (k === "toque500") { await p.screenshot({ path: `${dir}/${rotulo}-${n}-500.png` });
      if (n === "hierarquia") { await p.locator(".ocultos-panel").scrollIntoViewIfNeeded(); await p.screenshot({ path: `${dir}/${rotulo}-ocultos-500.png` });
        await p.locator(".ocultos-panel .collapse-btn").tap(); out.tapAbre = await p.locator(".ocultos-panel .collapse-btn").getAttribute("aria-expanded");
        // regra compartilhada: marcação mínima para o que não aparece nesta página
        out.compartilhada = await p.evaluate(() => { const d = document.createElement("div"); d.innerHTML = '<button class="ajuste-voltar"></button><div class="toast"><button class="toast-close">x</button></div><label class="wa-kit-item"><input type="checkbox"></label>'; document.body.append(d); const o = {}; for (const s of [".ajuste-voltar", ".toast-close", '.wa-kit-item input[type="checkbox"]']) { const e = d.querySelector(s), c = getComputedStyle(e); o[s] = [c.width, c.height, c.minHeight, c.flexShrink].join(" "); } return o; }); } }
    await p.context().close(); }));
  for (const largura of LARGURAS) tarefas.push(async () => { const p = await abrir(base, "/hierarquia", ".list-group-header .collapse-btn", { largura }); out.mais[largura] = await p.evaluate(medirMais); await p.evaluate(() => document.querySelector(".list-group-header").scrollIntoView()); if ([320, 360, 390].includes(largura)) await p.screenshot({ path: `${dir}/${rotulo}-mais-${largura}.png` }); await p.context().close(); });
  for (const [n, rota] of LUG.slice(0, 2)) for (const largura of LARGURAS) tarefas.push(async () => { const p = await abrir(base, rota, ".list-group-header .collapse-btn", { largura }); out.estreito[`${n}-${largura}`] = await p.evaluate(medir); if (n === "rotinas" && [320, 390].includes(largura)) await p.screenshot({ path: `${dir}/${rotulo}-rotinas-${largura}.png` }); await p.context().close(); });
  for (const tema of ["light", "dark"]) tarefas.push(async () => { const p = await abrir(base, "/hierarquia", ".list-row", { largura: 1280, toque: false, tema, ocultos: false });
    await p.locator('button[aria-label^="Clonar "]:not([disabled])').first().evaluate((b) => b.click());
    await p.locator('.modal button:has-text("Clonar"), [role=dialog] button:has-text("Clonar")').last().click(); await p.locator(".toast-action").waitFor(); await p.locator(".toast-action").evaluate((e) => Promise.all(e.closest(".toast").getAnimations().map((a) => a.finished)));
    // foco por teclado de verdade: põe o foco antes do aviso e anda com Tab
    await p.keyboard.press("Tab"); await p.locator(".toast-action").focus(); await p.keyboard.press("Tab"); const viaTab = await p.evaluate(() => document.activeElement.className); 
    for (const s of [".toast-close", ".toast-action"]) { if (s === ".toast-action") await p.keyboard.press("Shift+Tab");
      out.foco.push({ tema, botao: s, ativo: await p.evaluate(() => document.activeElement.className), viaTab, ...(await p.evaluate((s) => { const e = document.querySelector(s), c = getComputedStyle(e), t = e.closest(".toast"), f = getComputedStyle(t).backgroundColor, n = (x) => x.match(/[\d.]+/g).map(Number); const L = (x) => { const [r, g, b] = n(x).slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const [a, b] = [L(c.outlineColor), L(f)].sort((x, y) => y - x); const er = e.getBoundingClientRect(), tr = t.getBoundingClientRect(), m = 4; return { fv: e.matches(":focus-visible"), contorno: `${c.outlineWidth} ${c.outlineStyle} ${c.outlineColor}`, fundo: f, contraste: +((a + 0.05) / (b + 0.05)).toFixed(2), contornoDentroDoToast: er.left - m >= tr.left && er.right + m <= tr.right && er.top - m >= tr.top && er.bottom + m <= tr.bottom }; }, s)) });
      const cx = await p.locator(".toast").boundingBox(); await p.screenshot({ path: `${dir}/${rotulo}-foco${s}-${tema}.png`, clip: { x: cx.x - 8, y: cx.y - 8, width: cx.width + 16, height: cx.height + 16 } }); }
    await p.context().close(); });
  const fila = [...tarefas]; await Promise.all([0, 1, 2].map(async () => { while (fila.length) await fila.shift()(); })); // 3 páginas por vez
  return out; }
const saida = {}; for (const a of alvos) { const [rot, porta] = a.split("="); saida[rot] = await versao(rot, `http://127.0.0.1:${porta}`); }
await browser.close(); writeFileSync(`${dir}/medicao.json`, JSON.stringify(saida, null, 1));
for (const [rot, v] of Object.entries(saida)) { for (const k of ["toque500", "mouse1280", "mouse821"]) for (const [n, m] of Object.entries(v[k])) { const b = m.botoes, ok = (x) => x[0] <= x[1];
    console.log(rot, k, n, `coarse=${m.coarse} pagina ${m.pagina.join("<=")} ${ok(m.pagina)} | botoes ${b.length} (ocultos ${b.filter((x) => x.oculto).length}) | >=44: ${b.filter((x) => x.w >= 44 && x.h >= 44).length} | 18x18: ${b.filter((x) => x.w === 18 && x.h === 18).length} | cabecalhos com transbordo: ${b.filter((x) => !ok(x.cab)).length} | filhos fora: ${b.filter((x) => x.filhosFora).length} | sobreposto: ${b.filter((x) => x.sobrepoe).length} | menor titulo ${Math.min(...b.map((x) => x.tituloW))} | ${[...new Set(b.map((x) => `${x.w}x${x.h}`))].join(" ")}`); }
  for (const f of v.foco) console.log(rot, "foco", JSON.stringify(f)); console.log(rot, "compartilhada", JSON.stringify(v.compartilhada), "tapAbre", v.tapAbre); }

const { main, pr, antigo } = saida, lug = (v, k) => Object.values(v[k]), todos = (l, f) => l.length > 0 && l.every(f), g44 = (b) => b.w >= 44 && b.h >= 44;
const hier = (v) => v.toque500.hierarquia.botoes.filter((b) => !b.oculto), ocultos = pr.toque500.hierarquia.botoes.filter((b) => b.oculto);
const inteiro = (b) => b.w >= 44 && b.h >= 44 && b.visW >= 44 && b.visH >= 44 && b.recebeToque, totalMais = Math.max(...LARGURAS.map((l) => main.mais[l].length));
for (const [rot, v] of Object.entries(saida)) for (const l of LARGURAS) { const m = v.mais[l], pior = [...m].sort((a, b) => a.visW - b.visW)[0]; console.log(rot, `"+" a ${l}px: ${m.filter(inteiro).length}/${m.length} inteiros | pior ${pior?.visW}x${pior?.visH} ${pior?.botao}`); }
const perde = (b) => b.cab[0] > b.cab[1] || b.filhosFora > 0 || b.sobrepoe;
for (const [rot, v] of Object.entries(saida)) for (const n of ["hierarquia", "rotinas"]) for (const l of LARGURAS) { const m = v.estreito[`${n}-${l}`], b = m.botoes.filter((x) => !x.oculto); console.log(rot, `cabecalhos ${n} ${l}px: ${b.length} | com ID ${b.filter((x) => x.idW !== null).length} | >=44 ${b.filter(g44).length} | transbordo/corte ${b.filter(perde).length} | menor titulo ${Math.min(...b.map((x) => x.tituloW))} | ID ${Math.min(...b.filter((x) => x.idW !== null).map((x) => x.idW))}px, com reticencias ${b.filter((x) => x.idCortado).length} | pagina ${m.pagina.join("/")}`); }
const difDesktop = Object.keys(main.desktop).flatMap((k) => { const a = main.desktop[k], b = pr.desktop[k]; const d = a.flatMap((x, i) => (x === b[i] ? [] : [`${k}: ${x} -> ${b[i]}`])); return a.length === b.length ? d : [`${k}: ${a.length} x ${b.length} elementos`, ...d]; });
console.log("desktop main x PR, diferencas:", difDesktop.length, difDesktop.slice(0, 5));
const c = {
  controle_main_reproduz: hier(main).length === 13 && hier(main).some((b) => !g44(b)),
  controle_ponteiro: [main, pr].every((v) => lug(v, "toque500").every((m) => m.coarse) && [...lug(v, "mouse1280"), ...lug(v, "mouse821")].every((m) => !m.coarse)),
  controle_antigo_corta_o_mais: [360, 375, 390].every((l) => antigo.mais[l].some((b) => !inteiro(b))),
  C1: hier(pr).length === 13 && hier(pr).every(g44),
  C2: lug(pr, "toque500").length === 4 && ocultos.length > 0 && lug(pr, "toque500").every((m) => m.pagina[0] <= m.pagina[1] && todos(m.botoes.filter((b) => !b.oculto), (b) => b.cab[0] <= b.cab[1])) && ocultos.every((b) => b.cab[0] <= b.cab[1]),
  C3: pr.foco.length === 4 && pr.foco.every((f) => f.fv && f.ativo.includes(f.botao.slice(1)) && !/none|^0px/.test(f.contorno) && f.contraste >= 3),
  C5: ["mouse1280", "mouse821"].every((k) => lug(pr, k).length === 4 && lug(pr, k).every((m) => todos(m.botoes, (b) => b.w === 18 && b.h === 18))),
  extra_mais_inteiro_320_a_500: totalMais > 0 && LARGURAS.every((l) => pr.mais[l].length === totalMais && pr.mais[l].every(inteiro)),
  rotinas_320_a_500: LARGURAS.every((l) => { const m = pr.estreito[`rotinas-${l}`], b = m.botoes; return m.pagina[0] <= m.pagina[1] && b.some((x) => x.idW !== null) && todos(b, (x) => g44(x) && !perde(x)); }),
  extra_desktop_igual: Object.keys(main.desktop).length === 8 && difDesktop.length === 0,
  regra_compartilhada_igual: JSON.stringify(main.compartilhada) === JSON.stringify(pr.compartilhada),
};
const fora18 = (v) => JSON.stringify(["mouse1280", "mouse821"].flatMap((k) => Object.entries(v[k]).flatMap(([n, m]) => m.botoes.filter((b) => b.w !== 18 || b.h !== 18).map((b) => [k, n, b.grupo, b.w, b.h]))));
console.log("C5 botoes fora de 18x18, main:", fora18(main), "| PR:", fora18(pr), "| iguais:", fora18(main) === fora18(pr));
console.log("barra Lista/Mapa (informativo) main", JSON.stringify(main.toque500.hierarquia.barra), "pr", JSON.stringify(pr.toque500.hierarquia.barra));
writeFileSync(`${dir}/resultado.json`, JSON.stringify(c, null, 1)); for (const [k, v] of Object.entries(c)) console.log(k, v ? "passou" : "FALHOU"); process.exit(Object.values(c).every(Boolean) ? 0 : 1);
